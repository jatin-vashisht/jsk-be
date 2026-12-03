import type { AuthContext } from '../../common/auth/auth-context';
import { Errors } from '../../common/errors';
import type { Posted } from './posting.service';

/** Cash in or out needs `cash.post` (a cashier at a counter); UPI, cheque and transfers don't. */
export function assertMayHandle(mode: string, auth: AuthContext) {
  if (mode === 'cash' && !auth.permissions.has('cash.post')) throw Errors.forbidden("You can't take or pay out cash.");
}

export const postingActor = (auth: AuthContext) => ({ staffId: auth.staff.id, branchId: auth.staff.branchId, name: auth.staff.fullName, role: auth.staff.roleCode });

/** The printed payment receipt (PRD §5.25) for one posting into (or out of) a member account. */
export function buildReceipt(a: {
  posted: Posted;
  kind: string;
  mode: string;
  amountPaise: number;
  reference?: string | null;
  remarks?: string | null;
  member: { memberNo: string; fullName: string };
  accountId: string;
  sourceAccountId?: string | null;
  auth: AuthContext;
  /** A countersigned withdrawal: the voucher names who entered it and who countersigned it. */
  postedBy?: { staffNo: string; fullName: string };
  branchName?: string;
  countersignedBy?: { staffNo: string; fullName: string } | null;
}) {
  const target = a.posted.balances.get(a.accountId)!;
  const from = a.sourceAccountId ? a.posted.balances.get(a.sourceAccountId) : undefined;
  return {
    txnNo: a.posted.txnNo,
    receiptNo: a.posted.receiptNo,
    status: a.posted.status,
    businessDate: a.posted.businessDate,
    postedAt: a.posted.postedAt.toISOString(),
    kind: a.kind,
    mode: a.mode,
    amountPaise: a.amountPaise,
    reference: a.reference || null,
    remarks: a.remarks || null,
    member: a.member,
    account: { accountNo: target.accountNo, product: target.product, balanceBeforePaise: target.beforePaise, balanceAfterPaise: target.afterPaise },
    sourceAccount: from ? { accountNo: from.accountNo, balanceAfterPaise: from.afterPaise } : null,
    postedBy: a.postedBy ?? { staffNo: a.auth.staff.staffNo, fullName: a.auth.staff.fullName },
    countersignedBy: a.countersignedBy ?? null,
    branch: { name: a.branchName ?? a.auth.staff.branchName },
  };
}
