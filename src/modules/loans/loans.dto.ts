import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { LOAN_TABS } from './loans-read.service';

/** Loans (PRD §5.12–5.17). Money in paise; rates in basis points. */

const memberNo = z.string({ error: 'Pick the borrower before saving a draft.' }).trim().toUpperCase().min(1, 'Pick the borrower before saving a draft.');

export class ApplyDto extends createZodDto(
  z.object({
    memberNo,
    schemeCode: z.string().trim().toUpperCase().optional().describe('PERSONAL, BUSINESS, EDUCATION, HOUSING, VEHICLE, EMERGENCY'),
    purpose: z.string().trim().max(200, 'Keep it under 200 characters').optional(),
    amountPaise: z.number({ error: 'Enter the loan amount' }).int('Whole rupees only').multipleOf(100, 'Whole rupees only').positive('Enter the loan amount').optional().describe('paise'),
    tenureMonths: z.number().int().positive().optional(),
    emiDay: z.union([z.literal(5), z.literal(10), z.literal(15)], { error: 'Pick the 5th, 10th or 15th' }).optional(),
    guarantors: z.array(z.string().trim().toUpperCase()).max(5).optional().describe('Member IDs'),
    submit: z.boolean().default(false).describe('false = save draft (only the borrower needed); true = check everything and send for guarantor funds'),
    documents: z
      .object({ applicationForm: z.uuid().optional(), incomeProof: z.array(z.uuid()).max(5).optional() })
      .optional()
      .describe('Ids from POST /files uploaded on this form: attached to the loan (income proofs are added to any already there)'),
  }),
) {}

export class BlocksDto extends createZodDto(
  z.object({
    blocks: z
      .array(z.object({ memberNo: z.string().trim().toUpperCase(), accountNo: z.string().trim().toUpperCase(), amountPaise: z.number().int().multipleOf(100, 'Whole rupees only').positive('Enter the amount to block') }))
      .min(1, 'Choose the accounts to block'),
  }),
) {}

export class ApproveDto extends createZodDto(
  z.object({ challengeId: z.uuid({ error: 'Ask for a code first' }), otp: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') }),
) {}
export class RejectDto extends createZodDto(
  z.object({ reason: z.string({ error: 'Give a reason (at least 5 characters) for the audit log.' }).trim().min(5, 'Give a reason (at least 5 characters) for the audit log.').max(300) }),
) {}
export class IssueDto extends createZodDto(
  z.object({
    payout: z.enum(['savings', 'neft', 'cash'], { error: 'Pick how to pay out' }).describe('savings = credit the member’s savings account'),
    reference: z.string().trim().max(60).optional(),
  }),
) {}

export class LoanListQueryDto extends createZodDto(
  z.object({
    tab: z.enum(LOAN_TABS).default('all'),
    scheme: z.string().trim().toUpperCase().optional(),
    issued: z.enum(['any', 'year', '30d']).default('any'),
    q: z.string().trim().max(60).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().pipe(z.union([z.literal(10), z.literal(25), z.literal(50)])).default(10),
  }),
) {}
export class GuarantorCheckQueryDto extends createZodDto(
  z.object({ borrower: z.string().trim().toUpperCase().min(1), amountPaise: z.coerce.number().int().positive(), loanNo: z.string().trim().toUpperCase().optional() }),
) {}

// ── Responses (Swagger) ─────────────────────────────────────────────────────────────────────────
const money = z.number().int();
const quote = z.object({ emiPaise: money, totalPayablePaise: money, totalInterestPaise: money, feePaise: money, sharesPaise: money, netPaise: money });
const health = z.object({ status: z.enum(['regular', 'due_soon', 'overdue', 'npa']), daysOverdue: z.number().int() }).nullable();
const item = z.object({
  loanNo: z.string(),
  borrower: z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string() }),
  scheme: z.object({ code: z.string(), name: z.string() }),
  amountPaise: money,
  emiPaise: money,
  rateBp: z.number().int(),
  tenureMonths: z.number().int(),
  outstandingPaise: money,
  nextDue: z.string().nullable(),
  emisPaid: z.number().int(),
  overduePaise: money,
  status: z.string(),
  statusLabel: z.string(),
  health,
  appliedOn: z.string(),
  issuedOn: z.string().nullable(),
  closedOn: z.string().nullable(),
});
export class LoanFormOptionsDto extends createZodDto(
  z.object({
    schemes: z.array(z.object({ code: z.string(), name: z.string(), rateBp: z.number().int(), maxAmountPaise: money, tenuresMonths: z.array(z.number().int()), guarantorsRequired: z.number().int() })),
    emiDays: z.array(z.number().int()),
    processingFee: z.object({ bp: z.number().int(), minPaise: money }),
    shareTopUp: z.object({ shares: z.number().int(), valuePaise: money }),
    guarantorBlockPct: z.number(),
    maxGuarantees: z.number().int(),
    minAmountPaise: money,
    lateFee: z.object({ bp: z.number().int().describe('of the whole EMI, charged once'), graceDays: z.number().int() }),
  }),
) {}
export class EligibilityDto extends createZodDto(
  z.object({
    member: z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string(), status: z.string(), kycStatus: z.string(), joinedOn: z.string() }),
    savingsPaise: money,
    compulsoryPaise: money,
    depositsPaise: money,
    freePaise: money,
    shares: z.number().int(),
    runningLoan: z.string().nullable(),
    lastClosedOn: z.string().nullable(),
    eligibleUpToPaise: money.describe('3.5 × deposits (the scheme maximum also applies)'),
    problems: z.array(z.string()),
  }),
) {}
export class GuarantorCheckDto extends createZodDto(
  z.object({
    member: z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string() }),
    guaranteesInUse: z.number().int(),
    maxGuarantees: z.number().int(),
    freePaise: money,
    blockPaise: money,
    eligible: z.boolean(),
    problem: z.string().nullable(),
  }),
) {}
export class LoanSavedDto extends createZodDto(z.object({ loanNo: z.string(), status: z.string(), rateBp: z.number().int(), quote, blockPerGuarantorPaise: money })) {}
export class BlockOptionsDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    status: z.string(),
    guarantors: z.array(
      z.object({
        memberNo: z.string(),
        fullName: z.string(),
        requiredPaise: money,
        blockedPaise: money,
        guaranteesInUse: z.number().int(),
        accounts: z.array(z.object({ accountNo: z.string(), product: z.string(), balancePaise: money, freePaise: money })),
      }),
    ),
  }),
) {}
export class BlockedDto extends createZodDto(z.object({ loanNo: z.string(), status: z.literal('pending_approval'), blockedPaise: money })) {}
export class ApprovedDto extends createZodDto(z.object({ loanNo: z.string(), status: z.literal('ready_to_issue'), approvedOn: z.string(), approvedBy: z.object({ staffNo: z.string(), fullName: z.string() }) })) {}
export class RejectedDto extends createZodDto(z.object({ loanNo: z.string(), status: z.literal('rejected'), reason: z.string() })) {}
export class IssuedDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    status: z.literal('active'),
    voucherNo: z.string(),
    txnNo: z.string(),
    principalPaise: money,
    feePaise: money,
    sharesPaise: money,
    netPaise: money,
    account: z.object({ accountNo: z.string(), balanceAfterPaise: money }).nullable(),
    firstDueDate: z.string(),
    emiPaise: money,
  }),
) {}
export class LoanListDto extends createZodDto(z.object({ items: z.array(item), page: z.number().int(), pageSize: z.number().int(), total: z.number().int() })) {}
export class LoanStatsDto extends createZodDto(
  z.object({
    outstanding: z.object({ count: z.number().int(), paise: money }),
    pendingApproval: z.object({ count: z.number().int(), paise: money }),
    readyToIssue: z.object({ count: z.number().int(), paise: money }),
    overdue: z.object({ count: z.number().int(), paise: money, npa: z.number().int() }),
    health: z.object({ regular: z.number().int(), dueSoon: z.number().int(), overdue: z.number().int(), npa: z.number().int() }),
    healthPaise: z.object({ regular: money, dueSoon: money, overdue: money, npa: money }).describe('outstanding principal in each health bucket'),
    tabs: z.record(z.enum(LOAN_TABS), z.number().int()).describe('register tab counts (whole society, no filters)'),
  }),
) {}
export class LoanDetailDto extends createZodDto(
  item.extend({
    purpose: z.string(),
    emiDay: z.number().int(),
    approvedOn: z.string().nullable(),
    approvedBy: z.string().nullable(),
    issuedBy: z.string().nullable(),
    decisionReason: z.string().nullable(),
    payoutMode: z.string().nullable(),
    quote,
    deducted: z.object({ feePaise: money, sharesPaise: money, netPaise: money }).nullable(),
    blockPerGuarantorPaise: money,
    borrowerSavings: z.object({ accountNo: z.string(), balancePaise: money }).nullable(),
    guarantors: z.array(
      z.object({ memberNo: z.string(), fullName: z.string(), requiredPaise: money, blockedPaise: money, status: z.string(), blocks: z.array(z.object({ accountNo: z.string(), amountPaise: money, status: z.string() })) }),
    ),
    schedule: z.array(
      z.object({ n: z.number().int(), dueDate: z.string(), emiPaise: money, principalPaise: money, interestPaise: money, balanceAfterPaise: money, paidPaise: money, status: z.enum(['projected', 'paid', 'overdue', 'next_due', 'upcoming']) }),
    ),
    endsOn: z.string().nullable(),
    changes: z.array(
      z.object({
        kind: z.enum(['part_payment', 'top_up']),
        id: z.string().describe('TOP-2026-0001 for a top-up; the receipt for a part-payment'),
        status: z.enum(['done', 'pending', 'approved', 'cancelled']),
        amountPaise: money,
        choice: z.enum(['reduce_emi', 'reduce_tenure']).nullable(),
        months: z.number().int().nullable(),
        receiptNo: z.string().nullable(),
        at: z.string(),
        by: z.object({ staffNo: z.string(), fullName: z.string() }),
      }),
    ),
    activity: z.array(z.object({ action: z.string(), at: z.string(), by: z.string().nullable(), reason: z.string().nullable() })),
  }),
) {}

// ── Servicing (PRD §5.18–5.22) ──────────────────────────────────────────────────────────────────
const PAY_MODES = ['cash', 'upi', 'cheque', 'neft', 'transfer'] as const;
const payFields = {
  mode: z.enum(PAY_MODES, { error: 'Pick how the money is paid' }),
  reference: z.string().trim().max(60, 'Keep it under 60 characters').optional().describe('UPI / bank reference or cheque number (required unless cash or a transfer from savings)'),
  sourceAccountNo: z.string().trim().toUpperCase().optional().describe("Transfer: the borrower's own savings account"),
  remarks: z.string().trim().max(120, 'Keep remarks under 120 characters').optional(),
  idempotencyKey: z.string().trim().min(8).max(100).optional().describe('Send the same key again to get the same receipt instead of a second posting'),
};
export class CollectEmiDto extends createZodDto(
  z.object({
    amountPaise: z.number({ error: 'Enter the amount' }).int('Whole rupees only').positive('Enter the amount').multipleOf(100, 'Whole rupees only').describe('paise: late fee first, then interest, then principal, oldest instalment first'),
    ...payFields,
  }),
) {}
export class ForecloseDto extends createZodDto(z.object(payFields)) {}

export class RepaymentsQueryDto extends createZodDto(
  z.object({ tab: z.enum(['due', 'overdue', 'received']).default('due'), q: z.string().trim().max(60).optional() }),
) {}
export class GuarantorsQueryDto extends createZodDto(
  z.object({ tab: z.enum(['all', 'overdue', 'not_notified', 'block_pending']).default('all'), scheme: z.string().trim().toUpperCase().optional(), q: z.string().trim().max(60).optional() }),
) {}

const allocation = z.object({ lateFeePaise: money, interestPaise: money, principalPaise: money });
export class LoanDueDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    nextEmi: z.object({ n: z.number().int(), dueDate: z.string(), emiPaise: money, paidPaise: money, of: z.number().int() }).nullable(),
    overdueEmis: z.number().int(),
    overduePaise: money,
    lateFeePaise: money,
    duePaise: money.describe('overdue + late fees, or the next EMI when nothing is overdue'),
    maxPaise: money.describe('everything left on the schedule plus late fees; more than this needs foreclosure'),
    principalOutstandingPaise: money,
  }),
) {}
export class EmiReceiptDto extends createZodDto(
  z.object({
    txnNo: z.string(),
    receiptNo: z.string(),
    postedAt: z.string(),
    loanNo: z.string(),
    amountPaise: money,
    mode: z.string(),
    reference: z.string().nullable(),
    allocation,
    instalments: z.array(z.object({ n: z.number().int(), paidPaise: money, emiPaise: money, fullyPaid: z.boolean() })),
    outstandingAfterPaise: money,
    closed: z.boolean(),
    member: z.object({ memberNo: z.string(), fullName: z.string() }).passthrough(),
    sourceAccount: z.object({ accountNo: z.string() }).passthrough().nullable(),
    postedBy: z.object({ staffNo: z.string(), fullName: z.string() }).passthrough(),
    branch: z.object({ name: z.string() }).passthrough().nullable(),
  }),
) {}
export class ForeclosureQuoteDto extends createZodDto(
  z.object({
    loanNo: z.string(),
    principalOutstandingPaise: money,
    unpaidInterestPaise: money.describe('interest on instalments already due'),
    interestAccruedPaise: money.describe('interest since the last due date, by the day'),
    interestDays: z.number().int(),
    lateFeePaise: money,
    chargePaise: money.describe('foreclosure charge (0 for now)'),
    payoffPaise: money,
  }),
) {}
const loanTxn = z.object({
  txnNo: z.string(),
  receiptNo: z.string().nullable(),
  businessDate: z.string(),
  postedAt: z.string(),
  label: z.string().describe('"EMI 3", "EMI 3–4", "Foreclosure", "Loan issued", "Part-payment", "Top-up issued"'),
  mode: z.string(),
  amountPaise: money,
  principalPaise: money,
  interestPaise: money,
  lateFeePaise: money,
  balanceAfterPaise: money,
  status: z.string(),
});
export class LoanTransactionsDto extends createZodDto(
  z.object({ loanNo: z.string(), items: z.array(loanTxn), totals: z.object({ receivedPaise: money, principalPaise: money, interestPaise: money, lateFeePaise: money }) }),
) {}
const borrower = z.object({ memberNo: z.string(), fullName: z.string(), mobile: z.string() });
export class RepaymentsDto extends createZodDto(
  z.object({
    counts: z.object({ due: z.number().int(), overdue: z.number().int(), received: z.number().int() }).describe('tab counts with the same search'),
    tab: z.string(),
    month: z.string(),
    items: z.array(
      z.object({
        loanNo: z.string(),
        borrower,
        emiNo: z.number().int(),
        of: z.number().int(),
        dueOn: z.string().nullable(),
        amountPaise: money,
        paidPaise: money,
        lateFeePaise: money.describe('late fee due with this EMI if paid today (0 within the grace window or once paid)'),
        status: z.enum(['due', 'part_paid', 'overdue', 'received']),
        daysOverdue: z.number().int(),
        receivedOn: z.string().nullable(),
        receiptNo: z.string().nullable(),
        mode: z.string().nullable(),
      }),
    ),
    totalPaise: money,
  }),
) {}
export class GuarantorsDto extends createZodDto(
  z.object({
    items: z.array(
      z.object({
        memberNo: z.string(),
        fullName: z.string(),
        mobile: z.string(),
        guaranteesInUse: z.number().int(),
        maxGuarantees: z.number().int(),
        loans: z.array(z.object({ loanNo: z.string(), borrower: z.string(), scheme: z.string(), status: z.string() })),
        guaranteedPaise: money,
        blockedPaise: money,
        pendingPaise: money,
        status: z.enum(['regular', 'block_pending', 'overdue', 'npa']),
        daysOverdue: z.number().int(),
        notifiedOn: z.string().nullable(),
      }),
    ),
    total: z.number().int(),
    counts: z.object({ all: z.number().int(), overdue: z.number().int(), not_notified: z.number().int(), block_pending: z.number().int() }).describe('tab counts with the same scheme and search'),
  }),
) {}
export class GuarantorStatsDto extends createZodDto(
  z.object({ guarantors: z.number().int(), runningGuarantees: z.number().int(), fundsBlocked: z.object({ paise: money, accounts: z.number().int() }), toNotify: z.number().int() }),
) {}
export class NotifiedDto extends createZodDto(z.object({ notified: z.number().int(), loans: z.number().int() })) {}
export class RecoveryDto extends createZodDto(
  z.object({
    items: z.array(
      z.object({
        loanNo: z.string(),
        borrower,
        overdueSince: z.string(),
        daysOverdue: z.number().int(),
        outstandingPaise: money,
        overduePaise: money,
        statusLabel: z.string(),
        guarantors: z.array(borrower),
        location: z.null().describe('open question (PRD §5.22): how a location is recorded'),
      }),
    ),
  }),
) {}
