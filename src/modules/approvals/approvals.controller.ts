import { Body, Controller, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import type { AuthContext } from '../../common/auth/auth-context';
import { CurrentAuth } from '../../common/auth/decorators';
import { uuidOr404 } from '../../common/ids';
import { requestMeta } from '../../common/request-meta';
import { APPROVAL_ACTIONS, ApprovalsService } from './approvals.service';

class ChallengeDto extends createZodDto(
  z.object({
    action: z.enum(APPROVAL_ACTIONS, { error: 'Unknown approval' }).describe('txn.countersign (withdrawals.approve) · txn.reverse (super admin) · limits.topup (super admin; branch managers when the rules allow) · loan.approve (loans.approve) · loan.top_up (super admin; recordId = TOP-…) · daybook.approve / daybook.reopen (super admin; recordId = the date)'),
    recordId: z.string({ error: 'Which record?' }).trim().toUpperCase().min(1, 'Which record?').describe('TXN-200123; for limits.topup the batch "STF-004=5000000;STF-009=2500000" (staff no = paise, sorted)'),
  }),
) {}

const sent = z.object({
  challengeId: z.uuid(),
  channel: z.enum(['email', 'sms']),
  channels: z.array(z.enum(['email', 'sms'])).describe('Every channel the code went to: SMS (when on) and email (always, the fallback)'),
  destinations: z.object({ sms: z.string().optional(), email: z.string().optional() }).describe('Masked mobile and email, per channel'),
  destinationMasked: z.string().describe("The approver's own mobile and email, masked"),
  expiresInSeconds: z.number().int(),
  resendAfterSeconds: z.number().int(),
});
class CodeResentDto extends createZodDto(sent) {}
class ChallengeSentDto extends createZodDto(
  sent.extend({
    action: z.enum(APPROVAL_ACTIONS),
    recordId: z.string(),
    amountPaise: z.number().int(),
    actionText: z.string().describe('What the code approves (also in the email)'),
  }),
) {}

/** Step-up approval codes (PRD §4.3 OTP dialog; backend plan §4.3). */
@ApiTags('Approvals')
@ApiCookieAuth()
@Controller('approvals')
export class ApprovalsController {
  constructor(@Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}

  @Post('challenges')
  @ApiOperation({ summary: "Send a one-time code to the approver's own email for one action on one record" })
  @ApiCreatedResponse({ type: ChallengeSentDto })
  challenge(@Body() body: ChallengeDto, @CurrentAuth() auth: AuthContext, @Req() req: Request) {
    return this.approvals.challenge(body.action, body.recordId, auth, requestMeta(req, auth.sessionId).ip);
  }

  @Post('challenges/:id/resend')
  @HttpCode(200)
  @ApiOperation({ summary: 'A new code for the same approval (after the wait)' })
  @ApiOkResponse({ type: CodeResentDto })
  resend(@Param('id') id: string, @CurrentAuth() auth: AuthContext) {
    return this.approvals.resend(uuidOr404(id), auth);
  }
}
