import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { uuidOr404 } from '../../common/ids';
import { requestMeta } from '../../common/request-meta';
import { MyProfileDto, MySecurityDto, MySessionsDto, PreferencesDto, SignedOutOthersDto, UpdateMyProfileDto, UpdateMySecurityDto, UpdatePreferencesDto } from './me.dto';
import { MeService } from './me.service';

const meta = (req: Request, auth: AuthContext) => requestMeta(req, auth.sessionId);

/** Settings → Your account (every signed-in staff member, for themselves only). */
@ApiTags('My account')
@ApiCookieAuth()
@Controller('me')
export class MeController {
  constructor(@Inject(MeService) private readonly me: MeService) {}

  @Get('profile')
  @ApiOperation({ summary: 'My profile, with the start pages and languages I can choose' })
  @ApiOkResponse({ type: MyProfileDto })
  profile(@CurrentAuth() auth: AuthContext) {
    return this.me.profile(auth);
  }

  @Patch('profile')
  @ApiOperation({ summary: 'Save my profile (name, name on receipts, mobile, email, language, start page)' })
  @ApiOkResponse({ type: MyProfileDto })
  updateProfile(@CurrentAuth() auth: AuthContext, @Body() body: UpdateMyProfileDto, @Req() req: Request) {
    return this.me.updateProfile(auth, body, meta(req, auth));
  }

  @Get('security')
  @ApiOperation({ summary: 'Password age, two-step login, sign-in alerts, top-up OTP' })
  @ApiOkResponse({ type: MySecurityDto })
  security(@CurrentAuth() auth: AuthContext) {
    return this.me.security(auth);
  }

  @Patch('security')
  @ApiOperation({ summary: 'Switch new-device sign-in alerts on or off (two-step login cannot be switched off)' })
  @ApiOkResponse({ type: MySecurityDto })
  updateSecurity(@CurrentAuth() auth: AuthContext, @Body() body: UpdateMySecurityDto, @Req() req: Request) {
    return this.me.updateSecurity(auth, body, meta(req, auth));
  }

  @Get('sessions')
  @ApiOperation({ summary: "Where you're signed in: my live sessions, this device first" })
  @ApiOkResponse({ type: MySessionsDto })
  sessions(@CurrentAuth() auth: AuthContext) {
    return this.me.sessionsList(auth);
  }

  @Delete('sessions/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Sign out one of my other devices' })
  @ApiNoContentResponse({ description: 'Signed out' })
  async signOut(@CurrentAuth() auth: AuthContext, @Param('id') id: string, @Req() req: Request) {
    await this.me.signOutSession(auth, uuidOr404(id), meta(req, auth));
  }

  @Post('sessions/sign-out-others')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign out of all other devices (this one stays signed in)' })
  @ApiOkResponse({ type: SignedOutOthersDto })
  signOutOthers(@CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.me.signOutOthers(auth, meta(req, auth));
  }

  @Get('notification-preferences')
  @ApiOperation({ summary: 'My notification choices: event × channel (in-app, SMS, email)' })
  @ApiOkResponse({ type: PreferencesDto })
  preferences(@CurrentAuth() auth: AuthContext) {
    return this.me.preferences(auth);
  }

  @Patch('notification-preferences')
  @ApiOperation({ summary: 'Save my choices for some or all events' })
  @ApiOkResponse({ type: PreferencesDto })
  updatePreferences(@CurrentAuth() auth: AuthContext, @Body() body: UpdatePreferencesDto, @Req() req: Request) {
    return this.me.updatePreferences(auth, body.events, meta(req, auth));
  }
}
