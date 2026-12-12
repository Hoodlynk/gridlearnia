import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface StoredObject {
  sizeBytes: number;
  mimeType?: string;
}

const DOWNLOAD_URL_TTL_SECONDS = 300;

/**
 * DigitalOcean Spaces (S3-compatible). Uploads pass through the API
 * (browser → API → Spaces) so the shared bucket needs no CORS rules; the
 * bucket stays private and reads are only ever granted through short-lived
 * signed URLs.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client | null = null;
  private readonly bucket: string | undefined;
  /** Top-level folder for everything this API stores (shared bucket). */
  readonly rootPrefix: string;

  constructor(configService: ConfigService) {
    const { region, endpoint, key, secret, bucket } = {
      region: configService.get<string>('storage.region'),
      endpoint: configService.get<string>('storage.endpoint'),
      key: configService.get<string>('storage.key'),
      secret: configService.get<string>('storage.secret'),
      bucket: configService.get<string>('storage.bucket'),
    };
    this.rootPrefix = (
      configService.get<string>('storage.rootPrefix') ?? 'Gridlearnia'
    ).replace(/^\/+|\/+$/g, '');

    if (endpoint && key && secret && bucket) {
      this.client = new S3Client({
        region,
        endpoint,
        credentials: { accessKeyId: key, secretAccessKey: secret },
        // DO Spaces supports virtual-hosted style; path style also works
        forcePathStyle: false,
      });
      this.bucket = bucket;
    } else {
      this.logger.warn(
        'DO Spaces is not configured (DO_SPACES_* env) — document uploads are disabled',
      );
    }
  }

  get isConfigured(): boolean {
    return this.client !== null;
  }

  /**
   * Server-side upload: the API receives the file and pushes it to storage
   * itself, so the browser never needs bucket CORS. No ACL — the shared
   * bucket is private and reads only ever happen via presigned GETs.
   */
  async putObject(
    key: string,
    body: Buffer,
    mimeType: string,
  ): Promise<void> {
    const client = this.requireClient();
    await client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: mimeType,
      }),
    );
  }

  /** Short-lived signed GET for reviewers. */
  async presignDownload(key: string, fileName?: string) {
    const client = this.requireClient();
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ...(fileName
          ? {
              ResponseContentDisposition: `attachment; filename="${fileName.replace(/[^\w.\- ]/g, '_')}"`,
            }
          : {}),
      }),
      { expiresIn: DOWNLOAD_URL_TTL_SECONDS },
    );
    return { url, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS };
  }

  /**
   * Read an object back into memory. Used for assets the server itself needs
   * to work with — the school logo it stamps onto exported PDFs — rather than
   * hands to a browser, which always goes through a presigned URL instead.
   *
   * `maxBytes` bounds the read so a wrong (or swapped) key cannot pull an
   * arbitrarily large object into the API's heap.
   */
  async getObject(key: string, maxBytes: number): Promise<Buffer | null> {
    const client = this.requireClient();
    try {
      const result = await client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      if ((result.ContentLength ?? 0) > maxBytes) {
        this.logger.warn(
          `Refusing to read ${key}: ${result.ContentLength} bytes exceeds the ${maxBytes} limit`,
        );
        return null;
      }
      const bytes = await result.Body?.transformToByteArray();
      return bytes ? Buffer.from(bytes) : null;
    } catch {
      return null;
    }
  }

  /** Returns object metadata, or null if the key doesn't exist. */
  async statObject(key: string): Promise<StoredObject | null> {
    const client = this.requireClient();
    try {
      const head = await client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        sizeBytes: head.ContentLength ?? 0,
        mimeType: head.ContentType,
      };
    } catch {
      return null;
    }
  }

  /**
   * Best-effort delete of an object the caller has already proven it owns
   * (callers pass only keys under their own tenant prefix). Failures are
   * logged, not thrown: a leftover file must not fail the user's action.
   */
  async deleteObject(key: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch (error) {
      this.logger.warn(`Could not delete ${key}: ${(error as Error).message}`);
    }
  }

  /**
   * Every folder a school's files can live under. New uploads go under
   * `<root>/tenants/<id>/`; the other two are where branding and import files
   * were written before, kept so usage and deletion still cover them.
   */
  tenantPrefixes(tenantId: string): string[] {
    return [
      `${this.rootPrefix}/tenants/${tenantId}/`,
      `branding/${tenantId}/`,
      `imports/${tenantId}/`,
    ];
  }

  /** Folder for a school's files of one kind, e.g. tenantFolder(id, 'branding'). */
  tenantFolder(tenantId: string, kind: string): string {
    return `${this.rootPrefix}/tenants/${tenantId}/${kind}/`;
  }

  /** Total bytes stored under the given prefixes (0 when storage is off). */
  async usageBytes(prefixes: string[]): Promise<number> {
    if (!this.client) return 0;
    let total = 0;
    for (const prefix of prefixes) {
      await this.eachObject(prefix, (_key, size) => {
        total += size;
      });
    }
    return total;
  }

  /**
   * Delete everything under a prefix (offboarding). Refuses prefixes that
   * are not a tenant folder, so a bug can never empty the shared bucket.
   * Returns the number of objects deleted.
   */
  async deletePrefix(prefix: string): Promise<number> {
    const client = this.requireClient();
    if (!/\/[0-9a-f-]{36}\/$/.test(prefix)) {
      throw new Error(`Refusing to delete non-tenant prefix "${prefix}"`);
    }
    const keys: string[] = [];
    await this.eachObject(prefix, (key) => {
      keys.push(key);
    });
    for (let i = 0; i < keys.length; i += 1000) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true },
        }),
      );
    }
    return keys.length;
  }

  private async eachObject(
    prefix: string,
    visit: (key: string, sizeBytes: number) => void,
  ): Promise<void> {
    const client = this.requireClient();
    let token: string | undefined;
    do {
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const object of page.Contents ?? []) {
        if (object.Key) visit(object.Key, object.Size ?? 0);
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
  }

  private requireClient(): S3Client {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'File storage is not configured on this environment',
      );
    }
    return this.client;
  }
}
