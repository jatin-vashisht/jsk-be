/**
 * Every table, collected for Drizzle's typed query API and for drizzle-kit migrations.
 * Each module owns its `*.schema.ts`; this file only re-exports them.
 */
export * from '../modules/settings/settings.schema';
export * from '../modules/access/access.schema';
export * from '../modules/staff/staff.schema';
export * from '../modules/auth/auth.schema';
export * from '../modules/audit/audit.schema';
export * from '../modules/members/members.schema';
export * from '../modules/accounts/accounts.schema';
export * from '../modules/loans/loans.schema';
export * from '../modules/cash/cash.schema';
export * from '../modules/daybook/daybook.schema';
export * from '../modules/notifications/notifications.schema';
export * from '../modules/files/files.schema';
export * from '../modules/reports/reports.schema';
export * from '../modules/helpdesk/helpdesk.schema';
