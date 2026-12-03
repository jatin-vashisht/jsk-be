import type { Db } from '../../src/db/db.module';
import { limitRules } from '../../src/modules/settings/settings.schema';

/**
 * For suites about postings, the ledger and receipts (not daily limits — limits.test.ts covers those):
 * cash isn't blocked for want of a top-up, but usage is still recorded through the same code.
 */
export const limitsNotEnforced = (db: Db) => db.update(limitRules).set({ enforce: false });
