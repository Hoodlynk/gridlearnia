import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyRequest } from 'fastify';
import {
  perMinute,
  RateLimit,
} from '../rate-limit/decorators/rate-limit.decorator';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { SafeUser } from '../common/types';
import { RbacService } from '../rbac/rbac.service';
import { AuthService } from './auth.service';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { LoginDto, StudentLoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { SwitchSchoolDto } from './dto/switch-school.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendTwoFactorDto } from './dto/resend-two-factor.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { VerifyTwoFactorDto } from './dto/verify-two-factor.dto';
import { SignedIn } from '../rbac/decorators/access.decorator';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly rbacService: RbacService,
  ) {}

  @Public()
  // Sign-up necessarily says "already registered"; a tight bucket keeps that
  // from being usable as a bulk email-existence oracle.
  @RateLimit(perMinute(5))
  @Post('register')
  @ApiOperation({
    summary:
      'Platform registration (no school). Join a school via invitation, or request one.',
  })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  // Tight per-IP bucket: login is the bcrypt-heavy, brute-forceable endpoint.
  // Burst of 5, refilling at 5/minute.
  @RateLimit(perMinute(5))
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Login with email + password' })
  login(@Body() dto: LoginDto, @Req() request: FastifyRequest) {
    // request.ip resolves X-Forwarded-For (trustProxy) → real client IP
    return this.authService.login(dto, request.ip);
  }

  @Public()
  // A whole computer lab signs in from one address at the start of a lesson,
  // so the per-IP bucket is wide; each account has its own failure budget
  // and lockout in the service.
  @RateLimit(perMinute(60))
  @Post('student/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Student login with school code, admission number and password' })
  studentLogin(@Body() dto: StudentLoginDto, @Req() request: FastifyRequest) {
    return this.authService.studentLogin(dto, request.ip);
  }

  @Public()
  // Same tight bucket as login — separate route, separate bucket key.
  @RateLimit(perMinute(5))
  @Post('admin/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Platform admin console login (SUPER_ADMIN accounts only)',
  })
  adminLogin(@Body() dto: LoginDto, @Req() request: FastifyRequest) {
    return this.authService.adminLogin(dto, request.ip);
  }

  @Public()
  // Brute-forceable: each call checks a 6-digit code against a challenge.
  // The per-code attempt cap in the service is the hard stop; this throttles
  // the endpoint itself.
  @RateLimit(perMinute(5))
  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Complete login with the emailed 2FA code' })
  verifyTwoFactor(
    @Body() dto: VerifyTwoFactorDto,
    @Req() request: FastifyRequest,
  ) {
    return this.authService.verifyTwoFactor(
      dto.challengeToken,
      dto.code,
      request.ip,
    );
  }

  @Public()
  // Tight bucket: each call sends an email.
  @RateLimit(perMinute(2))
  @Post('2fa/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-send the 2FA code for a pending login' })
  resendTwoFactor(@Body() dto: ResendTwoFactorDto) {
    return this.authService.resendTwoFactor(dto.challengeToken);
  }

  @Public()
  @RateLimit(perMinute(10))
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Exchange a refresh token for new tokens' })
  refresh(@Body() dto: RefreshTokenDto) {
    return this.authService.refreshToken(dto.refreshToken);
  }

  @Public()
  @RateLimit(perMinute(10))
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign out this device: revokes the sign-in the refresh token belongs to',
  })
  logout(@Body() dto: RefreshTokenDto) {
    return this.authService.logout(dto.refreshToken);
  }

  @RateLimit(perMinute(5))
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Sign out every device: revokes all refresh tokens and all access tokens',
  })
  @SignedIn()
  logoutAll(@CurrentUser() user: SafeUser) {
    return this.authService.logoutEverywhere(user.id);
  }

  @RateLimit(perMinute(20))
  @Post('switch-school')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Act in another of your schools: returns new tokens for that school',
  })
  @SignedIn()
  switchSchool(@CurrentUser() user: SafeUser, @Body() dto: SwitchSchoolDto) {
    return this.authService.switchSchool(user.id, dto.tenantId, dto.refreshToken);
  }

  @Public()
  @RateLimit(perMinute(10))
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm an email address with the token from the link' })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto.token);
  }

  @Public()
  // Tight bucket: each call can send an email, and the endpoint is an
  // account-enumeration probe target.
  @RateLimit(perMinute(2))
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request a password reset link (always answers generically)',
  })
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authService.forgotPassword(dto.email);
  }

  @Public()
  // Same tight bucket as login — this endpoint accepts password guesses
  // against a token, so keep it brute-force-resistant.
  @RateLimit(perMinute(5))
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Set a new password with the token from the link' })
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authService.resetPassword(dto.token, dto.password);
  }

  // Tight bucket: each call sends an email.
  @RateLimit(perMinute(2))
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Re-send the verification email for the current account' })
  @SignedIn()
  resendVerification(@CurrentUser() user: SafeUser) {
    return this.authService.resendVerification(user.id);
  }

  @Get('me')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The signed-in user: school, roles, permissions, personas and dashboards',
  })
  @SignedIn()
  async me(
    @CurrentUser() user: SafeUser,
    @CurrentTenant() tenant: Tenant | null,
  ) {
    const [access, persona, schools] = await Promise.all([
      this.rbacService.getAccess(user.id, tenant?.id ?? null),
      this.rbacService.getPersonas(user.id, tenant?.id ?? null),
      this.authService.listSchools(user.id),
    ]);
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      emailVerified: user.emailVerified,
      roles: access.roles,
      permissions: [...access.permissions].sort(),
      // Who they are in this school (staff, guardian, student), which staff
      // dashboards they may open (the default first), and the modules switched
      // off for the school. The app picks the home page from these.
      personas: persona.personas,
      dashboards: persona.dashboards,
      offModules: [...access.offModules].sort(),
      // Modules where a teaching role reaches only their own classes.
      teachingOnly: [...new Set([...access.permissions].map((p) => p.split(':')[0]))]
        .filter((module) => !access.wide.has(module))
        .sort(),
      tenant: tenant
        ? {
            id: tenant.id,
            name: tenant.name,
            subdomain: tenant.subdomain,
            // Money and "today" follow the school, not the device.
            country: tenant.country,
            currency: tenant.currency,
            timezone: tenant.timezone,
          }
        : null,
      // Schools the user can switch to (POST /auth/switch-school).
      schools,
    };
  }
}
