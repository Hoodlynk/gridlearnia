import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../../src/app.module';
import { configureApp } from '../../../src/app.setup';
import { TokenService } from '../../../src/auth/token.service';
import { DbScopes } from '../../../src/prisma/db-scope';
import { PrismaService } from '../../../src/prisma/prisma.service';

export interface Route {
  method: string;
  url: string;
}

export interface TestApp {
  app: NestFastifyApplication;
  prisma: PrismaService;
  routes: Route[];
  /** Access token for a user acting in a school (or none). */
  tokenFor(userId: string, tenantId: string | null): Promise<string>;
  request(
    method: string,
    url: string,
    token?: string,
    body?: unknown,
  ): Promise<{ status: number; body: string; json: () => any }>;
  close(): Promise<void>;
}

/**
 * The real application (every module, guard, filter and pipe), in-process.
 * `rls: 'enforce'` turns on per-query scoping; the caller switches the
 * database role (see useAppRole).
 */
export async function bootApp(rls: 'off' | 'enforce'): Promise<TestApp> {
  process.env.DB_RLS = rls;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
    logger: ['error'],
  });
  const routes: Route[] = [];
  app.getHttpAdapter().getInstance().addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      if (method !== 'HEAD' && method !== 'OPTIONS') routes.push({ method, url: route.url });
    }
  });
  await configureApp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  const prisma = app.get(PrismaService);
  const tokens = app.get(TokenService);
  return {
    app,
    prisma,
    routes,
    async tokenFor(userId, tenantId) {
      const user = await DbScopes.asPlatform('test token', () =>
        prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      );
      return tokens.signAccess({ id: userId, tenantId, tokenVersion: user.tokenVersion });
    },
    async request(method, url, token, body) {
      const response = await app.inject({
        method: method as never,
        url,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
      });
      return { status: response.statusCode, body: response.body, json: () => response.json() };
    },
    close: () => app.close(),
  };
}

/** PGlite is one backend, so the role is session-wide: switch it explicitly. */
export async function useAppRole(prisma: PrismaService, appRole: boolean): Promise<void> {
  await prisma.$executeRawUnsafe(appRole ? 'SET ROLE gridlearnia_app' : 'RESET ROLE');
}
