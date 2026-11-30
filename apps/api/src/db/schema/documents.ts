/**
 * Builds the sales document tables (header, lines, terms, containers) from the shared
 * document registry, the same way masters are built from the entity registry.
 * Every table carries company_id and is isolated by Row Level Security (see rls.ts).
 */
import { DOC_LIST, type DocDef, type DocKey } from '@rmm/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
  type PgColumnBuilderBase,
} from 'drizzle-orm/pg-core';
import { containerFieldsOf } from '@rmm/shared';
import { id, recordColumns } from './columns.js';
import { column as masterColumn, masterTables, snake, type AnyTable } from './masters.js';
import type { FieldDef } from '@rmm/shared';

/**
 * A required ref that has a free-text companion may be stored as text only, so its column must
 * allow NULL; "record or text" is enforced by the document validation instead.
 */
const docColumn = (fields: FieldDef[], f: FieldDef) =>
  masterColumn(f.type === 'ref' && f.required && fields.some((x) => x.freeTextOf === f.name) ? { ...f, required: false } : f);

export interface DocTables {
  header: AnyTable;
  lines: AnyTable | null;
  terms: AnyTable | null;
  containers: AnyTable | null;
}

export const docTables = {} as Record<DocKey, DocTables>;

const companyColumn = () =>
  uuid('company_id')
    .notNull()
    .references((): AnyPgColumn => masterTables.companies.id, { onDelete: 'restrict' });

function headerTable(def: DocDef): AnyTable {
  const cols: Record<string, PgColumnBuilderBase> = { id: id(), companyId: companyColumn() };
  for (const f of def.header) {
    if (f.name === 'documentNumber') cols[f.name] = text('document_number').notNull();
    else if (f.type === 'doc') cols[f.name] = uuid(snake(f.name)).references((): AnyPgColumn => docTables[f.ref as DocKey].header.id, { onDelete: 'restrict' });
    else cols[f.name] = docColumn(def.header, f);
  }
  for (const t of def.totals) {
    if (!cols[t.name]) cols[t.name] = numeric(snake(t.name), { precision: 18, scale: t.scale }).notNull().default('0');
  }
  cols.amountInWords = text('amount_in_words');
  // Admin lock: a locked document cannot be edited or deleted until it is unlocked.
  cols.locked = boolean('locked').notNull().default(false);
  cols.lockedAt = timestamp('locked_at', { withTimezone: true });
  cols.lockedBy = uuid('locked_by');
  // Manual list order (move up/down); defaults to the creation time so the newest is on top.
  cols.sortOrder = doublePrecision('sort_order');
  Object.assign(cols, recordColumns());
  return pgTable(def.table, cols, (t) => [
    uniqueIndex(`${def.table}_number_uq`).on(t.companyId, t.documentNumber).where(sql`deleted_at is null`),
    index(`${def.table}_company_date_idx`).on(t.companyId, t.documentDate),
    ...def.header.filter((f) => f.type === 'ref' || f.type === 'doc').map((f) => index(`${def.table}_${snake(f.name)}_idx`).on(t[f.name])),
  ]) as AnyTable;
}

function childTable(name: string, parent: AnyTable, extra: Record<string, PgColumnBuilderBase>): AnyTable {
  return pgTable(
    name,
    {
      id: id(),
      companyId: companyColumn(),
      documentId: uuid('document_id')
        .notNull()
        .references((): AnyPgColumn => parent.id, { onDelete: 'cascade' }),
      position: integer('position').notNull(),
      ...extra,
    },
    (t) => [index(`${name}_document_idx`).on(t.documentId, t.position)],
  ) as AnyTable;
}

for (const def of DOC_LIST) {
  const header = headerTable(def);
  // Header-only documents (OBL, certificates) have no line / terms child tables.
  let lines: AnyTable | null = null;
  if (def.linesTable && def.lines.length) {
    const lineCols: Record<string, PgColumnBuilderBase> = {};
    for (const f of def.lines) lineCols[f.name] = docColumn(def.lines, f);
    lineCols.amount = numeric('amount', { precision: 15, scale: 2 }).notNull().default('0');
    /** The parent document's line this one was generated from (balance tracking). */
    lineCols.sourceLineId = uuid('source_line_id');
    lines = childTable(def.linesTable, header, lineCols);
  }
  const terms = def.termsTable
    ? childTable(def.termsTable, header, {
        tcTemplateId: uuid('tc_template_id').references((): AnyPgColumn => masterTables.tcTemplates.id, { onDelete: 'set null' }),
        content: text('content').notNull(),
      })
    : null;
  let containers: AnyTable | null = null;
  if (def.containers) {
    const containerCols: Record<string, PgColumnBuilderBase> = {};
    for (const f of containerFieldsOf(def)) containerCols[f.name] = masterColumn(f);
    containers = childTable(`${def.table.replace(/s$/, '')}_containers`, header, containerCols);
  }
  docTables[def.key] = { header, lines, terms, containers };
}

/** Every company-scoped document table (RLS policies are applied to each). */
export const DOCUMENT_TABLE_NAMES = DOC_LIST.flatMap((d) => [
  d.table,
  ...(d.linesTable && d.lines.length ? [d.linesTable] : []),
  ...(d.termsTable ? [d.termsTable] : []),
  ...(d.containers ? [`${d.table.replace(/s$/, '')}_containers`] : []),
]);

// Named exports so drizzle-kit discovers the tables.
export const proformaInvoices = docTables.proformaInvoices.header;
export const proformaInvoiceLines = docTables.proformaInvoices.lines;
export const proformaInvoiceTerms = docTables.proformaInvoices.terms;
export const productionOrders = docTables.productionOrders.header;
export const productionOrderLines = docTables.productionOrders.lines;
export const productionOrderTerms = docTables.productionOrders.terms;
export const commercialInvoices = docTables.commercialInvoices.header;
export const commercialInvoiceLines = docTables.commercialInvoices.lines;
export const commercialInvoiceTerms = docTables.commercialInvoices.terms;
export const commercialInvoiceContainers = docTables.commercialInvoices.containers!;
export const oceanBills = docTables.oceanBills.header;
export const certificates = docTables.certificates.header;
export const selfSealings = docTables.selfSealings.header;
export const selfSealingContainers = docTables.selfSealings.containers!;
