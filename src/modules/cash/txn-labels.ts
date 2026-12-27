/** Screen wording for transactions on the dashboards (Figma 6-120 and 53-2749). Pure functions. */

export type TxnRow = {
  id: string;
  txn_no: string;
  receipt_no: string | null;
  posted_at: Date | string;
  type: string;
  mode: string;
  direction: 'in' | 'out';
  amount_paise: string;
  status: string;
  member_no: string | null;
  full_name: string | null;
  product: string | null;
  loan_no: string | null;
  loan_emi_paise: string | null;
};

const PRODUCT_SHORT: Record<string, string> = { SB: 'Savings', CD: 'Compulsory', RD: 'RD', FD: 'FD', SHARE: 'Shares' };

/** "RD Deposit", "EMI Repayment", "Loan Disbursal"… */
export function txnLabel(r: Pick<TxnRow, 'type' | 'product'>): string {
  switch (r.type) {
    case 'deposit':
      return r.product === 'SB' ? 'Savings Deposit' : r.product === 'CD' ? 'Compulsory Deposit' : r.product ? `${r.product} Deposit` : 'Deposit';
    case 'withdrawal':
      return 'Withdrawal';
    case 'emi':
      return 'EMI Repayment';
    case 'part_payment':
      return 'Part-payment';
    case 'disbursal':
      return 'Loan Disbursal';
    case 'fee':
      return 'Fee';
    case 'share':
      return 'Share Capital';
    case 'interest':
      return 'Interest Credit';
    case 'closure_payout':
      return 'Closure Payout';
    case 'reversal':
      return 'Reversal';
    default:
      return 'Transfer';
  }
}

/** Received / Processed / Paid out / Partial / Clearing / Awaiting countersign / Failed / Reversed. */
export function statusLabel(r: Pick<TxnRow, 'type' | 'status' | 'amount_paise' | 'loan_emi_paise'>): string {
  switch (r.status) {
    case 'pending_clearance':
      return 'Clearing';
    case 'pending_countersign':
      return 'Awaiting countersign';
    case 'failed':
      return 'Failed';
    case 'reversed':
      return 'Reversed';
  }
  if (r.type === 'emi' && r.loan_emi_paise && Number(r.amount_paise) < Number(r.loan_emi_paise)) return 'Partial';
  if (r.type === 'disbursal') return 'Processed';
  if (r.type === 'withdrawal' || r.type === 'closure_payout') return 'Paid out';
  return 'Received';
}

/** Cashier list wording: "Deposit · RD", "Withdrawal · Savings", "EMI · LN-2026-0021". */
export function counterLabel(r: Pick<TxnRow, 'type' | 'product' | 'loan_no'>): string {
  if (r.type === 'emi') return r.loan_no ? `EMI · ${r.loan_no}` : 'EMI';
  if (r.type === 'disbursal') return r.loan_no ? `Loan disbursal · ${r.loan_no}` : 'Loan disbursal';
  const base = txnLabel({ type: r.type, product: null });
  const product = r.product ? PRODUCT_SHORT[r.product] : null;
  return product ? `${base} · ${product}` : base;
}

/** Postgres arrays arrive parsed or as "{a,b}" text depending on the driver path. */
export function parseArray(v: string[] | string | null): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.filter(Boolean);
  return v
    .replace(/^\{|\}$/g, '')
    .split(',')
    .filter((x) => x && x !== 'NULL');
}
