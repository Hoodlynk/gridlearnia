import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'crypto';
import { IncomingMessage } from 'http';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';

// Heroku's router already tags every request with a UUID in X-Request-ID —
// reuse it so our logs correlate with router logs; otherwise mint our own.
// (Validated so a client can't inject arbitrary text into logs.)
const REQUEST_ID_PATTERN = /^[A-Za-z0-9+/=_.-]{8,128}$/;

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    // trustProxy is required behind Heroku's router so req.ip is the client IP.
    // `true` trusts every X-Forwarded-For hop, which lets a direct caller pick
    // its own IP (and dodge per-IP rate limits). Set TRUST_PROXY to the hop
    // count (e.g. 1) or the proxy's IPs/CIDRs in production.
    new FastifyAdapter({
      trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
      genReqId: (req: IncomingMessage) => {
        const incoming = req.headers['x-request-id'];
        return typeof incoming === 'string' &&
          REQUEST_ID_PATTERN.test(incoming)
          ? incoming
          : randomUUID();
      },
    }),
  );

  const config = app.get(ConfigService);
  const logger = new Logger('Bootstrap');

  await configureApp(app);

  if (config.get('env') === 'production' && !process.env.TRUST_PROXY) {
    // trustProxy=true believes every X-Forwarded-For hop: anyone who can
    // reach the API directly picks their own IP and slips the per-IP limits.
    logger.warn(
      'TRUST_PROXY is not set: every X-Forwarded-For hop is trusted. Set it to the number of proxies in front of the API (or their CIDRs). See .env.example.',
    );
  }

  app.enableShutdownHooks();

  const swaggerConfig = new DocumentBuilder()
    .setTitle('GridLearnia API')
    .setDescription('Multi-tenant backend REST API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  SwaggerModule.setup(
    'docs',
    app,
    SwaggerModule.createDocument(app, swaggerConfig),
  );

  const port = config.getOrThrow<number>('port');
  await app.listen(port, '0.0.0.0');
  logger.log(`🚀 Server running on port ${port} (${config.get('env')})`);
  logger.log(`📚 Swagger docs at /docs`);
}

void bootstrap();

/**
 * TRUST_PROXY: unset/"true" → trust every hop (legacy), "false" → none,
 * "2" → the nearest 2 hops, else a comma list of proxy IPs/CIDRs (strictest).
 *
 * A hop count is given to Fastify as a function: since 5.12.1 Fastify treats
 * a bare number as "trust nothing", which would make every request appear to
 * come from the router and put all users in one rate-limit bucket. Counting
 * hops is safe only while the API is reachable solely through those proxies
 * (e.g. Heroku's router); when the proxies' addresses are known, list them.
 */
function parseTrustProxy(
  value: string | undefined,
): boolean | string[] | ((address: string, hop: number) => boolean) {
  const v = value?.trim();
  if (!v || v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return (_address, hop) => hop < hops;
  }
  return v.split(',').map((s) => s.trim()).filter(Boolean);
}
