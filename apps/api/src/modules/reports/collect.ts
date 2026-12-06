/**
 * Collect a report dataset ACROSS every company the caller may see.
 *
 * The database enforces company isolation with Row Level Security (rls.ts): a single query can only
 * ever see one company's rows. So we run the dataset's per-company SQL once per company, each inside
 * its own tenant transaction (app.company_id set to that company), tag every row with the company,
 * and concatenate — grouped by company name. A non-super-admin only ever sees the companies they are
 * a member of; a super admin sees every active company. Nothing can leak across tenants.
 */
import type { SessionCompany } from '@rmm/shared';
import { db } from '../../db/client.js';
import { inCompanyTx, type RequestContext } from '../../core/context.js';
import { companiesForUser } from '../../core/access.js';
import { misFilterOptions, type MisFilter } from '../mis/filter.js';
import { DATASET_MAP, type ReportColumn, type ReportDataset } from './datasets.js';

/** Overall ceiling on merged rows, so a many-company pull stays bounded. */
const MAX_ROWS = 50000;

export interface CollectedReport {
  key: string;
  label: string;
  /** Columns to render, Company prepended when more than one company is in scope. */
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  companies: { id: string; code: string; name: string }[];
  truncated: boolean;
}

/** Companies the caller may pull, optionally narrowed to one they chose (and are allowed to see). */
export async function reportCompanies(ctx: RequestContext, onlyCompanyId?: string | null): Promise<SessionCompany[]> {
  const all = await inCompanyTx(ctx.companyId, (tx) => companiesForUser(tx, ctx.userId, ctx.isSuperAdmin));
  if (onlyCompanyId) return all.filter((c) => c.id === onlyCompanyId);
  return all;
}

export async function collectReport(
  ctx: RequestContext,
  key: string,
  filter: MisFilter,
  onlyCompanyId?: string | null,
): Promise<CollectedReport> {
  const def: ReportDataset = DATASET_MAP[key] ?? DATASET_MAP.invoices;
  const companies = await reportCompanies(ctx, onlyCompanyId);
  const multi = companies.length > 1;

  const rows: Record<string, unknown>[] = [];
  let truncated = false;
  for (const co of companies) {
    if (rows.length >= MAX_ROWS) {
      truncated = true;
      break;
    }
    const part = (await inCompanyTx(co.id, (tx) => tx.execute(def.build(filter)))) as unknown as Record<string, unknown>[];
    for (const r of part) {
      if (rows.length >= MAX_ROWS) {
        truncated = true;
        break;
      }
      // Coerce the Postgres numeric strings to real numbers so exports format and total correctly.
      for (const c of def.columns) if (c.num && r[c.key] != null) r[c.key] = Number(r[c.key]);
      rows.push(multi ? { company: co.name, company_code: co.code, ...r } : r);
    }
  }

  const columns: ReportColumn[] = multi
    ? [{ key: 'company', label: 'Company', width: 22 }, ...def.columns]
    : def.columns;

  return {
    key: def.key,
    label: def.label,
    columns,
    rows,
    companies: companies.map((c) => ({ id: c.id, code: c.code, name: c.name })),
    truncated,
  };
}

interface FilterOptions {
  buyers: { id: string; name: string }[];
  countries: { id: string; name: string }[];
  currencies: { id: string; code: string }[];
  products: { id: string; name: string; variety: string }[];
}

/** Filter choices merged across every company the caller may see, de-duplicated by id. */
export async function reportFilterOptions(ctx: RequestContext, onlyCompanyId?: string | null): Promise<FilterOptions> {
  const companies = await reportCompanies(ctx, onlyCompanyId);
  const buyers = new Map<string, { id: string; name: string }>();
  const countries = new Map<string, { id: string; name: string }>();
  const currencies = new Map<string, { id: string; code: string }>();
  const products = new Map<string, { id: string; name: string; variety: string }>();
  for (const co of companies) {
    const o = (await inCompanyTx(co.id, (tx) => misFilterOptions(tx))) as unknown as FilterOptions;
    for (const b of o.buyers) buyers.set(b.id, b);
    for (const c of o.countries) countries.set(c.id, c);
    for (const c of o.currencies) currencies.set(c.id, c);
    for (const p of o.products) products.set(p.id, p);
  }
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    buyers: [...buyers.values()].sort(byName),
    countries: [...countries.values()].sort(byName),
    currencies: [...currencies.values()].sort((a, b) => a.code.localeCompare(b.code)),
    products: [...products.values()].sort(byName),
  };
}
