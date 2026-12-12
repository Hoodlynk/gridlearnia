import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AuditService } from '../audit/audit.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { TokenBucketStore } from '../rate-limit/token-bucket.store';
import { RbacService } from '../rbac/rbac.service';
import { AuthModule } from './auth.module';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';

/** Dependency wiring only: the guard (registered app-wide) resolves TokenService from AuthModule. */
@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: MailService, useValue: {} },
    { provide: RbacService, useValue: {} },
    { provide: AuditService, useValue: {} },
    { provide: TokenBucketStore, useValue: { consume: jest.fn() } },
  ],
  exports: [PrismaService, MailService, RbacService, AuditService, TokenBucketStore],
})
class StubInfraModule {}

it('wires AuthService, TokenService and the global JwtAuthGuard', async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => ({ jwt: {} })] }),
      StubInfraModule,
      AuthModule,
    ],
    providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
  }).compile();

  expect(moduleRef.get(AuthService)).toBeInstanceOf(AuthService);
  expect(moduleRef.get(TokenService)).toBeInstanceOf(TokenService);
});
