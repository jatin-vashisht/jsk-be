import { eq, sql } from 'drizzle-orm';
import { dateInZone } from '../../src/common/dates';
import type { Db } from '../../src/db/db.module';
import type { BranchCode, ReferenceIds, SchemeCode } from '../../src/db/seed/reference';
import { accounts, type AccountProduct } from '../../src/modules/accounts/accounts.schema';
import { transactions, type TxnMode, type TxnStatus, type TxnType } from '../../src/modules/cash/cash.schema';
import { guarantorNotices, loanGuarantors, loanInstallments, loans, type LoanStatus } from '../../src/modules/loans/loans.schema';
import { schedule, type ScheduleRow } from '../../src/modules/loans/emi';
import { members, type MemberStatus } from '../../src/modules/members/members.schema';

/** ₹ → paise, so fixtures read in rupees like the screens. */
export const rs = (rupees: number) => Math.round(rupees * 100);

/**
 * Direct inserts for modules whose APIs don't exist yet (members, accounts, loans, cash).
 * Each module's own tests will later create data through its API instead.
 */
export function factories(db: Db, ref: ReferenceIds) {
  let m = 0;
  let a = 0;
  let l = 0;
  let t = 0;

  return {
    async member(o: { name?: string; no?: string; status?: MemberStatus; joinedOn?: string; branch?: BranchCode; kyc?: 'pending' | 'verified' | 'rekyc_due'; deactivatedOn?: string } = {}) {
      m++;
      const [row] = await db
        .insert(members)
        .values({
          memberNo: o.no ?? `JSV-M-${String(1000 + m).padStart(4, '0')}`,
          fullName: o.name ?? `Member ${m}`,
          mobile: `98${String(10000000 + m).padStart(8, '0')}`,
          status: o.status ?? 'active',
          kycStatus: o.kyc ?? 'verified',
          branchId: ref.branches[o.branch ?? 'HO'],
          joinedOn: o.joinedOn ?? '2020-01-01',
          deactivatedOn: o.deactivatedOn ?? null,
        })
        .returning();
      return row;
    },

    async account(memberId: string, o: { product: AccountProduct; balance: number; status?: 'active' | 'closed'; branch?: BranchCode; no?: string }) {
      a++;
      const [row] = await db
        .insert(accounts)
        .values({
          accountNo: o.no ?? `${o.product}-${String(a).padStart(4, '0')}`,
          memberId,
          product: o.product,
          openedOn: '2020-01-01',
          status: o.status ?? 'active',
          branchId: ref.branches[o.branch ?? 'HO'],
          balancePaise: rs(o.balance),
        })
        .returning();
      return row;
    },

    /** A loan with its schedule; the first `paidCount` EMIs are fully paid on their due dates. */
    async loan(
      memberId: string,
      o: { issuedOn?: string; firstDue?: string; paidCount?: number; principal?: number; months?: number; rateBp?: number; status?: LoanStatus; branch?: BranchCode; scheme?: SchemeCode },
    ): Promise<{ loan: typeof loans.$inferSelect; rows: ScheduleRow[] }> {
      l++;
      const principal = rs(o.principal ?? 12_000);
      const months = o.months ?? 12;
      const rateBp = o.rateBp ?? 1200;
      const rows = o.firstDue ? schedule(principal, rateBp, months, o.firstDue) : [];
      const paid = rows.slice(0, o.paidCount ?? 0);
      const [loan] = await db
        .insert(loans)
        .values({
          loanNo: `LN-2026-${String(l).padStart(4, '0')}`,
          memberId,
          schemeId: ref.schemes[o.scheme ?? 'PERSONAL'],
          purpose: 'Test',
          principalPaise: principal,
          rateBp,
          tenureMonths: months,
          emiPaise: rows[0]?.emiPaise ?? 0,
          status: o.status ?? 'active',
          appliedOn: o.issuedOn ?? '2026-01-01',
          issuedOn: o.issuedOn ?? null,
          principalOutstandingPaise: o.status === 'closed' ? 0 : principal - paid.reduce((n, r) => n + r.principalPaise, 0),
          branchId: ref.branches[o.branch ?? 'HO'],
        })
        .returning();
      if (rows.length) {
        await db.insert(loanInstallments).values(
          rows.map((r, i) => ({
            loanId: loan.id,
            n: r.n,
            dueDate: r.dueDate,
            emiPaise: r.emiPaise,
            principalPaise: r.principalPaise,
            interestPaise: r.interestPaise,
            paidPaise: i < paid.length || o.status === 'closed' ? r.emiPaise : 0,
            paidOn: i < paid.length || o.status === 'closed' ? r.dueDate : null,
          })),
        );
      }
      return { loan, rows };
    },

    /** Pays (part of) instalment n: interest first, then principal (reduces principal outstanding). */
    async pay(loanId: string, row: ScheduleRow, amountPaise: number, on: string) {
      await db
        .update(loanInstallments)
        .set({ paidPaise: sql`${loanInstallments.paidPaise} + ${amountPaise}`, paidOn: amountPaise >= row.emiPaise ? on : null })
        .where(sql`${loanInstallments.loanId} = ${loanId} and ${loanInstallments.n} = ${row.n}`);
      const principalPart = Math.max(0, amountPaise - row.interestPaise);
      await db
        .update(loans)
        .set({ principalOutstandingPaise: sql`${loans.principalOutstandingPaise} - ${principalPart}` })
        .where(eq(loans.id, loanId));
    },

    async txn(o: {
      type: TxnType;
      mode: TxnMode;
      amount: number;
      at: string; // ISO with +05:30
      direction?: 'in' | 'out';
      status?: TxnStatus;
      memberId?: string;
      accountId?: string;
      loanId?: string;
      postedBy?: string;
      branch?: BranchCode;
      receiptNo?: string;
    }) {
      t++;
      const direction = o.direction ?? (['withdrawal', 'disbursal', 'closure_payout'].includes(o.type) ? 'out' : 'in');
      const [row] = await db
        .insert(transactions)
        .values({
          txnNo: `TXN-${80000 + t}`,
          receiptNo: o.receiptNo ?? `${direction === 'in' ? 'RCP' : 'PAY'}-${String(t).padStart(4, '0')}`,
          businessDate: dateInZone(new Date(o.at), 'Asia/Kolkata'),
          postedAt: new Date(o.at),
          type: o.type,
          mode: o.mode,
          amountPaise: rs(o.amount),
          direction,
          status: o.status ?? 'completed',
          memberId: o.memberId ?? null,
          accountId: o.accountId ?? null,
          loanId: o.loanId ?? null,
          postedByStaffId: o.postedBy ?? null,
          branchId: ref.branches[o.branch ?? 'HO'],
        })
        .returning();
      return row;
    },

    async guarantor(loanId: string, memberId: string, status: 'proposed' | 'blocked' | 'released' = 'blocked') {
      await db.insert(loanGuarantors).values({ loanId, guarantorMemberId: memberId, requiredBlockPaise: rs(2_400), status });
    },

    async notice(loanId: string, memberId: string, sentAt: string) {
      await db.insert(guarantorNotices).values({ loanId, guarantorMemberId: memberId, channel: 'sms', sentAt: new Date(sentAt) });
    },
  };
}
