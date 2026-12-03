import { Body, Controller, Get, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { uuidOr404 } from '../../common/ids';
import { requestMeta } from '../../common/request-meta';
import { BranchDto, BranchListDto, CreateBranchDto, LimitRulesDto, SocietySettingsDto, UpdateBranchDto, UpdateLimitRulesDto, UpdateSocietyDto } from './settings.dto';
import { SettingsService } from './settings.service';

const meta = (req: Request, auth: AuthContext) => requestMeta(req, auth.sessionId);

/** Settings → Society · Super admin (PRD §5.33 d–e). */
@ApiTags('Settings')
@ApiCookieAuth()
@RequirePermissions('settings.society')
@Controller('settings')
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  @Get('society')
  @ApiOperation({ summary: 'Society settings: profile, interest rates, fees, member notifications, security, collection target' })
  @ApiOkResponse({ type: SocietySettingsDto })
  society() {
    return this.settings.society();
  }

  @Patch('society')
  @ApiOperation({ summary: 'Save any of the sections (one transaction, one audit entry with what changed)' })
  @ApiOkResponse({ type: SocietySettingsDto })
  updateSociety(@Body() body: UpdateSocietyDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.settings.updateSociety(body, auth, meta(req, auth));
  }

  @Get('limit-rules')
  @ApiOperation({ summary: 'Daily limit rules and the default limits by role' })
  @ApiOkResponse({ type: LimitRulesDto })
  limitRules() {
    return this.settings.limitRules();
  }

  @Patch('limit-rules')
  @ApiOperation({ summary: "Save the rules (any subset). They apply from tomorrow's top-up" })
  @ApiOkResponse({ type: LimitRulesDto })
  updateLimitRules(@Body() body: UpdateLimitRulesDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.settings.updateLimitRules(body, auth, meta(req, auth));
  }

  @Get('branches')
  @ApiOperation({ summary: 'Branches and field zones, in display order, with staff counts' })
  @ApiOkResponse({ type: BranchListDto })
  branches() {
    return this.settings.branches();
  }

  @Post('branches')
  @ApiOperation({ summary: 'Add a branch or field zone' })
  @ApiCreatedResponse({ type: BranchDto })
  createBranch(@Body() body: CreateBranchDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.settings.createBranch(body, auth, meta(req, auth));
  }

  @Patch('branches/:id')
  @ApiOperation({ summary: 'Rename, change kind or address, close or reopen a branch (the code never changes)' })
  @ApiOkResponse({ type: BranchDto })
  updateBranch(@Param('id') id: string, @Body() body: UpdateBranchDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.settings.updateBranch(uuidOr404(id), body, auth, meta(req, auth));
  }
}
