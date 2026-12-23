import { rupees } from '../../common/money';

/**
 * What an audit row says on the Audit Log screen (PRD §5.28: "Requested extra limit ₹25,000",
 * "Approved day book · closing cash ₹3,08,150", "Signed in (password + OTP)"…). Pure, unit-tested.
 * Unknown actions fall back to a readable form of the code, so nothing is ever hidden.
 */
type Data = Record<string, unknown> | null | undefined;

const money = (v: unknown) => (typeof v === 'number' ? rupees(v) : '');
const str = (v: unknown) => (v == null ? '' : String(v));

export const MODULE_LABELS: Record<string, string> = {
  auth: 'Login',
  staff: 'Staff',
  settings: 'Settings',
  members: 'Members',
  accounts: 'Deposits',
  cash: 'Transactions',
  limits: 'Daily Top-up',
  loans: 'Loans',
  daybook: 'Day book',
  files: 'Documents',
  reports: 'Reports',
  helpdesk: 'Help desk',
};
export const moduleLabel = (m: string) => MODULE_LABELS[m] ?? m.charAt(0).toUpperCase() + m.slice(1);

const TEXT: Record<string, (a: Data, reason: string | null) => string> = {
  'auth.login.succeeded': () => 'Signed in (password + OTP)',
  'auth.login.password_ok': () => 'Password accepted, code sent',
  'auth.login.failed': () => 'Sign-in failed',
  'auth.login.locked': () => 'Account locked after failed sign-ins',
  'auth.login.refused': (_a, r) => `Sign-in refused${r ? ` · ${r}` : ''}`,
  'auth.login.new_device': () => 'Signed in from a new device',
  'auth.logout': () => 'Signed out',
  'auth.password.changed': () => 'Changed password',
  'auth.session.signed_out': () => 'Signed out a device',
  'auth.session.signed_out_others': () => 'Signed out all other devices',
  'staff.created': () => 'Added staff member',
  'staff.updated': () => 'Edited staff member',
  'staff.disabled': (_a, r) => `Disabled staff account${r ? ` · ${r}` : ''}`,
  'staff.enabled': () => 'Enabled staff account',
  'staff.password_reset': () => 'Reset password (temporary password sent)',
  'staff.self_updated': () => 'Updated own profile',
  'staff.security_updated': () => 'Changed security settings',
  'staff.notification_preferences_updated': () => 'Changed notification preferences',
  'settings.society.updated': () => 'Changed society settings',
  'settings.limit_rules.updated': () => 'Changed daily limit rules',
  'settings.branch.created': (a) => `Added branch ${str(a?.name)}`.trim(),
  'settings.branch.updated': (a) => `Edited branch ${str(a?.name)}`.trim(),
  'member.registered': (a) => `Registered member ${str(a?.fullName)}`.trim(),
  'member.updated': (_a, r) => `Edited member details${r ? ` · ${r}` : ''}`,
  'member.kyc_verified': () => 'Checked KYC originals',
  'member.approved': () => 'Approved membership',
  'member.rejected': (_a, r) => `Rejected membership${r ? ` · ${r}` : ''}`,
  'member.fees_collected': (a) => `Collected registration fees ${money(a?.totalPaise)}`.trim(),
  'account.opened': (a) => `Opened account ${str(a?.accountNo)}`.trim(),
  'txn.posted': (a) => `${str(a?.type) === 'withdrawal' ? 'Withdrawal' : str(a?.type) === 'emi' ? 'EMI' : str(a?.type) === 'disbursal' ? 'Loan payout' : 'Deposit'} ${money(a?.amountPaise)}${a?.mode && a.mode !== 'cash' ? ` · ${str(a.mode).toUpperCase()}` : ''}`,
  'txn.countersign_requested': (a) => `Withdrawal ${money(a?.amountPaise)} sent for countersign`,
  'txn.countersigned': (a) => `Countersigned withdrawal ${money(a?.amountPaise)}`,
  'txn.countersign_declined': (a, r) => `Declined withdrawal ${money(a?.amountPaise)}${r ? ` · ${r}` : ''}`,
  'txn.reversed': (_a, r) => `Reversed entry${r ? ` · ${r}` : ''}`,
  'receipt.reprinted': () => 'Reprinted receipt',
  'limits.topped_up': (a, r) => `Topped up limit +${money(a?.amountPaise)}${r ? ` (${r})` : ''}`,
  'limits.requested': (a) => `Requested extra limit ${money(a?.amountPaise)}`,
  'limits.request_declined': (a) => `Declined extra limit ${money(a?.amountPaise)}`,
  'loan.draft_saved': () => 'Saved loan draft',
  'loan.applied': (a) => `Applied for a loan ${money(a?.amountPaise)}`.trim(),
  'loan.funds_blocked': (a) => `Blocked guarantor funds ${money(a?.blockedPaise)}`.trim(),
  'loan.approved': (a) => `Approved loan ${money(a?.amountPaise)}`.trim(),
  'loan.rejected': (_a, r) => `Rejected loan${r ? ` · ${r}` : ''}`,
  'loan.issued': (a) => `Issued loan ${money(a?.netPaidPaise ?? a?.amountPaise)}`.trim(),
  'loan.emi_received': (a) => `Received EMI ${money(a?.amountPaise)}`.trim(),
  'loan.closed': () => 'Loan closed (all EMIs paid)',
  'loan.foreclosed': (a) => `Foreclosed loan ${money(a?.amountPaise)}`.trim(),
  'guarantors.notified': (a) => `Notified ${str(a?.guarantors)} guarantor${a?.guarantors === 1 ? '' : 's'} (letter)${a?.automatic ? ' · automatic' : ''}`,
  'daybook.counted': (a) => `Counted cash${typeof a?.differencePaise === 'number' ? (a.differencePaise === 0 ? ' · matched' : ` · ${a.differencePaise < 0 ? 'short' : 'excess'} ${rupees(Math.abs(a.differencePaise))}`) : ''}`,
  'daybook.approved': (a) => `Approved day book · closing cash ${money(a?.closingPaise)}`,
  'daybook.reopened': (_a, r) => `Reopened day book${r ? ` · ${r}` : ''}`,
  'file.uploaded': (a) => `Uploaded ${str(a?.name)}`.trim(),
  'file.viewed': (a) => `${a?.download ? 'Downloaded' : 'Viewed'} ${str(a?.name)}`.trim(),
  'file.deleted': (a) => `Removed ${str(a?.name)}`.trim(),
  'report.exported': (a) => `Generated report ${str(a?.fileName)}${typeof a?.rows === 'number' ? ` · ${a.rows} rows` : ''}`,
  'report.downloaded': (a) => `Downloaded report ${str(a?.name)}`.trim(),
  'export.downloaded': () => 'Exported CSV',
  'ticket.raised': (a) => `Raised ticket · ${str(a?.subject)}`,
  'ticket.commented': () => 'Commented on ticket',
  'ticket.status_changed': (a) => `Ticket marked ${str(a?.statusLabel ?? a?.status)}`,
};

/** Every action code that has its own wording (tests check each one reads well). */
export const WORDED_ACTIONS = () => Object.keys(TEXT);

export function actionText(action: string, after: unknown, reason: string | null): string {
  const f = TEXT[action];
  if (f) return f(after as Data, reason);
  const words = action.replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
