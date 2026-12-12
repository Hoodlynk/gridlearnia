import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { TokenService } from './token.service';

@Module({
  // JwtModule is global so TokenService works wherever it's injected. Secrets,
  // algorithm, issuer and audience are always passed per call by TokenService,
  // since each token kind has its own secret.
  imports: [JwtModule.register({ global: true })],
  controllers: [AuthController],
  providers: [AuthService, TokenService],
  // JwtAuthGuard (registered in AppModule) verifies access tokens through it.
  exports: [TokenService],
})
export class AuthModule {}
