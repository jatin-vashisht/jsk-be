import { Body, Controller, Get, Header, HttpCode, HttpStatus, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import { requestMeta } from '../../common/request-meta';
import {
  ApproveMemberDto,
  CollectFeesDto,
  FeesCollectedDto,
  DeactivationChecksDto,
  ListMembersQueryDto,
  MemberActivityDto,
  MemberChangesDto,
  MemberFormOptionsDto,
  MemberListDto,
  MemberProfileDto,
  MemberStatsDto,
  RegisteredMemberDto,
  RegisterMemberDto,
  RejectMemberDto,
  UpdateMemberDto,
  VerifyKycDto,
} from './members.dto';
import { MembersService } from './members.service';
import { MemberClosureService } from './member-closure.service';
import { ClosureQuoteDto, DeactivateMemberDto, MemberDeactivatedDto } from './member-closure.dto';

const meta = (req: Request, auth: AuthContext) => requestMeta(req, auth.sessionId);

/** Members & KYC (PRD §5.5–5.10). Viewing needs members.view; register members.create; edit members.edit; KYC check and committee decision members.approve. */
@ApiTags('Members')
@ApiCookieAuth()
@Controller('members')
export class MembersController {
  constructor(
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(MemberClosureService) private readonly closure: MemberClosureService,
  ) {}

  @Get()
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Members list with filters (status, KYC, membership, joined, loans, search) and paging' })
  @ApiOkResponse({ type: MemberListDto })
  list(@Query() q: ListMembersQueryDto) {
    return this.members.list(q);
  }

  @Get('stats')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Stat cards: all (+ joined this month), active (%), needs staff action, dormant' })
  @ApiOkResponse({ type: MemberStatsDto })
  stats() {
    return this.members.stats();
  }

  @Get('export.csv')
  @RequirePermissions('members.view')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="members.csv"')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'Export the filtered list as CSV' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  export(@Query() q: ListMembersQueryDto) {
    return this.members.exportCsv(q);
  }

  @Get('form-options')
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Register form: next member ID, states, nominee relations, membership types, fees' })
  @ApiOkResponse({ type: MemberFormOptionsDto })
  formOptions() {
    return this.members.formOptions();
  }

  @Post()
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Register a member → pending committee approval, KYC pending; returns the fees to collect' })
  @ApiCreatedResponse({ type: RegisteredMemberDto })
  register(@Body() body: RegisterMemberDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.register(body, auth, meta(req, auth));
  }

  @Get(':memberNo')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Member profile: details (identity numbers masked), accounts, loans, guarantees, summaries' })
  @ApiOkResponse({ type: MemberProfileDto })
  profile(@Param('memberNo') memberNo: string) {
    return this.members.profile(memberNo);
  }

  @Patch(':memberNo')
  @RequirePermissions('members.edit')
  @ApiOperation({ summary: 'Edit contact, address, nominee and bank details with a reason (kept in the history)' })
  @ApiOkResponse({ type: MemberProfileDto })
  update(@Param('memberNo') memberNo: string, @Body() body: UpdateMemberDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.update(memberNo, body, auth, meta(req, auth));
  }

  @Get(':memberNo/changes')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Edit history: field, old → new (sensitive values masked), reason, who, when' })
  @ApiOkResponse({ type: MemberChangesDto })
  changes(@Param('memberNo') memberNo: string) {
    return this.members.changes(memberNo);
  }

  @Get(':memberNo/activity')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Recent activity (registration, KYC check, approval, edits)' })
  @ApiOkResponse({ type: MemberActivityDto })
  activity(@Param('memberNo') memberNo: string) {
    return this.members.activity(memberNo);
  }

  @Post(':memberNo/kyc/verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('members.approve')
  @ApiOperation({ summary: 'Record that the original KYC documents were checked (also clears "Re-KYC due")' })
  @ApiOkResponse({ type: MemberProfileDto })
  verifyKyc(@Param('memberNo') memberNo: string, @Body() body: VerifyKycDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.verifyKyc(memberNo, body.method, auth, meta(req, auth));
  }

  @Post(':memberNo/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('members.approve')
  @ApiOperation({ summary: 'Record the managing committee approval (meeting date + resolution no.) → active' })
  @ApiOkResponse({ type: MemberProfileDto })
  approve(@Param('memberNo') memberNo: string, @Body() body: ApproveMemberDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.approve(memberNo, body, auth, meta(req, auth));
  }

  @Post(':memberNo/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('members.approve')
  @ApiOperation({ summary: 'Record that the application was rejected, with the reason' })
  @ApiOkResponse({ type: MemberProfileDto })
  reject(@Param('memberNo') memberNo: string, @Body() body: RejectMemberDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.reject(memberNo, body.reason, auth, meta(req, auth));
  }

  @Post(':memberNo/fees')
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Collect the registration fees on one receipt; opens the compulsory-deposit and share accounts (once per member)' })
  @ApiCreatedResponse({ type: FeesCollectedDto })
  collectFees(@Param('memberNo') memberNo: string, @Body() body: CollectFeesDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.members.collectFees(memberNo, body, auth, meta(req, auth));
  }

  @Get(':memberNo/deactivation-checks')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Checks before deactivation: loans, guarantees, liens, dues (+ premature FD warning)' })
  @ApiOkResponse({ type: DeactivationChecksDto })
  deactivationChecks(@Param('memberNo') memberNo: string) {
    return this.members.deactivationChecks(memberNo);
  }

  @Get(':memberNo/closure')
  @RequirePermissions('members.view')
  @ApiOperation({ summary: 'Deactivation quote: the checks, each open account with closing interest, the total and whether cash is allowed' })
  @ApiOkResponse({ type: ClosureQuoteDto })
  async closureQuote(@Param('memberNo') memberNo: string) {
    const { member: _m, priced: _p, ...q } = await this.closure.quote(memberNo);
    return q;
  }

  @Post(':memberNo/deactivate')
  @HttpCode(200)
  @RequirePermissions('members.edit')
  @ApiOperation({ summary: 'Deactivate: credit closing interest, pay out every account (NEFT, or cash up to the s.269T cap), close the accounts and the membership. Super admin approval code (action "member.deactivate")' })
  @ApiOkResponse({ type: MemberDeactivatedDto })
  deactivate(@Param('memberNo') memberNo: string, @Body() body: DeactivateMemberDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.closure.deactivate(memberNo, body, auth, meta(req, auth));
  }
}
