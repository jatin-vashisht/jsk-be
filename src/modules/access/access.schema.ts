import { integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

/** Roles, permission keys and the role → permission defaults (backend plan §4.4). */

export const roles = pgTable('roles', {
  code: text().primaryKey(),
  name: text().notNull(),
  description: text().notNull().default(''),
  sortOrder: integer().notNull().default(0),
});

export const permissions = pgTable('permissions', {
  key: text().primaryKey(),
  description: text().notNull().default(''),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleCode: text()
      .notNull()
      .references(() => roles.code, { onDelete: 'cascade' }),
    permissionKey: text()
      .notNull()
      .references(() => permissions.key, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.roleCode, t.permissionKey] })],
);
