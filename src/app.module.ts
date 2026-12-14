import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AcademicsModule } from './academics/academics.module';
import { SisModule } from './sis/sis.module';
import { AttendanceModule } from './attendance/attendance.module';
import { AssessmentModule } from './assessment/assessment.module';
import { DashboardsModule } from './dashboards/dashboards.module';
import { ExamsModule } from './exams/exams.module';
import { PortalModule } from './portal/portal.module';
import { LearnModule } from './learn/learn.module';
import { StaffModule } from './staff/staff.module';
import { TimetableModule } from './timetable/timetable.module';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { EmailVerifiedGuard } from './common/guards/email-verified.guard';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { TenantGuard } from './common/guards/tenant.guard';
import { ExportModule } from './export/export.module';
import { FinanceModule } from './finance/finance.module';
import { MailModule } from './mail/mail.module';
import { MigrationModule } from './migration/migration.module';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import configuration from './config/configuration';
import { HealthModule } from './health/health.module';
import { InvitationsModule } from './invitations/invitations.module';
import { PrismaModule } from './prisma/prisma.module';
import { PublicSitesModule } from './public-sites/public-sites.module';
import { IpRateLimitGuard } from './rate-limit/guards/ip-rate-limit.guard';
import { UserRateLimitGuard } from './rate-limit/guards/user-rate-limit.guard';
import { QuotaModule } from './quotas/quota.module';
import { TenantQuotaGuard } from './quotas/tenant-quota.guard';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { PermissionsGuard } from './rbac/guards/permissions.guard';
import { SuperAdminGuard } from './rbac/guards/super-admin.guard';
import { RbacModule } from './rbac/rbac.module';
import { SchoolRequestsModule } from './school-requests/school-requests.module';
import { StorageModule } from './storage/storage.module';
import { TenantsModule } from './tenants/tenants.module';
import { UsersModule } from './users/users.module';
import { VotingModule } from './voting/voting.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      // Tests set their own environment; a developer's .env must not leak in.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
    }),
    PrismaModule,
    StorageModule,
    MailModule,
    ExportModule,
    FinanceModule,
    MigrationModule,
    RateLimitModule,
    QuotaModule,
    AuditModule,
    RbacModule,
    AuthModule,
    UsersModule,
    TenantsModule,
    PublicSitesModule,
    SchoolRequestsModule,
    InvitationsModule,
    AcademicsModule,
    SisModule,
    AttendanceModule,
    AssessmentModule,
    ExamsModule,
    DashboardsModule,
    PortalModule,
    LearnModule,
    StaffModule,
    TimetableModule,
    VotingModule,
    HealthModule,
  ],
  providers: [
    // Order matters: IP rate limit (pre-auth, cheap rejection) →
    // authentication → per-user/per-school rate limit → school context →
    // school's daily quota → authorization
    { provide: APP_GUARD, useClass: IpRateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: UserRateLimitGuard },
    { provide: APP_GUARD, useClass: EmailVerifiedGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: TenantQuotaGuard },
    { provide: APP_GUARD, useClass: SuperAdminGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
  ],
})
export class AppModule {}
