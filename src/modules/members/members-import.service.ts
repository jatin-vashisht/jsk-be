import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { inArray, sql } from 'drizzle-orm';
import type { AuthContext } from '../../common/auth/auth-context';
import { FieldCipher } from '../../common/crypto';
import { AppError } from '../../common/errors';
import { Clock } from '../../common/clock';
import { DB, type Db } from '../../db/db.module';
import { AccountsService } from '../accounts/accounts.service';
import { AuditService } from '../audit/audit.service';
import type { PostingMeta } from '../cash/posting.service';
import { branches } from '../settings/settings.schema';
import { IMPORT_COLUMNS, parseImportRow, type ImportedMember } from './import-rules';
import { memberNominees, members } from './members.schema';

export type ImportError = { row: number; field: string; message: string };

/** The template's example row (also documents each column). */
const EXAMPLE: Record<(typeof IMPORT_COLUMNS)[number], string> = {
  account_no: '', full_name: 'Sunita Devi', father_or_husband_name: 'Ram Prakash', date_of_birth: '20/05/1990', gender: 'female', mobile: '9811045672', email: 'sunita@example.com',
  aadhaar: '', pan: '', address: 'H.No. 7, Gali 2, Swaroop Nagar', city: 'Delhi', district: 'North West Delhi', state: 'Delhi', pin_code: '110042', membership_type: 'ordinary',
  joined_on: '01/04/2021', branch_code: 'HO', nominee_name: 'Ram Prakash', nominee_relation: 'spouse', compulsory_monthly: '500', open_savings: 'yes',
};
const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/**
 * Members CSV import (DEC-25): every row is checked (fields, duplicates in the file and in the database, branches)
 * and the members are created only when every row is right — all or nothing. Imported members are active with KYC
 * pending; their compulsory-deposit account (and savings when asked) opens with a zero balance.
 */
@Injectable()
export class MembersImportService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(Clock) private readonly clock: Clock,
    @Inject(FieldCipher) private readonly cipher: FieldCipher,
    @Inject(AccountsService) private readonly accountsService: AccountsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  template(): string {
    return `${IMPORT_COLUMNS.join(',')}\n${IMPORT_COLUMNS.map((c) => csvCell(EXAMPLE[c])).join(',')}\n`;
  }

  /** Checks every row; with `commit`, creates the members when there is nothing to fix. */
  async importRows(rows: Record<string, string>[], commit: boolean, auth: AuthContext, meta: PostingMeta) {
    const today = this.clock.today();
    const errors: ImportError[] = [];
    const parsed: { row: number; value: ImportedMember }[] = [];
    rows.forEach((raw, i) => {
      const r = parseImportRow(raw, today);
      if (r.ok) parsed.push({ row: i + 2, value: r.value });
      else for (const [field, message] of Object.entries(r.errors)) errors.push({ row: i + 2, field, message });
    });

    // Duplicates inside the file.
    const firstSeen = (key: (v: ImportedMember) => string | null, field: string, label: string) => {
      const seen = new Map<string, number>();
      for (const p of parsed) {
        const k = key(p.value);
        if (!k) continue;
        if (seen.has(k)) errors.push({ row: p.row, field, message: `Same ${label} as row ${seen.get(k)}` });
        else seen.set(k, p.row);
      }
    };
    firstSeen((v) => v.aadhaar, 'aadhaar', 'Aadhaar');
    firstSeen((v) => v.pan, 'pan', 'PAN');
    firstSeen((v) => v.accountNo, 'account_no', 'account number');

    // Against the database: Aadhaar / PAN already registered, account numbers taken, branches that exist.
    const hashes = (pick: (v: ImportedMember) => string | null) => [...new Set(parsed.map((p) => pick(p.value)).filter((x): x is string => !!x).map((x) => this.cipher.hash(x)))];
    const [aadhaarTaken, panTaken, noTaken, branchRows] = await Promise.all([
      hashes((v) => v.aadhaar).length ? this.db.select({ h: members.aadhaarHash, no: members.memberNo }).from(members).where(inArray(members.aadhaarHash, hashes((v) => v.aadhaar))) : [],
      hashes((v) => v.pan).length ? this.db.select({ h: members.panHash, no: members.memberNo }).from(members).where(inArray(members.panHash, hashes((v) => v.pan))) : [],
      parsed.some((p) => p.value.accountNo) ? this.db.select({ no: members.memberNo }).from(members).where(inArray(members.memberNo, parsed.map((p) => p.value.accountNo).filter((x): x is string => !!x))) : [],
      this.db.select({ id: branches.id, code: branches.code }).from(branches),
    ]);
    const aadhaarBy = new Map(aadhaarTaken.map((x) => [x.h, x.no]));
    const panBy = new Map(panTaken.map((x) => [x.h, x.no]));
    const taken = new Set(noTaken.map((x) => x.no));
    const branchId = new Map(branchRows.map((b) => [b.code, b.id]));
    for (const p of parsed) {
      const v = p.value;
      if (v.aadhaar && aadhaarBy.has(this.cipher.hash(v.aadhaar))) errors.push({ row: p.row, field: 'aadhaar', message: `This Aadhaar is already registered (${aadhaarBy.get(this.cipher.hash(v.aadhaar))})` });
      if (v.pan && panBy.has(this.cipher.hash(v.pan))) errors.push({ row: p.row, field: 'pan', message: `This PAN is already registered (${panBy.get(this.cipher.hash(v.pan))})` });
      if (v.accountNo && taken.has(v.accountNo)) errors.push({ row: p.row, field: 'account_no', message: `${v.accountNo} is already a member` });
      if (v.branchCode && !branchId.has(v.branchCode)) errors.push({ row: p.row, field: 'branch_code', message: `No branch ${v.branchCode}` });
    }
    errors.sort((a, b) => a.row - b.row);
    const bad = new Set(errors.map((e) => e.row));
    const summary = { total: rows.length, valid: rows.length - bad.size, errors };
    if (!commit) return { ...summary, created: [] as { row: number; memberNo: string; fullName: string }[] };
    if (errors.length) throw new AppError(HttpStatus.BAD_REQUEST, 'IMPORT_INVALID', `Fix ${bad.size} row${bad.size === 1 ? '' : 's'} first: nothing was imported.`, summary);

    const created = await this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('members.register'))`);
      const [r] = (await tx.execute(sql`select coalesce(max(substring(member_no from 3)::int), 0) as last from ${members} where member_no ~ '^10[0-9]{4,}$'`)).rows as { last: number }[];
      const provided = new Set(parsed.map((p) => p.value.accountNo).filter(Boolean));
      let next = Number(r.last) + 1;
      const nextNo = () => {
        let no = `10${String(next).padStart(4, '0')}`;
        while (provided.has(no)) no = `10${String(++next).padStart(4, '0')}`;
        next++;
        return no;
      };
      const out: { row: number; memberNo: string; fullName: string }[] = [];
      for (const { row, value: v } of parsed) {
        const no = v.accountNo ?? nextNo();
        const [m] = await tx
          .insert(members)
          .values({
            memberNo: no,
            fullName: v.fullName,
            fatherSpouseName: v.fatherSpouseName,
            dateOfBirth: v.dateOfBirth,
            gender: v.gender,
            mobile: v.mobile,
            email: v.email,
            addressLine: v.address,
            city: v.city,
            district: v.district,
            state: v.state,
            pinCode: v.pinCode,
            aadhaarEnc: v.aadhaar ? this.cipher.encrypt(v.aadhaar) : null,
            aadhaarLast4: v.aadhaar ? v.aadhaar.slice(-4) : null,
            aadhaarHash: v.aadhaar ? this.cipher.hash(v.aadhaar) : null,
            panEnc: v.pan ? this.cipher.encrypt(v.pan) : null,
            panLast4: v.pan ? v.pan.slice(-4) : null,
            panHash: v.pan ? this.cipher.hash(v.pan) : null,
            form60: !v.pan,
            membershipType: v.membershipType,
            sharesApplied: 0,
            compulsoryMonthlyPaise: v.compulsoryMonthlyPaise,
            status: 'active',
            kycStatus: 'pending',
            branchId: v.branchCode ? branchId.get(v.branchCode)! : auth.staff.branchId,
            joinedOn: v.joinedOn,
            approvedOn: v.joinedOn,
            approvedByStaffId: auth.staff.id,
            registeredByStaffId: auth.staff.id,
          })
          .returning({ id: members.id, branchId: members.branchId });
        if (v.nominee) await tx.insert(memberNominees).values({ memberId: m.id, name: v.nominee.name, relation: v.nominee.relation, sharePct: 100, position: 0 });
        await this.accountsService.membershipAccounts(tx, { id: m.id, memberNo: no, branchId: m.branchId }, { savings: v.openSavings });
        out.push({ row, memberNo: no, fullName: v.fullName });
      }
      await this.audit.record(
        {
          action: 'member.imported',
          module: 'members',
          actor: { type: 'staff', id: auth.staff.id, name: auth.staff.fullName, role: auth.staff.roleCode },
          record: { type: 'member', id: out.map((o) => o.memberNo).join(',').slice(0, 200) },
          after: { count: out.length, memberNos: out.map((o) => o.memberNo) },
          request: meta,
        },
        tx,
      );
      return out;
    });
    return { ...summary, created };
  }
}
