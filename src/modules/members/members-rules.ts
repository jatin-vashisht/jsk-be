import { addMonths, addDays, type IsoDate } from '../../common/dates';
import { rupees } from '../../common/money';

/** Pure rules for Members (unit-tested without a database). */

/** "ABCPS1234K" → last 4 "234K" → shown as "XXXXXX234K". */
export function maskPan(last4: string | null): string | null {
  return last4 ? `XXXXXX${last4}` : null;
}

/** Bank account on file, shown as "XXXX4590". */
export function maskAccount(last4: string | null): string | null {
  return last4 ? `XXXX${last4}` : null;
}

export type RegistrationFeeSettings = { admissionFeePaise: number; shareValuePaise: number; firstCompulsoryDepositPaise: number; passbookFeePaise: number };

/** The admission receipt lines (PRD §5.6): admission + n shares + first compulsory deposit + passbook & ID card. */
export function registrationFees(shares: number, s: RegistrationFeeSettings) {
  const lines = [
    { code: 'admission', label: 'Admission fee', amountPaise: s.admissionFeePaise },
    { code: 'shares', label: `Share capital (${shares} × ${rupees(s.shareValuePaise)})`, amountPaise: shares * s.shareValuePaise },
    { code: 'first_cd', label: 'First compulsory deposit', amountPaise: s.firstCompulsoryDepositPaise },
    { code: 'passbook', label: 'Passbook & ID card', amountPaise: s.passbookFeePaise },
  ];
  return { lines, totalPaise: lines.reduce((n, l) => n + l.amountPaise, 0) };
}

export const JOINED_FILTERS = ['any', '30d', '12m', 'over_1y'] as const;
export type JoinedFilter = (typeof JOINED_FILTERS)[number];

/** Members list "Joined" filter → date bounds (inclusive `from`, exclusive `before`). */
export function joinedRange(filter: JoinedFilter, today: IsoDate): { from?: IsoDate; before?: IsoDate } {
  if (filter === '30d') return { from: addDays(today, -30) };
  if (filter === '12m') return { from: addMonths(today, -12) };
  if (filter === 'over_1y') return { before: addMonths(today, -12) };
  return {};
}

/** A member is "New" for 30 days after registering. */
export function isNewMember(joinedOn: IsoDate, today: IsoDate): boolean {
  return joinedOn > addDays(today, -30);
}

export const LOAN_STATUS_TEXT: Record<string, string> = {
  draft: 'draft',
  block_pending: 'waiting for guarantor funds',
  pending_approval: 'pending approval',
  ready_to_issue: 'ready to issue',
  active: 'active',
};

/** Labels for the edit history ("Mobile: 98110… → 98712…"). Order = the edit form's order. */
export const EDITABLE_FIELDS = {
  mobile: 'Mobile',
  email: 'Email',
  occupation: 'Occupation',
  addressLine: 'House / street',
  locality: 'Locality / village',
  city: 'City',
  state: 'State',
  pinCode: 'PIN code',
  nomineeName: 'Nominee name',
  nomineeRelation: 'Nominee relation',
  bankName: 'Bank',
  bankBranch: 'Bank branch',
  ifsc: 'IFSC',
  bankAccount: 'Bank account',
} as const;
export type EditableField = keyof typeof EDITABLE_FIELDS;
export const EDITABLE_ORDER = Object.keys(EDITABLE_FIELDS) as EditableField[];

/** "Recent activity" titles from the audit log. */
export function activityTitle(action: string, after: Record<string, unknown> | null): string {
  switch (action) {
    case 'member.registered':
      return 'Registered · waiting for committee approval';
    case 'member.kyc_verified':
      return 'KYC documents verified in person';
    case 'member.approved':
      return `Membership approved (resolution ${String(after?.resolutionNo ?? '')})`;
    case 'member.fees_collected':
      return `Registration fees collected (receipt ${String(after?.receiptNo ?? '')})`;
    case 'member.rejected':
      return 'Application rejected';
    case 'member.updated': {
      // In the edit form's order (the database stores JSON keys in its own order).
      const rank = (k: string) => (k in EDITABLE_FIELDS ? EDITABLE_ORDER.indexOf(k as EditableField) : EDITABLE_ORDER.length);
      const fields = Object.keys(after ?? {})
        .sort((a, b) => rank(a) - rank(b))
        .map((k) => EDITABLE_FIELDS[k as EditableField]?.toLowerCase() ?? k);
      return `Details updated: ${fields.join(', ')}`;
    }
    default:
      return action;
  }
}
