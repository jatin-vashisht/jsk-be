import { Module } from '@nestjs/common';
import { APP_PIPE } from '@nestjs/core';
import { LoggerModule } from 'nestjs-pino';
import { ZodValidationPipe } from 'nestjs-zod';
import { ConfigModule } from './config/config.module';
import { ENV, type Env } from './config/env';
import { DbModule } from './db/db.module';
import { MailModule } from './infra/mail/mailer';
import { SmsModule } from './infra/sms/sms';
import { QueueModule } from './infra/queue/queue';
import { StorageModule } from './infra/storage/storage';
import { RedisModule } from './infra/redis/redis.module';
import { CryptoModule } from './common/crypto.module';
import { AccessModule } from './modules/access/access.module';
import { AuditModule } from './modules/audit/audit.service';
import { AuthModule } from './modules/auth/auth.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DayBookModule } from './modules/daybook/daybook.module';
import { FilesModule } from './modules/files/files.module';
import { ReportsModule } from './modules/reports/reports.module';
import { MemberPortalModule } from './modules/member-portal/member-portal';
import { AuditLogModule } from './modules/audit/audit-log';
import { HelpdeskModule } from './modules/helpdesk/helpdesk';
import { SearchModule } from './modules/search/search';
import { AccountsModule } from './modules/accounts/accounts.module';
import { CashModule } from './modules/cash/cash.module';
import { LoansModule } from './modules/loans/loans.module';
import { MembersModule } from './modules/members/members.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { NotifyModule } from './modules/notifications/notify';
import { SettingsModule } from './modules/settings/settings.module';
import { SettingsCoreModule } from './modules/settings/society-policy';
import { StaffModule } from './modules/staff/staff.module';
import { HealthController } from './modules/health/health.controller';
import { HelpInfoController } from './modules/health/help-info.controller';

@Module({
  imports: [
    ConfigModule,
    LoggerModule.forRootAsync({
      inject: [ENV],
      useFactory: (env: Env) => ({
        pinoHttp: {
          level: env.LOG_LEVEL,
          // Never log credentials, OTPs or session cookies.
          redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]', 'req.body.password', 'req.body.code'],
          transport: env.NODE_ENV === 'development' ? { target: 'pino-pretty', options: { singleLine: true } } : undefined,
          autoLogging: env.NODE_ENV !== 'test' ? { ignore: (req) => req.url === '/api/v1/health' } : false,
          // One short line per request: method, path, status, time. No headers, no bodies.
          serializers: {
            req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
            res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
          },
        },
      }),
    }),
    DbModule,
    RedisModule,
    MailModule,
    SmsModule,
    QueueModule,
    StorageModule,
    NotifyModule,
    CryptoModule,
    AuditModule,
    SettingsCoreModule,
    AccessModule,
    AuthModule,
    DashboardModule,
    StaffModule,
    SettingsModule,
    MembersModule,
    CashModule,
    LoansModule,
    AccountsModule,
    DayBookModule,
    NotificationsModule,
    FilesModule,
    ReportsModule,
    MemberPortalModule,
    AuditLogModule,
    SearchModule,
    HelpdeskModule,
  ],
  controllers: [HealthController, HelpInfoController],
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
