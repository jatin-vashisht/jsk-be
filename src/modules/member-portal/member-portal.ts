import { Body, CanActivate, Controller, ExecutionContext, Get, HttpCode, HttpStatus, Inject, Injectable, Module, Param, Post, Query, Req, Res, UseGuards, createParamDecorator } from '@nestjs/common';
import { ApiCookieAuth, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { Public } from '../../common/auth/decorators';
import { AppError, Errors } from '../../common/errors';
import { maskEmail } from '../../common/patterns';
import { requestMeta } from '../../common/request-meta';
import { ENV, type Env } from '../../config/env';
import { DB, type Db } from '../../db/db.module';
import { accounts } from '../accounts/accounts.schema';
import { AccountsModule } from '../accounts/accounts.module';
import { DepositsService } from '../accounts/deposits.service';
import { AuditService } from '../audit/audit.service';
import { AuthModule } from '../auth/auth.module';
import { OtpService } from '../auth/otp.service';
import { SessionService } from '../auth/session.service';
import { loans } from '../loans/loans.schema';
import { LoansModule } from '../loans/loans.module';
import { LoansReadService } from '../loans/loans-read.service';
import { members } from '../members/members.schema';
import { loanSchemes } from '../settings/settings.schema';

/** The signed-in member (set by MemberGuard). */
export type MemberAuth = { sessionId: string; memberId: string; memberNo: string; fullName: string };
type MemberRequest = Request & { member?: MemberAuth };
const CurrentMember = createParamDecorator((_: unknown, ctx: ExecutionContext) => (ctx.switchToHttp().getRequest<MemberRequest>().member as MemberAuth));

const refused = () => new AppError(HttpStatus.UNAUTHORIZED, 'MEMBER_LOGIN_FAILED', "The account number and mobile number don't match an active membership.");
const digits = (s: string) => s.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');

/** Member portal sessions: the member cookie only (staff cookies never open these pages). */
@Injectable()
export class MemberGuard implements CanActivate {
  constructor(
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<MemberRequest>();
    const token = req.cookies?.[this.env.MEMBER_SESSION_COOKIE_NAME];
    const session = token ? await this.sessions.resolve(token) : null;
    if (!session || session.subjectType !== 'member') throw Errors.unauthenticated();
    const [m] = await this.db.select({ id: members.id, memberNo: members.memberNo, fullName: members.fullName, status: members.status }).from(members).where(eq(members.id, session.subjectId)).limit(1);
    if (!m || m.status !== 'active') {
      await this.sessions.revoke(session.id, 'member_not_active');
      throw Errors.unauthenticated();
    }
    req.member = { sessionId: session.id, memberId: m.id, memberNo: m.memberNo, fullName: m.fullName };
    return true;
  }
}

class MemberLoginDto extends createZodDto(z.object({ accountNo: z.string().trim().min(1, 'Enter your account number'), mobile: z.string().trim().min(10, 'Enter your mobile number') })) {}
class MemberVerifyDto extends createZodDto(z.object({ challengeId: z.uuid(), code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') })) {}

@Injectable()
export class MemberAuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(OtpService) private readonly otp: OtpService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Step 1: account number + the mobile on record → a code by SMS (when available) and email. */
  async start(accountNo: string, mobile: string, ip: string | null) {
    const [m] = await this.db.select().from(members).where(eq(members.memberNo, accountNo.trim())).limit(1);
    if (!m || m.status !== 'active' || digits(m.mobile) !== digits(mobile)) throw refused();
    return this.otp.issue({ subject: { type: 'member', id: m.id, name: m.fullName }, purpose: 'login', destination: m.email ?? '', mobile: m.mobile, ip });
  }

  /** Step 2: the code → a member session. */
  async verify(challengeId: string, code: string, meta: { ip: string | null; userAgent: string | null }) {
    const c = await this.otp.verify(challengeId, code, 'login');
    if (c.subjectType !== 'member') throw refused();
    const [m] = await this.db.select().from(members).where(eq(members.id, c.subjectId)).limit(1);
    if (!m || m.status !== 'active') throw refused();
    const { token, session } = await this.sessions.create({ type: 'member', id: m.id }, meta);
    await this.audit.record({ action: 'member.portal_login', module: 'auth', actor: { type: 'member', id: m.id, name: m.fullName }, record: { type: 'member', id: m.memberNo }, otpVerified: true, request: { ...meta, sessionId: session.id } });
    return { token, member: { memberNo: m.memberNo, fullName: m.fullName, email: m.email ? maskEmail(m.email) : null } };
  }
}

@ApiTags('Member portal')
@Controller('auth/member')
export class MemberAuthController {
  constructor(
    @Inject(MemberAuthService) private readonly auth: MemberAuthService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Member step 1: account number + mobile on record → a code by SMS and email' })
  @ApiOkResponse({ schema: { type: 'object' }, description: 'The code challenge (as for staff)' })
  login(@Body() body: MemberLoginDto, @Req() req: Request) {
    return this.auth.start(body.accountNo, body.mobile, req.ip ?? null);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Member step 2: the code → member session cookie (jsk_msid)' })
  @ApiOkResponse({ schema: { type: 'object' }, description: 'The member' })
  async verify(@Body() body: MemberVerifyDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const meta = requestMeta(req);
    const { token, member } = await this.auth.verify(body.challengeId, body.code, { ip: meta.ip, userAgent: meta.userAgent });
    res.cookie(this.env.MEMBER_SESSION_COOKIE_NAME, token, { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax', path: '/', maxAge: this.env.SESSION_ABSOLUTE_HOURS * 3_600_000 });
    return { member };
  }

  @Public()
  @UseGuards(MemberGuard)
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiCookieAuth()
  @ApiOperation({ summary: 'End the member session' })
  @ApiNoContentResponse()
  async logout(@CurrentMember() m: MemberAuth, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revoke(m.sessionId, 'logout');
    res.clearCookie(this.env.MEMBER_SESSION_COOKIE_NAME, { httpOnly: true, secure: this.env.COOKIE_SECURE, sameSite: 'lax', path: '/' });
  }
}

class PassbookQuery extends createZodDto(z.object({ period: z.enum(['fy', '3m', '30d', 'all']).default('fy'), type: z.enum(['all', 'credit', 'debit']).default('all') })) {}

/** Read-only pages for the signed-in member: profile, accounts, passbook, loans. Nothing here changes money. */
@ApiTags('Member portal')
@ApiCookieAuth()
@Public()
@UseGuards(MemberGuard)
@Controller('member')
export class MemberPortalController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DepositsService) private readonly deposits: DepositsService,
    @Inject(LoansReadService) private readonly loansRead: LoansReadService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'The signed-in member' })
  @ApiOkResponse({ schema: { type: 'object' } })
  async me(@CurrentMember() a: MemberAuth) {
    const [m] = await this.db.select().from(members).where(eq(members.id, a.memberId)).limit(1);
    return { memberNo: m.memberNo, fullName: m.fullName, status: m.status, kycStatus: m.kycStatus, joinedOn: m.joinedOn, mobile: `XXXXXX${m.mobile.slice(-4)}`, email: m.email ? maskEmail(m.email) : null };
  }

  @Get('accounts')
  @ApiOperation({ summary: 'My deposit accounts and balances' })
  @ApiOkResponse({ schema: { type: 'array' } })
  async accounts(@CurrentMember() a: MemberAuth) {
    const rows = await this.db
      .select({ accountNo: accounts.accountNo, product: accounts.product, status: accounts.status, balancePaise: accounts.balancePaise, blockedPaise: accounts.blockedPaise, rateBp: accounts.rateBp, openedOn: accounts.openedOn })
      .from(accounts)
      .where(and(eq(accounts.memberId, a.memberId), inArray(accounts.status, ['active', 'closure_requested', 'matured'])))
      .orderBy(asc(accounts.accountNo));
    return rows;
  }

  @Get('accounts/:accountNo/passbook')
  @ApiOperation({ summary: 'My passbook for one account' })
  @ApiOkResponse({ schema: { type: 'object' } })
  async passbook(@CurrentMember() a: MemberAuth, @Param('accountNo') accountNo: string, @Query() q: PassbookQuery) {
    const [acct] = await this.db.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.accountNo, accountNo.toUpperCase()), eq(accounts.memberId, a.memberId))).limit(1);
    if (!acct) throw Errors.notFound('Account');
    return this.deposits.passbook(accountNo, q.period, q.type);
  }

  @Get('loans')
  @ApiOperation({ summary: 'My loans with what is left to pay and the next EMI' })
  @ApiOkResponse({ schema: { type: 'array' } })
  async loans(@CurrentMember() a: MemberAuth) {
    return this.db
      .select({
        loanNo: loans.loanNo,
        scheme: loanSchemes.name,
        status: loans.status,
        principalPaise: loans.principalPaise,
        emiPaise: loans.emiPaise,
        outstandingPaise: loans.principalOutstandingPaise,
        rateBp: loans.rateBp,
        tenureMonths: loans.tenureMonths,
        issuedOn: loans.issuedOn,
        nextDueOn: sql<string | null>`(select min(i.due_date)::text from loan_installments i where i.loan_id = ${loans.id} and i.paid_paise < i.emi_paise)`,
      })
      .from(loans)
      .innerJoin(loanSchemes, eq(loanSchemes.id, loans.schemeId))
      .where(and(eq(loans.memberId, a.memberId), inArray(loans.status, ['block_pending', 'pending_approval', 'ready_to_issue', 'active', 'closed', 'foreclosed'])))
      .orderBy(asc(loans.loanNo));
  }

  @Get('loans/:loanNo')
  @ApiOperation({ summary: 'One of my loans: terms, schedule and repayments' })
  @ApiOkResponse({ schema: { type: 'object' } })
  async loan(@CurrentMember() a: MemberAuth, @Param('loanNo') loanNo: string) {
    const [l] = await this.db.select({ id: loans.id }).from(loans).where(and(eq(loans.loanNo, loanNo.toUpperCase()), eq(loans.memberId, a.memberId))).limit(1);
    if (!l) throw Errors.notFound('Loan');
    const d = await this.loansRead.detail(loanNo);
    const { guarantors: _g, activity: _a, ...mine } = d as typeof d & { guarantors?: unknown; activity?: unknown };
    return mine;
  }
}

@Module({
  imports: [AuthModule, AccountsModule, LoansModule],
  controllers: [MemberAuthController, MemberPortalController],
  providers: [MemberAuthService, MemberGuard],
})
export class MemberPortalModule {}
