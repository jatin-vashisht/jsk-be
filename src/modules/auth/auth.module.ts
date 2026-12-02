import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ENV, type Env } from '../../config/env';
import { AccessService } from '../access/access.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PermissionsGuard, SessionGuard } from './guards';
import { EmailOtpSender, MockOtpSender, OtpSender } from './otp-sender';
import { OtpService } from './otp.service';
import { SessionService } from './session.service';
import { StaffDirectory } from './staff-directory';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    SessionService,
    StaffDirectory,
    AccessService,
    MockOtpSender,
    EmailOtpSender,
    // OTP_PROVIDER picks the delivery channel; nothing else changes.
    { provide: OtpSender, inject: [ENV, MockOtpSender, EmailOtpSender], useFactory: (env: Env, mock: MockOtpSender, email: EmailOtpSender) => (env.OTP_PROVIDER === 'email' ? email : mock) },
    // Order matters: identify the caller first, then check permissions.
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
  exports: [OtpService, AccessService, StaffDirectory],
})
export class AuthModule {}
