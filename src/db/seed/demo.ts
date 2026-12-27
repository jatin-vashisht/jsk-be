import { accountFdTerms, accountRdTerms, accounts, type AccountProduct } from '../../modules/accounts/accounts.schema';
import { journalEntries, journalLines, loanAllocations, transactions, type TxnMode, type TxnType } from '../../modules/cash/cash.schema';
import { journalLegs } from '../../modules/cash/ledger-rules';
import { txnLabel } from '../../modules/cash/txn-labels';
import { guarantorNotices, loanGuarantors, loanInstallments, loans, type LoanStatus } from '../../modules/loans/loans.schema';
import { schedule } from '../../modules/loans/emi';
import { memberBankAccounts, memberNominees, members, type MemberStatus } from '../../modules/members/members.schema';
import { FieldCipher } from '../../common/crypto';
import { addDays, addMonths, daysBetween, monthStart, type IsoDate } from '../../common/dates';
import { uuidv7 } from '../../common/ids';
import type { Db } from '../db.module';
import { LOAN_SCHEMES, type BranchCode, type ReferenceIds } from './reference';

/**
 * Deterministic demo data relative to "today", so every screen has something believable to show:
 * ~80 members, deposit accounts with 13 months of history, ~30 loans in every health bucket,
 * guarantors, and today's counter activity. Balances always equal the sum of their transactions.
 * Development only; never run against production.
 */
const FIRST = ['Ramesh', 'Sunita', 'Mohd. Arif', 'Pooja', 'Rajesh', 'Harpreet', 'Vikas', 'Anita', 'Suresh', 'Deepak', 'Meena', 'Naresh', 'Harish', 'Geeta', 'Vikram', 'Lalita', 'Sanjay', 'Pradeep', 'Kamla', 'Ravi', 'Pinki', 'Mohan', 'Sushila', 'Kavita', 'Arjun', 'Neha', 'Savitri', 'Ram', 'Om', 'Rekha', 'Manish', 'Seema', 'Ajay', 'Usha', 'Dinesh', 'Poonam', 'Satish', 'Rani', 'Mukesh', 'Shanti'];
const LAST = ['Kumar', 'Devi', 'Khan', 'Sharma', 'Yadav', 'Kaur', 'Jain', 'Rawat', 'Chand', 'Singh', 'Bansal', 'Gupta', 'Verma', 'Saini', 'Mehra', 'Lal', 'Prakash', 'Rani', 'Tomar', 'Bisht'];

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Txn = typeof transactions.$inferInsert;

const FEMALE = new Set(['Sunita', 'Pooja', 'Harpreet', 'Anita', 'Meena', 'Geeta', 'Lalita', 'Kamla', 'Pinki', 'Sushila', 'Kavita', 'Neha', 'Savitri', 'Rekha', 'Seema', 'Usha', 'Poonam', 'Rani', 'Shanti']);
const LOCALITIES = ['Swaroop Nagar', 'Badli Village', 'Samaypur', 'Rohini Sector 18', 'Jahangirpuri', 'Libaspur', 'Siraspur', 'Bhalswa'];
const OCCUPATIONS = ['Shopkeeper', 'Tailor', 'Driver', 'Teacher', 'Factory worker', 'Homemaker', 'Electrician', 'Retired', 'Vegetable vendor', 'Clerk'];
const BANKS = [
  { name: 'State Bank of India', ifsc: 'SBIN0001234' },
  { name: 'Punjab National Bank', ifsc: 'PUNB0123400' },
  { name: 'HDFC Bank', ifsc: 'HDFC0000456' },
];

/**
 * Personal, KYC, nominee and bank details for demo member i, computed from i alone (not from the
 * random stream) so the rest of the demo data stays the same. Like seeded staff, only the last 4
 * Aadhaar/PAN characters are stored: demo data never holds full identity numbers.
 */
function memberDetails(i: number) {
  const first = FIRST[i % FIRST.length];
  const last = LAST[(i * 7) % LAST.length];
  const female = FEMALE.has(first);
  const spouse = female ? FIRST[(i + 1) % FIRST.length] : FIRST[(i + 3) % FIRST.length];
  const bank = BANKS[i % BANKS.length];
  return {
    member: {
      fatherSpouseName: `${female ? spouse : FIRST[(i + 5) % FIRST.length]} ${last}`,
      dateOfBirth: addDays('1958-01-01', (i * 2719) % 14_600),
      gender: (female ? 'female' : 'male') as 'female' | 'male',
      maritalStatus: i % 6 === 0 ? 'Single' : 'Married',
      occupation: OCCUPATIONS[i % OCCUPATIONS.length],
      addressLine: `H.No. ${10 + ((i * 13) % 290)}, Gali ${1 + (i % 9)}`,
      locality: LOCALITIES[i % LOCALITIES.length],
      city: 'Delhi',
      state: 'Delhi',
      pinCode: i % 2 ? '110042' : '110036',
      aadhaarLast4: String(1000 + ((i * 7919) % 9000)),
      panLast4: `${String(100 + ((i * 37) % 900))}${String.fromCharCode(65 + (i % 26))}`,
    },
    nominee: { name: `${spouse} ${last}`, relation: (i % 6 === 0 ? 'mother' : 'spouse') as 'mother' | 'spouse' },
    bank: { bankName: bank.name, ifsc: bank.ifsc, accountNo: `3045${String(1_000_000 + i * 7_331).padStart(7, '0')}` },
  };
}

export async function seedDemo(db: Db, ref: ReferenceIds, staffIds: Record<string, string>, today: IsoDate, fieldKey: string) {
  const cipher = new FieldCipher(fieldKey);
  const rnd = mulberry32(20261112);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const chance = (p: number) => rnd() < p;
  const rupees = (r: number) => r * 100;
  const windowStart = monthStart(addMonths(today, -13));

  const cashiers: Record<BranchCode, string[]> = {
    HO: [staffIds['meena.k'], staffIds['manoj.t']].filter(Boolean),
    BADLI: [staffIds['rahul.s'], staffIds['ramesh.c'], staffIds['vikram.s']].filter(Boolean),
    FN: [staffIds['sandeep.r']].filter(Boolean),
    FS: [staffIds['arvind.t']].filter(Boolean),
  };
  const admin = staffIds['krishna.v'];

  // ── Members ────────────────────────────────────────────────────────────────────────────────
  type M = typeof members.$inferInsert & { id: string; branch: BranchCode };
  const memberRows: M[] = [];
  for (let i = 0; i < 80; i++) {
    const branch: BranchCode = chance(0.7) ? 'HO' : 'BADLI';
    let joinedOn = addDays('2015-01-01', int(0, daysBetween('2015-01-01', addDays(today, -60))));
    let status: MemberStatus = 'active';
    let kyc: 'pending' | 'verified' | 'rekyc_due' = 'verified';
    let deactivatedOn: string | null = null;
    if (i < 4) {
      joinedOn = addDays(monthStart(today), Math.min(i * 2, Math.max(0, daysBetween(monthStart(today), today))));
      kyc = 'pending';
    } else if (i < 9) joinedOn = addDays(monthStart(addMonths(today, -1)), int(0, 25));
    if (i === 0) status = 'pending_approval';
    if (i === 10 || i === 11) status = 'dormant';
    if (i === 12) {
      status = 'deactivated';
      deactivatedOn = addDays(monthStart(today), -10);
    }
    if (i === 13 || i === 14) kyc = 'rekyc_due';
    const details = memberDetails(i).member;
    const registeredBy = cashiers[branch][0] ?? admin;
    memberRows.push({
      ...details,
      registeredByStaffId: registeredBy,
      // The registration receipt as typed (upstream Fee Summary: ₹0 + ₹1,000 + ₹500 + ₹50); no share capital.
      registrationFeePaise: 0,
      monthlyDepositPaise: rupees(1_000),
      firstCompulsoryDepositPaise: rupees(500),
      passbookFeePaise: rupees(50),
      compulsoryMonthlyPaise: rupees(500),
      kycMethod: kyc === 'pending' ? null : 'in_person',
      kycVerifiedAt: kyc === 'pending' ? null : new Date(`${joinedOn}T11:30:00+05:30`),
      kycVerifiedByStaffId: kyc === 'pending' ? null : admin,
      approvedByStaffId: status === 'pending_approval' ? null : admin,
      approvalResolutionNo: status === 'pending_approval' ? null : `MC/${joinedOn.slice(0, 4)}/${10 + (i % 40)}`,
      id: uuidv7(),
      memberNo: `10${String(1001 + i).padStart(4, '0')}`,
      fullName: `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`,
      mobile: `98${String(10_000_000 + i * 7919).slice(-8)}`,
      status,
      kycStatus: kyc,
      branchId: ref.branches[branch],
      joinedOn,
      approvedOn: status === 'pending_approval' ? null : joinedOn,
      deactivatedOn,
      branch,
    });
  }
  await db.insert(members).values(memberRows.map(({ branch: _b, ...m }) => m));
  await db.insert(memberNominees).values(memberRows.map((m, i) => ({ memberId: m.id, ...memberDetails(i).nominee, sharePct: 100 })));
  await db.insert(memberBankAccounts).values(
    memberRows.map((m, i) => {
      const b = memberDetails(i).bank;
      return { memberId: m.id, bankName: b.bankName, ifsc: b.ifsc, accountNoEnc: cipher.encrypt(b.accountNo), accountLast4: b.accountNo.slice(-4), validFrom: new Date(`${m.joinedOn}T11:00:00+05:30`) };
    }),
  );

  // ── Transactions builder ───────────────────────────────────────────────────────────────────
  const txns: Txn[] = [];
  const at = (date: IsoDate, h = int(9, 17), m = int(0, 59)) => {
    if (date === today) h = Math.min(h, 15);
    return new Date(`${date}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+05:30`);
  };
  const push = (t: { date: IsoDate; type: TxnType; mode: TxnMode; amount: number; direction?: 'in' | 'out'; memberId: string; branch: BranchCode; accountId?: string; loanId?: string; by?: string; status?: Txn['status'] }) => {
    const id = uuidv7();
    txns.push({
      id,
      txnNo: '',
      businessDate: t.date,
      postedAt: at(t.date),
      type: t.type,
      mode: t.mode,
      amountPaise: t.amount,
      direction: t.direction ?? (['withdrawal', 'disbursal', 'closure_payout'].includes(t.type) ? 'out' : 'in'),
      memberId: t.memberId,
      accountId: t.accountId ?? null,
      loanId: t.loanId ?? null,
      status: t.status ?? 'completed',
      postedByStaffId: t.by ?? (t.mode === 'cash' || t.mode === 'upi' || t.mode === 'cheque' ? pick(cashiers[t.branch]) : null),
      branchId: ref.branches[t.branch],
    });
    return id;
  };

  // ── Deposit accounts ───────────────────────────────────────────────────────────────────────
  const accountRows: (typeof accounts.$inferInsert)[] = [];
  const rdTerms: (typeof accountRdTerms.$inferInsert)[] = [];
  const fdTerms: (typeof accountFdTerms.$inferInsert)[] = [];
  const PREFIX: Record<AccountProduct, string> = { SB: 'SB', CD: 'CD', RD: 'RD', FD: 'FD', SHARE: 'SH' };
  const SCHEME: Partial<Record<AccountProduct, string>> = { SB: ref.depositSchemes.SAVINGS, RD: ref.depositSchemes.RD, FD: ref.depositSchemes.FD_2Y };
  const addAccount = (m: M, product: AccountProduct, openedOn: IsoDate, rateBp: number) => {
    const id = uuidv7();
    const suffix = product === 'RD' || product === 'FD' ? '-01' : '';
    accountRows.push({ id, accountNo: `${PREFIX[product]}-${m.memberNo!.slice(2)}${suffix}`, memberId: m.id, product, schemeId: SCHEME[product] ?? null, rateBp, openedOn, branchId: m.branchId!, balancePaise: 0 });
    return id;
  };
  const balance: Record<string, number> = {};
  const credit = (accountId: string, m: M, date: IsoDate, amount: number, mode: TxnMode, type: TxnType = 'deposit') => {
    push({ date, type, mode, amount, memberId: m.id, branch: m.branch, accountId });
    balance[accountId] = (balance[accountId] ?? 0) + amount;
  };

  for (const m of memberRows) {
    if (m.status === 'pending_approval') continue;
    const joined = m.joinedOn!;
    const inWindow = (d: IsoDate) => (d < windowStart ? windowStart : d);
    // Compulsory deposit: ₹500 a month by auto-debit; months before the window booked as one opening entry.
    const cd = addAccount(m, 'CD', joined, 0);
    const end = m.deactivatedOn ?? today;
    const monthsBefore = Math.max(0, Math.round(daysBetween(joined, windowStart) / 30.4));
    if (monthsBefore > 0) credit(cd, m, joined, rupees(500 * monthsBefore), 'cash');
    for (let d = addDays(monthStart(inWindow(joined)), 9); d < end; d = addMonths(d, 1)) if (d >= joined) credit(cd, m, d, rupees(500), 'auto_debit');
    if (m.status === 'deactivated') {
      push({ date: m.deactivatedOn!, type: 'closure_payout', mode: 'transfer', amount: balance[cd], memberId: m.id, branch: m.branch, accountId: cd, by: admin });
      balance[cd] = 0;
      accountRows.find((a) => a.id === cd)!.status = 'closed';
      continue;
    }
    // Savings for most members: opening deposit, then deposits and withdrawals over the last 13 months.
    if (chance(0.85)) {
      const sb = addAccount(m, 'SB', joined, 400);
      const opening = rupees(int(5, 60) * 1000);
      credit(sb, m, joined, opening, opening > rupees(20_000) ? 'cheque' : 'cash');
      for (let mo = 13; mo >= 0; mo--) {
        const base = monthStart(addMonths(today, -mo));
        if (base < joined) continue;
        for (let k = int(0, 2); k > 0; k--) {
          const d = addDays(base, int(0, 27));
          if (d <= today && d >= joined) credit(sb, m, d, rupees(int(1, 30) * 500), pick(['cash', 'cash', 'upi'] as const));
        }
        const d = addDays(base, int(0, 27));
        if (chance(0.4) && d <= today && d > joined && balance[sb] > rupees(2_000)) {
          const amount = Math.min(rupees(int(1, 20) * 1000), Math.floor(balance[sb] * 0.4 / 100) * 100);
          push({ date: d, type: 'withdrawal', mode: amount > rupees(20_000) ? 'transfer' : 'cash', amount, memberId: m.id, branch: m.branch, accountId: sb });
          balance[sb] -= amount;
        }
      }
    }
    // Recurring deposit for about a third.
    if (chance(0.35)) {
      const opened = addDays(monthStart(addMonths(today, -int(4, 30))), 4);
      if (opened > joined) {
        const rd = addAccount(m, 'RD', opened, 700);
        const instalment = rupees(pick([1000, 1500, 2000]));
        const tenure = 36;
        rdTerms.push({ accountId: rd, instalmentPaise: instalment, tenureMonths: tenure, instalmentDay: Number(opened.slice(8, 10)), maturityDate: addMonths(opened, tenure) });
        for (let d = opened; d < today; d = addMonths(d, 1)) credit(rd, m, d, instalment, d < windowStart ? 'cash' : pick(['cash', 'auto_debit'] as const));
      }
    }
    // Fixed deposit for some.
    if (chance(0.15)) {
      const opened = addDays(today, -int(30, 700));
      if (opened > joined) {
        const fd = addAccount(m, 'FD', opened, 750);
        const principal = rupees(int(5, 40) * 5000);
        credit(fd, m, opened, principal, pick(['cheque', 'transfer'] as const));
        fdTerms.push({ accountId: fd, principalPaise: principal, termMonths: 24, maturityDate: addMonths(opened, 24), maturityInstruction: 'payout_sb' });
      }
    }
  }

  // ── Loans ──────────────────────────────────────────────────────────────────────────────────
  const borrowers = memberRows.filter((m) => m.status === 'active' && m.joinedOn! < addMonths(today, -6));
  const loanRows: (typeof loans.$inferInsert)[] = [];
  const instRows: (typeof loanInstallments.$inferInsert)[] = [];
  const allocRows: (typeof loanAllocations.$inferInsert)[] = [];
  const guarantorRows: (typeof loanGuarantors.$inferInsert)[] = [];
  const noticeRows: (typeof guarantorNotices.$inferInsert)[] = [];
  const todayDay = Number(today.slice(8, 10));
  let loanSeq = 0;

  const makeLoan = (m: M, kind: 'regular' | 'overdue' | 'npa' | 'due_today' | 'closed' | 'pending' | 'ready') => {
    const scheme = pick(LOAN_SCHEMES);
    const tenure = pick(scheme.tenuresMonths);
    const principal = Math.min(rupees(pick([25_000, 40_000, 50_000, 75_000, 100_000, 150_000])), scheme.maxAmountPaise);
    const monthsAgo = kind === 'closed' ? tenure + int(1, 12) : kind === 'pending' || kind === 'ready' ? 0 : kind === 'npa' ? int(5, Math.min(tenure, 14)) : int(1, Math.min(tenure - 1, 18));
    const emiDay = kind === 'due_today' && todayDay <= 28 ? todayDay : pick([5, 10, 15]);
    const firstDue = `${addMonths(monthStart(today), -monthsAgo + 1).slice(0, 8)}${String(emiDay).padStart(2, '0')}`;
    const issuedOn = addDays(addMonths(firstDue, -1), int(-5, 0));
    const year = (kind === 'pending' || kind === 'ready' ? today : issuedOn).slice(0, 4);
    const id = uuidv7();
    const loanNo = `LN-${year}-${String(++loanSeq * 7 + 100).padStart(4, '0')}`;
    const status: LoanStatus = kind === 'closed' ? 'closed' : kind === 'pending' ? 'pending_approval' : kind === 'ready' ? 'ready_to_issue' : 'active';
    const rows = status === 'active' || status === 'closed' ? schedule(principal, scheme.rateBp, tenure, firstDue) : [];
    const unpaidFrom = kind === 'overdue' ? 1 : kind === 'npa' ? int(2, 4) : 0; // number of latest past dues left unpaid
    const pastDue = rows.filter((r) => r.dueDate < today || (r.dueDate === today && kind !== 'due_today'));
    const paidN = status === 'closed' ? rows.length : Math.max(0, pastDue.length - unpaidFrom);
    let principalPaid = 0;
    rows.forEach((r, i) => {
      const paid = i < paidN;
      instRows.push({ loanId: id, n: r.n, dueDate: r.dueDate, emiPaise: r.emiPaise, principalPaise: r.principalPaise, interestPaise: r.interestPaise, paidPaise: paid ? r.emiPaise : 0, paidOn: paid ? r.dueDate : null });
      if (paid) {
        principalPaid += r.principalPaise;
        const payDate = r.dueDate > today ? today : r.dueDate;
        const txnId = push({ date: payDate, type: 'emi', mode: pick(['cash', 'upi', 'auto_debit'] as const), amount: r.emiPaise, memberId: m.id, branch: m.branch, loanId: id });
        allocRows.push({ txnId, loanId: id, installmentN: r.n, principalPaise: r.principalPaise, interestPaise: r.interestPaise });
      }
    });
    loanRows.push({
      id,
      loanNo,
      memberId: m.id,
      schemeId: ref.schemes[scheme.code],
      purpose: `${scheme.name} needs`,
      principalPaise: principal,
      rateBp: scheme.rateBp,
      tenureMonths: tenure,
      emiPaise: rows[0]?.emiPaise ?? schedule(principal, scheme.rateBp, tenure, today)[0].emiPaise,
      status,
      appliedOn: kind === 'pending' || kind === 'ready' ? addDays(today, -int(1, 6)) : addDays(issuedOn, -int(5, 15)),
      approvedOn: status === 'pending_approval' ? null : kind === 'ready' ? addDays(today, -1) : addDays(issuedOn, -2),
      issuedOn: status === 'active' || status === 'closed' ? issuedOn : null,
      closedOn: status === 'closed' ? rows.at(-1)!.dueDate : null,
      principalOutstandingPaise: status === 'active' ? principal - principalPaid : 0,
      branchId: m.branchId!,
    });
    if (status === 'active' || status === 'closed') {
      push({ date: issuedOn, type: 'disbursal', mode: pick(['neft', 'transfer'] as const), amount: principal, memberId: m.id, branch: m.branch, loanId: id, by: admin });
      push({ date: issuedOn, type: 'fee', mode: 'transfer', amount: Math.max(rupees(250), Math.round(principal / 100 / 100) * 100), memberId: m.id, branch: m.branch, loanId: id, by: admin });
    }
    // Two guarantors from other active members (20% of the loan each).
    const others = memberRows.filter((g) => g.id !== m.id && g.status === 'active');
    for (const g of [pick(others), pick(others)].filter((g, i, a) => a.findIndex((x) => x.id === g.id) === i)) {
      guarantorRows.push({ loanId: id, guarantorMemberId: g.id, requiredBlockPaise: Math.round(principal * 0.2), status: status === 'closed' ? 'released' : status === 'active' ? 'blocked' : 'proposed' });
      if (kind === 'npa' && chance(0.5)) noticeRows.push({ loanId: id, guarantorMemberId: g.id, channel: 'sms', sentAt: new Date(`${addDays(today, -int(1, 20))}T11:00:00+05:30`) });
    }
  };

  const kinds = [
    ...Array<'regular'>(20).fill('regular'),
    ...Array<'overdue'>(4).fill('overdue'),
    ...Array<'npa'>(3).fill('npa'),
    ...Array<'due_today'>(4).fill('due_today'),
    ...Array<'closed'>(4).fill('closed'),
    'pending' as const,
    'pending' as const,
    'ready' as const,
  ];
  kinds.forEach((k, i) => makeLoan(borrowers[i % borrowers.length], k));

  // ── Number everything in posting order and save ────────────────────────────────────────────
  txns.sort((a, b) => (a.postedAt as Date).getTime() - (b.postedAt as Date).getTime());
  const perDay: Record<string, number> = {};
  txns.forEach((t, i) => {
    t.txnNo = `TXN-${String(10_001 + i)}`;
    const key = `${t.businessDate}-${t.direction}`;
    perDay[key] = (perDay[key] ?? 0) + 1;
    // Demo receipt numbers carry the date (RCP-261112-019), so each one is a single document.
    t.receiptNo = `${t.direction === 'in' ? 'RCP' : 'PAY'}-${t.businessDate!.slice(2, 4)}${t.businessDate!.slice(5, 7)}${t.businessDate!.slice(8, 10)}-${String(perDay[key]).padStart(3, '0')}`;
  });
  for (const a of accountRows) a.balancePaise = balance[a.id!] ?? 0;

  await db.insert(accounts).values(accountRows);
  if (rdTerms.length) await db.insert(accountRdTerms).values(rdTerms);
  if (fdTerms.length) await db.insert(accountFdTerms).values(fdTerms);
  for (let i = 0; i < loanRows.length; i += 200) await db.insert(loans).values(loanRows.slice(i, i + 200));
  for (let i = 0; i < instRows.length; i += 500) await db.insert(loanInstallments).values(instRows.slice(i, i + 500));
  for (let i = 0; i < txns.length; i += 500) await db.insert(transactions).values(txns.slice(i, i + 500));
  for (let i = 0; i < allocRows.length; i += 500) await db.insert(loanAllocations).values(allocRows.slice(i, i + 500));
  // Ledger: one balanced journal entry per transaction (same rules as the PostingService).
  const productOf = new Map(accountRows.map((a) => [a.id!, a.product]));
  const allocOf = new Map(allocRows.map((a) => [a.txnId, a]));
  const entryRows: (typeof journalEntries.$inferInsert)[] = [];
  const lineRows: (typeof journalLines.$inferInsert)[] = [];
  for (const t of txns) {
    const product = t.accountId ? productOf.get(t.accountId)! : null;
    const alloc = allocOf.get(t.id!);
    const legs = journalLegs({
      type: t.type,
      mode: t.mode,
      amountPaise: t.amountPaise,
      account: t.accountId ? { id: t.accountId, product: product! } : null,
      loanId: t.loanId,
      allocation: alloc ? { principalPaise: alloc.principalPaise!, interestPaise: alloc.interestPaise!, lateFeePaise: alloc.lateFeePaise ?? 0 } : null,
    });
    const entryId = uuidv7();
    entryRows.push({ id: entryId, txnId: t.id!, businessDate: t.businessDate, narration: `${txnLabel({ type: t.type, product })} · ${t.mode}`, postedAt: t.postedAt });
    for (const l of legs) lineRows.push({ entryId, glCode: l.gl, accountId: l.accountId ?? null, loanId: l.loanId ?? null, debitPaise: l.debitPaise, creditPaise: l.creditPaise });
  }
  // One transaction: every entry must balance when it commits (deferred trigger), even when its lines span chunks.
  await db.transaction(async (tx) => {
    for (let i = 0; i < entryRows.length; i += 1000) await tx.insert(journalEntries).values(entryRows.slice(i, i + 1000));
    for (let i = 0; i < lineRows.length; i += 1000) await tx.insert(journalLines).values(lineRows.slice(i, i + 1000));
  });
  if (guarantorRows.length) await db.insert(loanGuarantors).values(guarantorRows).onConflictDoNothing();
  if (noticeRows.length) await db.insert(guarantorNotices).values(noticeRows);

  return { members: memberRows.length, accounts: accountRows.length, loans: loanRows.length, transactions: txns.length };
}
