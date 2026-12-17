/**
 * Directors allowlist — the ONLY gate for the hidden "Directors" board.
 *
 * Deliberately outside the RBAC permission system: super admins bypass every permission
 * (see core/context.ts `can`), so a permission could never hide this board from them. Instead,
 * access is granted ONLY by an explicit row here, checked directly (see `isUserDirector`).
 * Being a super admin or an administrator grants nothing — only a row in this table does.
 *
 * Global (not company-scoped): a director is a person, the same across every company, so this
 * table carries no company_id and has no RLS policy (like `users` and `roles`).
 */
import { pgTable, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './core.js';

export const directors = pgTable('directors', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: uuid('created_by'),
});
