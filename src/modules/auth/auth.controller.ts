import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { AllowWhilePasswordChangePending, CurrentAuth, Public } from '../../common/auth/decorators';
import { ENV, type Env } from '../../config/env';
import { ChangePasswordDto, ChangePasswordResultDto, OtpChallengeDto, ProfileDto, ResendOtpDto, StaffLoginDto, VerifyOtpDto } from './auth.dto';
import { requestMeta } from '../../common/request-meta';
import { AuthService } from './auth.service';
import { newDeviceId, validDeviceId } from './device';

const DEVICE_COOKIE_DAYS = 400; // the longest browsers allow

const meta = requestMeta;

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('staff/login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Step 1: staff ID or username + password → an OTP is sent (mock: always 123456)' })
  @ApiOkResponse({ type: OtpChallengeDto })
  startLogin(@Body() body: StaffLoginDto, @Req() req: Request) {
    return this.auth.startStaffLogin(body.login, body.password, meta(req));
  }

  @Public()
  @Post('staff/otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Step 2: the 6-digit code → session cookie + profile (also remembers this browser for new-device alerts)' })
  @ApiOkResponse({ type: ProfileDto })
  async verify(@Body() body: VerifyOtpDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const deviceId = validDeviceId(req.cookies?.[this.env.DEVICE_COOKIE_NAME]) ?? newDeviceId();
    const { token, profile } = await this.auth.verifyStaffOtp(body.challengeId, body.code, { ...meta(req), deviceId });
    res.cookie(this.env.SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'lax',
      path: '/',
      maxAge: this.env.SESSION_ABSOLUTE_HOURS * 3_600_000,
    });
    res.cookie(this.env.DEVICE_COOKIE_NAME, deviceId, { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax', path: '/', maxAge: DEVICE_COOKIE_DAYS * 86_400_000 });
    return profile;
  }

  @Public()
  @Post('otp/resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a new code for the same sign-in attempt (after 30 s; at most 3 times)' })
  @ApiOkResponse({ type: OtpChallengeDto })
  resend(@Body() body: ResendOtpDto) {
    return this.auth.resendOtp(body.challengeId);
  }

  @Get('me')
  @AllowWhilePasswordChangePending()
  @ApiCookieAuth()
  @ApiOperation({ summary: 'The signed-in staff member, role, branch and effective permissions' })
  @ApiOkResponse({ type: ProfileDto })
  me(@CurrentAuth() auth: AuthContext) {
    return AuthService.profile(auth.staff, auth.permissions);
  }

  @Post('logout')
  @AllowWhilePasswordChangePending()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'End this session and clear the cookie' })
  async logout(@CurrentAuth() auth: AuthContext, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(auth.sessionId, auth.staff, meta(req, auth.sessionId));
    res.clearCookie(this.env.SESSION_COOKIE_NAME, { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax', path: '/' });
  }

  @Post('password/change')
  @HttpCode(HttpStatus.OK)
  @AllowWhilePasswordChangePending()
  @ApiCookieAuth()
  @ApiOperation({ summary: 'Change my password (also how a temporary password is replaced). Other devices are signed out' })
  @ApiOkResponse({ type: ChangePasswordResultDto })
  changePassword(@CurrentAuth() auth: AuthContext, @Body() body: ChangePasswordDto, @Req() req: Request) {
    return this.auth.changePassword(auth, body.current, body.next, meta(req, auth.sessionId));
  }
}
