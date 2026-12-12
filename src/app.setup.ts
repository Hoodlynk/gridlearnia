import { ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { DbScopes } from './prisma/db-scope';
import { DOCUMENT_MAX_BYTES } from './school-requests/dto/school-request-document.dto';

/**
 * Everything the HTTP app needs besides the module graph, shared by main.ts
 * and the end-to-end tests so they exercise the same app.
 */
export async function configureApp(app: NestFastifyApplication): Promise<void> {
  const config = app.get(ConfigService);
  const fastify = app.getHttpAdapter().getInstance();

  // Every request runs in its own database scope. It starts as `platform`
  // (sign-in and public routes run before anyone is known) and the auth
  // guards narrow it to the caller's school or account as soon as the token
  // is verified. preValidation, not onRequest: by then the body is parsed,
  // so the async context survives into the handler.
  fastify.addHook('preValidation', (_request, _reply, done) => {
    DbScopes.run({ kind: 'platform', reason: 'request' }, done);
  });

  await app.register(helmet);
  // KYC documents arrive as multipart and are streamed to object storage
  // server-side (the browser never talks to Spaces — no bucket CORS needed).
  await app.register(multipart, {
    limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1 },
  });
  app.enableCors({
    origin: config.getOrThrow<string[]>('cors.allowedOrigins'),
    credentials: true,
  });

  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
}
