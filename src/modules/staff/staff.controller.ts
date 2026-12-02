import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth, RequirePermissions } from '../../common/auth/decorators';
import {
  CreateStaffDto,
  DisableStaffDto,
  DraftDetailDto,
  DraftDto,
  DraftListDto,
  DraftSavedDto,
  ListStaffQueryDto,
  LoginActivityDto,
  LoginActivityQueryDto,
  PasswordResetDto,
  StaffCreatedDto,
  StaffFormOptionsDto,
  StaffListDto,
  StaffProfileDto,
  StaffStatsDto,
  StaffTransactionsDto,
  StaffTransactionsQueryDto,
  UpdateStaffDto,
} from './staff.dto';
import { StaffService } from './staff.service';

const meta = (req: Request, auth: AuthContext) => ({ ip: req.ip ?? null, userAgent: req.get('user-agent') ?? null, sessionId: auth.sessionId });

@ApiTags('Staff')
@ApiCookieAuth()
@RequirePermissions('superadmin')
@Controller('staff')
export class StaffController {
  constructor(@Inject(StaffService) private readonly staff: StaffService) {}

  @Get()
  @ApiOperation({ summary: 'Staff list with filters (tab, role, branch, search) and paging' })
  @ApiOkResponse({ type: StaffListDto })
  list(@Query() q: ListStaffQueryDto) {
    return this.staff.list(q);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Staff KPI cards: totals, seats, signed in today' })
  @ApiOkResponse({ type: StaffStatsDto })
  stats() {
    return this.staff.stats();
  }

  @Get('export.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="staff.csv"')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'Export the filtered staff list as CSV' })
  @ApiOkResponse({ schema: { type: 'string' }, description: 'CSV file' })
  async export(@Query() q: ListStaffQueryDto) {
    return this.staff.exportCsv(q);
  }

  @Get('form-options')
  @ApiOperation({ summary: 'Everything the Add staff form needs: next staff ID, seats, roles with default permissions/limits, branches, managers' })
  @ApiOkResponse({ type: StaffFormOptionsDto })
  formOptions() {
    return this.staff.formOptions();
  }

  @Post()
  @ApiOperation({ summary: 'Create a staff account; returns a temporary password (shown once, also emailed)' })
  @ApiCreatedResponse({ type: StaffCreatedDto })
  create(@Body() body: CreateStaffDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.staff.create(body, auth, meta(req, auth));
  }

  // Drafts come before /:staffNo so "drafts" isn't read as a staff number.
  @Get('drafts')
  @ApiOperation({ summary: 'Saved Add-staff drafts' })
  @ApiOkResponse({ type: DraftListDto })
  listDrafts() {
    return this.staff.listDrafts();
  }

  @Post('drafts')
  @ApiOperation({ summary: 'Save a half-filled Add staff form (Aadhaar is never stored in drafts)' })
  @ApiCreatedResponse({ type: DraftSavedDto })
  createDraft(@Body() body: DraftDto, @CurrentAuth() auth: AuthContext) {
    return this.staff.createDraft(body.data, auth);
  }

  @Get('drafts/:id')
  @ApiOperation({ summary: 'Open a saved draft' })
  @ApiOkResponse({ type: DraftDetailDto })
  getDraft(@Param('id') id: string) {
    return this.staff.getDraft(uuidOr404(id));
  }

  @Put('drafts/:id')
  @ApiOperation({ summary: 'Update a saved draft' })
  @ApiOkResponse({ type: DraftSavedDto })
  updateDraft(@Param('id') id: string, @Body() body: DraftDto) {
    return this.staff.updateDraft(uuidOr404(id), body.data);
  }

  @Delete('drafts/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a saved draft' })
  @ApiNoContentResponse()
  async deleteDraft(@Param('id') id: string) {
    await this.staff.deleteDraft(uuidOr404(id));
  }

  @Get(':staffNo')
  @ApiOperation({ summary: 'Staff profile (Overview and Permissions tabs)' })
  @ApiOkResponse({ type: StaffProfileDto })
  profile(@Param('staffNo') staffNo: string) {
    return this.staff.profile(staffNo);
  }

  @Patch(':staffNo')
  @ApiOperation({ summary: 'Edit a staff member (partial update, audited with before/after)' })
  @ApiOkResponse({ type: StaffProfileDto })
  update(@Param('staffNo') staffNo: string, @Body() body: UpdateStaffDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.staff.update(staffNo, body, auth, meta(req, auth));
  }

  @Post(':staffNo/disable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Disable the account (signs them out everywhere)' })
  @ApiOkResponse({ type: StaffProfileDto })
  disable(@Param('staffNo') staffNo: string, @Body() body: DisableStaffDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.staff.disable(staffNo, body.reason, auth, meta(req, auth));
  }

  @Post(':staffNo/enable')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enable a disabled account' })
  @ApiOkResponse({ type: StaffProfileDto })
  enable(@Param('staffNo') staffNo: string, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.staff.enable(staffNo, auth, meta(req, auth));
  }

  @Post(':staffNo/reset-password')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Issue a new temporary password (unlocks the account, signs out old sessions)' })
  @ApiOkResponse({ type: PasswordResetDto })
  resetPassword(@Param('staffNo') staffNo: string, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.staff.resetPassword(staffNo, auth, meta(req, auth));
  }

  @Get(':staffNo/login-activity')
  @ApiOperation({ summary: 'Login activity tab: sessions with device and status' })
  @ApiOkResponse({ type: LoginActivityDto })
  loginActivity(@Param('staffNo') staffNo: string, @Query() q: LoginActivityQueryDto) {
    return this.staff.loginActivity(staffNo, q.limit);
  }

  @Get(':staffNo/transactions')
  @ApiOperation({ summary: "Today's transactions tab: entries this staff member posted on a date" })
  @ApiOkResponse({ type: StaffTransactionsDto })
  transactions(@Param('staffNo') staffNo: string, @Query() q: StaffTransactionsQueryDto) {
    return this.staff.transactions(staffNo, q.date);
  }
}

function uuidOr404(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return '00000000-0000-0000-0000-000000000000';
  return id;
}
