/**
 * Directors → Shipment costing: the same order → lot → invoice cost tree as Sales → Expenses, but across
 * ALL companies (admin connection) and in ₹ or US$, read-only. Shows which charges hit which PO / lot /
 * invoice and the tentative costing per shipment. Directors-only (404 to everyone else).
 */
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireCtx, requireDirector } from '../../core/context.js';
import { ensureUsdHistory } from '../exchange-rates.js';
import { buildCostTree, type Run } from '../expenses/tree.js';
import type { MisCurrency } from '../mis/filter.js';
import { crossCompany } from './sql.js';

type Row = Record<string, unknown>;
const ccyOf = (q: Record<string, unknown>): MisCurrency => (String(q?.ccy ?? '').toUpperCase() === 'INR' ? 'INR' : 'USD');
const uuidOr = (v: unknown) => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export async function costing(ccy: MisCurrency, companyId: string | null) {
  if (ccy === 'USD') {
    // charges are in ₹ dated by lot / invoice / order — make sure the US$ rates reach back that far
    const [first] = (await crossCompany((db) =>
      db.execute(sql`select to_char(min(d), 'YYYY-MM-DD') as d from (
        select min(document_date) as d from commercial_invoices where deleted_at is null
        union all select min(document_date) from proforma_invoices where deleted_at is null
        union all select min(created_at)::date from shipment_charges where deleted_at is null) x`),
    )) as unknown as { d: string | null }[];
    if (first?.d) await ensureUsdHistory(first.d);
  }
  return crossCompany(async (db) => {
    const run: Run = async (q) => (await db.execute(q)) as unknown as Row[];
    const tree = await buildCostTree(run, ccy, companyId);
    const companies = await run(sql`select id, name from companies where deleted_at is null order by name`);
    return { ...tree, companies: companies.map((c) => ({ id: String(c.id), name: String(c.name) })) };
  });
}

export async function costingRoutes(app: FastifyInstance) {
  app.get('/directors/costing', async (req) => {
    requireDirector(requireCtx(req));
    const q = req.query as Record<string, unknown>;
    return costing(ccyOf(q), uuidOr(q.companyId));
  });
}
