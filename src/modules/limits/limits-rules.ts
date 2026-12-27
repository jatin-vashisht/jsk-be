import type { LimitCountedKinds } from '../settings/settings.schema';
import type { LimitCounts } from '../staff/staff.schema';

/** The limit buckets of Settings → Daily limit rules → "Counts against the daily limit". */
export type LimitKind = keyof LimitCountedKinds;

/**
 * Which bucket an entry uses. Only cash moves the limit — UPI, cheque and NEFT never do ("Doesn't
 * use your limit") — plus transfers between a member's own accounts when the rules count them.
 */
export function limitKind(type: string, mode: string): LimitKind | null {
  if (mode === 'transfer') return 'transfers';
  if (mode !== 'cash') return null;
  switch (type) {
    case 'deposit':
      return 'deposits';
    case 'withdrawal':
    case 'closure_payout': // a member's final settlement paid in cash
      return 'withdrawals';
    case 'fee':
    case 'share':
      return 'fees';
    case 'emi':
    case 'part_payment': // counts like an EMI (upstream frontend: postCash kind "emi")
      return 'emis';
    case 'disbursal':
      return 'loanPayouts';
    default:
      return null;
  }
}

/** Counted when the society rule counts that bucket and the staff member's own profile doesn't excuse it. */
export function counted(kind: LimitKind | null, society: LimitCountedKinds, own: LimitCounts | null): boolean {
  if (!kind || !society[kind]) return false;
  if (!own || kind === 'loanPayouts') return true; // the staff profile has no "loan payouts" switch
  return own[kind];
}

export type LimitStatus = 'not_topped_up' | 'on_duty' | 'almost_used' | 'exhausted';

/** Staff list / Daily Top-up status (PRD §5.29, §5.32). */
export function limitStatus(r: { limitPaise: number; usedPaise: number }, warnAtPercent: number): LimitStatus {
  if (r.limitPaise <= 0) return 'not_topped_up';
  if (r.usedPaise >= r.limitPaise) return 'exhausted';
  if (r.usedPaise * 100 >= r.limitPaise * warnAtPercent) return 'almost_used';
  return 'on_duty';
}

export type TopUpItem = { staffNo: string; amountPaise: number };

/**
 * The record an approval code for a top-up is bound to: every staff member and amount in the batch,
 * sorted ("STF-004=5000000;STF-009=2500000"). Change one amount and the code no longer fits.
 */
export function topUpBatchId(items: TopUpItem[]): string {
  return items
    .map((i) => ({ staffNo: i.staffNo.toUpperCase(), amountPaise: i.amountPaise }))
    .sort((a, b) => a.staffNo.localeCompare(b.staffNo))
    .map((i) => `${i.staffNo}=${i.amountPaise}`)
    .join(';');
}

export function parseTopUpBatch(id: string): TopUpItem[] | null {
  const items: TopUpItem[] = [];
  for (const part of id.split(';')) {
    const m = /^(STF-\d+)=(\d+)$/.exec(part);
    if (!m || items.some((i) => i.staffNo === m[1])) return null;
    items.push({ staffNo: m[1], amountPaise: Number(m[2]) });
  }
  return items;
}
