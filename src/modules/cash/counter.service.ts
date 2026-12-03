import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { Errors, FieldErrors } from '../../common/errors';
import { rupees } from '../../common/money';
import { DB, type Db } from '../../db/db.module';
import { accounts } from '../accounts/accounts.schema';
import { members } from '../members/members.schema';
import { SocietyPolicy } from '../settings/society-policy';
import type { RecordPaymentInput } from './cash.dto';
import type { TxnMode } from './cash.schema';
import { PostingService, type PostingMeta } from './posting.service';
import { assertMayHandle, buildReceipt, postingActor } from './receipt';

const MODE_TEXT: Record<TxnMode, string> = { cash: 'Cash', upi: 'UPI', cheque: 'Cheque', neft: 'NEFT', transfer: 'Transfer', auto_debit: 'Auto-debit', system: 'System' };

/** Passbook wording for counter entries: "UPI deposit · SB-1001", "Transfer from SB-1001 · RD-1001-01", "Cash withdrawal · SB-1001". */
export function counterNarration(kind: 'deposit' | 'withdrawal', mode: TxnMode, accountNo: string, sourceAccountNo?: string | null) {
  const what = kind === 'deposit' ? (sourceAccountNo ? `Transfer from ${sourceAccountNo}` : `${MODE_TEXT[mode]} deposit`) : `${MODE_TEXT[mode]} withdrawal`;
  return `${what} · ${accountNo}`;
}

/**
 * Record payment at the counter (PRD §5.25): checks who may do it and the counter rules, then hands
 * the posting to the PostingService. EMIs come with the Loans module; daily work limits with module 9.
 */
@Injectable()
export class CounterService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PostingService) private readonly posting: PostingService,
    @Inject(SocietyPolicy) private readonly policy: SocietyPolicy,
  ) {}

  async record(input: RecordPaymentInput, auth: AuthContext, meta: PostingMeta) {
    const need = input.kind === 'deposit' ? 'deposits.create' : 'withdrawals.create';
    if (!auth.permissions.has(need)) throw Errors.forbidden();
    assertMayHandle(input.mode, auth);

    const account = await this.findAccount(input.accountNo, 'accountNo');
    if (input.kind === 'deposit' && !['SB', 'CD', 'RD'].includes(account.product)) {
      throw new FieldErrors({ accountNo: 'Deposits go to a savings, compulsory thrift or recurring deposit account' });
    }
    if (input.kind === 'withdrawal' && account.product !== 'SB') throw new FieldErrors({ accountNo: 'Withdrawals are only from savings accounts' });

    let source: Awaited<ReturnType<CounterService['findAccount']>> | null = null;
    if (input.kind === 'deposit' && input.mode === 'transfer' && input.sourceAccountNo) {
      source = await this.findAccount(input.sourceAccountNo, 'sourceAccountNo');
      if (source.memberId !== account.memberId || source.product !== 'SB' || source.id === account.id) {
        throw new FieldErrors({ sourceAccountNo: "Pick one of this member's own savings accounts" });
      }
    }

    // Above the society threshold a withdrawal waits for a manager's countersign (the amount is held).
    let hold = false;
    if (input.kind === 'withdrawal') {
      const cap = await this.policy.cashPayoutCapPaise();
      if (input.mode === 'cash' && input.amountPaise > cap) throw new FieldErrors({ amountPaise: `Cash withdrawals above ${rupees(cap)} must be paid by transfer or cheque` });
      hold = input.amountPaise > (await this.policy.withdrawalApprovalAbovePaise());
    }

    const [member] = await this.db.select({ memberNo: members.memberNo, fullName: members.fullName }).from(members).where(eq(members.id, account.memberId));
    const posted = await this.posting.post(
      {
        type: input.kind,
        mode: input.mode,
        amountPaise: input.amountPaise,
        memberId: account.memberId,
        accountId: account.id,
        sourceAccountId: source?.id ?? null,
        reference: input.reference,
        remarks: input.remarks,
        narration: counterNarration(input.kind, input.mode, account.accountNo, source?.accountNo),
        idempotencyKey: input.idempotencyKey,
        hold,
      },
      postingActor(auth),
      meta,
    );
    return buildReceipt({ posted, kind: input.kind, mode: input.mode, amountPaise: input.amountPaise, reference: input.reference, remarks: input.remarks, member, accountId: account.id, sourceAccountId: source?.id, auth });
  }

  private async findAccount(accountNo: string, field: 'accountNo' | 'sourceAccountNo') {
    const [a] = await this.db.select({ id: accounts.id, accountNo: accounts.accountNo, product: accounts.product, memberId: accounts.memberId }).from(accounts).where(eq(accounts.accountNo, accountNo)).limit(1);
    if (!a) throw new FieldErrors({ [field]: 'Unknown account' });
    return a;
  }
}
