import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { REGISTER_MODES, REGISTER_PERIODS, REGISTER_STATUSES, REGISTER_TYPES } from './transactions.service';

/** Transactions register (PRD §5.24), countersign, decline, reversal and receipt reprint. */

const filters = z.object({
  q: z.string().trim().max(60).optional().describe('Txn / receipt no., reference, account or loan no., member ID or name'),
  period: z.enum(REGISTER_PERIODS).default('30d'),
  type: z.enum(REGISTER_TYPES).default('all'),
  mode: z.enum(REGISTER_MODES).default('all'),
  status: z.enum(REGISTER_STATUSES).default('all').describe('"pending" = waiting for a countersign or clearance'),
});
export class RegisterQueryDto extends createZodDto(
  filters.extend({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().pipe(z.union([z.literal(10), z.literal(25), z.literal(50)])).default(10),
  }),
) {}
export class RegisterExportQueryDto extends createZodDto(filters) {}

const reason = z.string({ error: 'Give a reason (at least 5 characters) for the audit log.' }).trim().min(5, 'Give a reason (at least 5 characters) for the audit log.').max(200, 'Keep it under 200 characters');
const approval = {
  challengeId: z.uuid({ error: 'Ask for a code first' }).describe('From POST /approvals/challenges'),
  otp: z.string({ error: 'Enter the 6-digit code' }).trim().regex(/^\d{6}$/, 'Enter the 6-digit code'),
};
export class CountersignDto extends createZodDto(z.object(approval)) {}
export class DeclineDto extends createZodDto(z.object({ reason })) {}
export class ReverseDto extends createZodDto(z.object({ reason, ...approval })) {}

const money = z.number().int();
const staffBrief = z.object({ staffNo: z.string(), fullName: z.string() });
const item = z.object({
  txnNo: z.string(),
  receiptNo: z.string().nullable(),
  postedAt: z.string(),
  businessDate: z.string(),
  type: z.enum(REGISTER_TYPES.filter((x) => x !== 'all') as [string, ...string[]]),
  typeLabel: z.string(),
  mode: z.string(),
  reference: z.string().nullable(),
  remarks: z.string().nullable(),
  amountPaise: money,
  direction: z.enum(['in', 'out']),
  status: z.enum(['completed', 'pending_clearance', 'pending_countersign', 'failed', 'reversed']),
  statusLabel: z.string(),
  member: z.object({ memberNo: z.string(), fullName: z.string() }).nullable(),
  account: z.object({ accountNo: z.string(), product: z.string() }).nullable(),
  loanNo: z.string().nullable(),
  postedBy: staffBrief.extend({ role: z.string() }).nullable(),
  branch: z.object({ name: z.string() }),
});
export class TransactionListDto extends createZodDto(
  z.object({ items: z.array(item), page: z.number().int(), pageSize: z.number().int(), total: z.number().int(), netPaise: money.describe('Completed money in minus out, for the whole filtered set') }),
) {}
export class TransactionStatsDto extends createZodDto(
  z.object({
    from: z.string(),
    to: z.string(),
    collections: z.object({ paise: money, count: z.number().int() }).describe('Deposits, EMIs, shares and fees'),
    payouts: z.object({ paise: money, count: z.number().int() }).describe('Withdrawals, loan disbursals, closure payouts'),
    net: z.object({ paise: money, completed: z.number().int() }),
    needsAttention: z.object({ pending: z.number().int(), failed: z.number().int() }),
  }),
) {}
const receiptLine = z.object({ txnNo: z.string(), label: z.string(), accountNo: z.string().nullable(), amountPaise: money });
export class TransactionDetailDto extends createZodDto(
  item.extend({
    statusReason: z.string().nullable(),
    journal: z.array(z.object({ glCode: z.string(), glName: z.string(), accountNo: z.string().nullable(), debitPaise: money, creditPaise: money })),
    receiptLines: z.array(receiptLine.extend({ status: z.string() })),
    countersign: z.object({ at: z.string(), by: staffBrief }).nullable(),
    reversal: z.object({ ofTxnNo: z.string() }).nullable().describe('Set on a reversal entry'),
    reversedBy: z.object({ txnNo: z.string(), receiptNo: z.string().nullable(), at: z.string(), by: z.string().nullable(), reason: z.string().nullable() }).nullable(),
  }),
) {}
export class ReceiptCopyDto extends createZodDto(
  z.object({
    receiptNo: z.string(),
    kind: z.enum(['receipt', 'voucher', 'reversal']),
    duplicate: z.literal(true),
    status: z.string().describe('completed or reversed (a receipt is reversed as a whole)'),
    postedAt: z.string(),
    businessDate: z.string(),
    mode: z.string(),
    reference: z.string().nullable(),
    remarks: z.string().nullable(),
    member: z.object({ memberNo: z.string(), fullName: z.string() }),
    lines: z.array(receiptLine),
    totalPaise: money,
    postedBy: staffBrief,
    countersignedBy: staffBrief.nullable(),
    branch: z.object({ name: z.string() }),
  }),
) {}
export class DeclinedDto extends createZodDto(z.object({ txnNo: z.string(), status: z.literal('failed'), statusReason: z.string() })) {}
export class ReversalDto extends createZodDto(
  z.object({
    reversalReceiptNo: z.string(),
    reason: z.string(),
    reversed: z.array(z.object({ txnNo: z.string(), reversalTxnNo: z.string(), amountPaise: money, accountNo: z.string().nullable() })),
    accounts: z.array(z.object({ accountNo: z.string(), balanceAfterPaise: money })),
  }),
) {}
