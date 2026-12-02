import { sql, type SQL } from 'drizzle-orm';
import { bigint, date, timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { uuidv7 } from '../common/ids';

/** Shared column builders so every table follows the same conventions (backend plan §5). */
export const id = () => uuid().primaryKey().$defaultFn(() => uuidv7());
/** Money is always whole paise in a BIGINT, read as a JS number (exact up to ₹90 lakh crore). */
export const paise = () => bigint({ mode: 'number' });
export const isoDate = () => date({ mode: 'string' });
export const tstz = () => timestamp({ withTimezone: true, mode: 'date' });

export const createdAt = () => tstz().notNull().defaultNow();
export const updatedAt = () =>
  tstz()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** SQL for a CHECK that a text column holds one of `values`. */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.join(
    values.map((v) => sql.raw(`'${v.replace(/'/g, "''")}'`)),
    sql`, `,
  )})`;
}
