/**
 * certificate_sets   all the certificates of one commercial invoice (2% inner bags, container inspected,
 *                    health certificate, labels, rice specification, shipment advice, email reports,
 *                    certificate of weight, Annexure 1, bill of exchange), printed as one PDF.
 *                    `fields` is the set's shared list of typed / changed values; `sections` holds each
 *                    page's own settings (printed or not, date, changed wording).
 */
import { date, index, jsonb, pgTable, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { CertSectionState } from '@rmm/shared';
import { id, recordColumns } from './columns.js';
import { companies } from './masters.js';

export const certificateSets = pgTable(
  'certificate_sets',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    commercialInvoiceId: uuid('commercial_invoice_id').notNull(),
    /** Date printed on every page unless a page has its own. */
    setDate: date('set_date', { mode: 'string' }).notNull(),
    fields: jsonb('fields').$type<Record<string, string>>().notNull().default({}),
    sections: jsonb('sections').$type<Record<string, CertSectionState>>().notNull().default({}),
    ...recordColumns(),
  },
  (t) => [index('certificate_sets_company_idx').on(t.companyId), uniqueIndex('certificate_sets_invoice_uq').on(t.commercialInvoiceId).where(sql`deleted_at is null`)],
);
