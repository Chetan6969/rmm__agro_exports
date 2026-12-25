/**
 * Directors → Export interest. Every interest that comes with export finance, in one place: usance and
 * overdue interest the buyer pays (income), bill-discounting and packing-credit interest the bank charges
 * (cost), and the interest-equalisation benefit (income). Suggests what should be recorded (usance due on
 * usance orders, overdue interest accruing) and shows the margin after interest.
 *
 * Directors only; reads span all companies on the admin connection; writes run in one transaction with an
 * audit row. The computed amount is always worked out on the server with the shared formula.
 */
import { INTEREST_KIND_KEYS, INTEREST_STATUSES, add, cmp, daysBetween, div, interestAmount, interestDirection, isDecimal, mul, round, sub } from '@rmm/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { requireCtx, requireDirector } from '../../core/context.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { adminDb } from '../../db/client.js';
import { exportInterest } from '../../db/schema/index.js';
import { ensureUsdHistory } from '../exchange-rates.js';
import { fx, fxFromInr, usdInrOn, type MisCurrency } from '../mis/filter.js';
import { auditCtx, resolveCompany } from './hedging.js';
import { isInterestChargeSql, liveChargesSql } from '../expenses/sql.js';
import { crossCompany, orderOfInvoiceSql, receivablesCte } from './sql.js';

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null ? '' : String(v));
const ccyOf = (q: Record<string, unknown>): MisCurrency => (String(q?.ccy ?? '').toUpperCase() === 'INR' ? 'INR' : 'USD');

// ------------------------------------------------------------------ overview

export async function interestOverview(ccy: MisCurrency) {
  if (ccy === 'USD') {
    const [first] = (await crossCompany((tx) =>
      tx.execute(sql`select to_char(least(
          (select min(document_date) from commercial_invoices where deleted_at is null),
          (select min(from_date) from export_interest where deleted_at is null)), 'YYYY-MM-DD') as d`),
    )) as unknown as { d: string | null }[];
    if (first?.d) await ensureUsdHistory(first.d).catch(() => null);
  }
  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Row[];
    const onDate = sql`coalesce(e.settled_date, e.to_date)`;

    const entryRows = await rows(sql`
      select e.id, e.company_id, comp.name as company, e.kind, e.counterparty, e.reference, e.currency_code,
             e.principal::text as principal, e.rate_pct::text as rate_pct,
             to_char(e.from_date, 'YYYY-MM-DD') as from_date, to_char(e.to_date, 'YYYY-MM-DD') as to_date,
             (e.to_date - e.from_date)::int as days, e.day_basis,
             e.computed_amount::text as computed_amount, e.actual_amount::text as actual_amount,
             e.status, to_char(e.settled_date, 'YYYY-MM-DD') as settled_date, e.note, e.version,
             e.commercial_invoice_id, ci.document_number as invoice_number,
             e.proforma_invoice_id, pi.document_number as order_number,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), nullif(pi.buyer_id_text, ''), '-') as buyer,
             -- ₹ per unit of the entry's currency on the day it settled (else its end date), and USD/INR then
             (case when e.currency_code = 'INR' then 1 else coalesce(
               (select er.rate_to_inr from exchange_rates er where er.currency_code = e.currency_code and er.rate_date <= ${onDate}
                 order by er.rate_date desc, (er.source = 'fawazahmed0') desc limit 1),
               (select er.rate_to_inr from exchange_rates er where er.currency_code = e.currency_code order by er.rate_date asc limit 1),
               (select cu.exchange_rate from currencies cu where cu.code = e.currency_code and cu.deleted_at is null limit 1)) end)::text as inr_rate,
             (${usdInrOn(onDate)})::text as usd_inr
        from export_interest e
        left join companies comp on comp.id = e.company_id
        left join commercial_invoices ci on ci.id = e.commercial_invoice_id
        left join proforma_invoices pi on pi.id = e.proforma_invoice_id
        left join customers cust on cust.id = coalesce(ci.buyer_id, pi.buyer_id)
       where e.deleted_at is null
       order by e.to_date desc, e.created_at desc`);

    // Usance orders: each invoice should carry its usance interest. Those with a BL date can be prefilled.
    const usance = await rows(sql`
      select ci.id, ci.company_id, comp.name as company, ci.document_number as number,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             ci.invoice_total::text as principal, to_char(ci.bl_date, 'YYYY-MM-DD') as bl_date,
             pi.lc_tenor_days as tenor, pi.document_number as order_number
        from commercial_invoices ci
        left join lateral ${orderOfInvoiceSql('ci')} pi on true
        left join companies comp on comp.id = ci.company_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cu on cu.id = ci.currency_id
       where ci.deleted_at is null and ci.status <> 'CANCELLED' and coalesce(pi.lc_tenor_days, 0) > 0
         and not exists (select 1 from export_interest x where x.commercial_invoice_id = ci.id and x.kind = 'USANCE' and x.deleted_at is null)
       order by ci.bl_date nulls last, ci.document_number`);

    // Past-due receivables (dispatched invoices, FIFO schedule) with no overdue-interest entry yet.
    const overdue = await rows(sql`${receivablesCte(sql`1`)}
      select r.id, ci.company_id, comp.name as company, ci.document_number as number,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             sum(r.pending_native)::text as pending, to_char(min(r.due_date), 'YYYY-MM-DD') as due_date,
             (current_date - min(r.due_date))::int as days_overdue
        from recv r
        join commercial_invoices ci on ci.id = r.id
        left join companies comp on comp.id = ci.company_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cu on cu.id = ci.currency_id
       where r.due_date < current_date
         and not exists (select 1 from export_interest x where x.commercial_invoice_id = r.id and x.kind = 'OVERDUE' and x.deleted_at is null)
       group by r.id, ci.company_id, comp.name, ci.document_number, cust.name, ci.buyer_id_text, cu.code
       order by min(r.due_date)`);

    // Sale side for "margin after interest" — same definitions as the board.
    const [sale] = await rows(sql`
      select coalesce(sum(ci.invoice_total * ${fx('ci', ccy)}), 0)::text as invoiced
        from commercial_invoices ci where ci.deleted_at is null and ci.status <> 'CANCELLED'`);
    // Interest heads booked as expenses are left out here — they are counted as interest entries above.
    const [cost] = await rows(sql`
      select coalesce(sum(c.amount * ${fxFromInr(sql`c.cost_date`, ccy)}), 0)::text as costs
        from ${liveChargesSql} c
       where not ${isInterestChargeSql('c')}`);

    // ---- each entry in the reporting currency (exact decimals)
    type Entry = Row & { status: unknown; kind: unknown; direction: 'income' | 'cost'; value: string; value_rpt: string };
    const entries = entryRows.map((e): Entry => {
      const value = e.status === 'SETTLED' && e.actual_amount != null ? s(e.actual_amount) : s(e.computed_amount);
      const inrValue = mul(value, s(e.inr_rate) || '0', 2);
      const usd = s(e.usd_inr);
      const rpt = ccy === 'INR' ? inrValue : usd && cmp(usd, 0) > 0 ? div(inrValue, usd, 2) : '0.00';
      return { ...e, status: e.status, kind: e.kind, direction: interestDirection(s(e.kind)), value, value_rpt: rpt };
    });
    const live = entries.filter((e) => e.status !== 'WAIVED');
    const sum = (list: typeof entries) => add(list.map((e) => e.value_rpt), 2);
    const income = live.filter((e) => e.direction === 'income');
    const costs = live.filter((e) => e.direction === 'cost');
    const totals = {
      income_expected: sum(income.filter((e) => e.status === 'EXPECTED')),
      income_settled: sum(income.filter((e) => e.status === 'SETTLED')),
      cost_expected: sum(costs.filter((e) => e.status === 'EXPECTED')),
      cost_settled: sum(costs.filter((e) => e.status === 'SETTLED')),
      net_settled: sub(sum(income.filter((e) => e.status === 'SETTLED')), sum(costs.filter((e) => e.status === 'SETTLED')), 2),
      net_total: sub(sum(income), sum(costs), 2),
      waived: entries.filter((e) => e.status === 'WAIVED').length,
      open: entries.filter((e) => e.status === 'EXPECTED').length,
    };
    const byKind = INTEREST_KIND_KEYS.map((k) => ({ kind: k, direction: interestDirection(k), count: live.filter((e) => e.kind === k).length, value_rpt: sum(live.filter((e) => e.kind === k)) })).filter((k) => k.count > 0);
    const margin = sub(s(sale?.invoiced) || '0', s(cost?.costs) || '0', 2);
    return {
      currency: ccy,
      totals,
      byKind,
      entries,
      suggestions: {
        usance: usance.map((u) => ({ ...u, ready: !!u.bl_date })),
        overdue,
      },
      margin: { invoiced_rpt: s(sale?.invoiced) || '0', costs_rpt: s(cost?.costs) || '0', margin_rpt: margin, after_interest_rpt: add([margin, totals.net_total], 2) },
    };
  });
}

// ------------------------------------------------------------------ validation

const dec = z.string().trim().refine((v) => isDecimal(v), 'Enter a number');
const posDec = dec.refine((v) => cmp(v, 0) > 0, 'Must be more than 0');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const optUuid = z.uuid().nullable().optional();
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const blank = (v: string | null | undefined) => (v == null || v.trim() === '' ? null : v.trim());

const fields = {
  kind: z.enum(INTEREST_KIND_KEYS),
  commercialInvoiceId: optUuid,
  proformaInvoiceId: optUuid,
  counterparty: optText(128),
  reference: optText(64),
  currencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter code, e.g. USD').default('USD'),
  principal: posDec,
  ratePct: dec.refine((v) => cmp(v, 0) >= 0 && cmp(v, 100) <= 0, 'Between 0 and 100'),
  fromDate: day,
  toDate: day,
  dayBasis: z.union([z.literal(360), z.literal(365)]).default(360),
  status: z.enum(INTEREST_STATUSES).default('EXPECTED'),
  actualAmount: dec.nullable().optional(),
  settledDate: day.nullable().optional(),
  note: optText(1000),
};
type Input = z.infer<z.ZodObject<typeof fields>>;
const check = (b: Input, ctx: z.RefinementCtx) => {
  if (b.toDate < b.fromDate) ctx.addIssue({ code: 'custom', path: ['toDate'], message: 'Must be on or after the start date' });
  if (b.status === 'SETTLED' && !b.settledDate) ctx.addIssue({ code: 'custom', path: ['settledDate'], message: 'When was it received / paid?' });
};
const createSchema = z.object({ ...fields, companyId: optUuid }).superRefine(check);
const updateSchema = z.object({ ...fields, version: z.number().int().min(1) }).superRefine(check);
const settleSchema = z.object({ status: z.enum(INTEREST_STATUSES), date: day.nullable().optional(), actualAmount: dec.nullable().optional() });
const reasonSchema = z.object({ reason: z.string().trim().max(500).optional() });
const idParam = z.object({ id: z.uuid() });

const values = (b: Input) => {
  const days = daysBetween(b.fromDate, b.toDate);
  const settled = b.status === 'SETTLED';
  return {
    kind: b.kind,
    commercialInvoiceId: b.commercialInvoiceId ?? null,
    proformaInvoiceId: b.proformaInvoiceId ?? null,
    counterparty: blank(b.counterparty),
    reference: blank(b.reference),
    currencyCode: b.currencyCode,
    principal: round(b.principal, 2),
    ratePct: round(b.ratePct, 4),
    fromDate: b.fromDate,
    toDate: b.toDate,
    dayBasis: b.dayBasis,
    computedAmount: interestAmount(b.principal, b.ratePct, days, b.dayBasis),
    actualAmount: settled && blank(b.actualAmount) ? round(b.actualAmount as string, 2) : null,
    status: b.status,
    settledDate: settled ? (b.settledDate ?? null) : null,
    note: blank(b.note),
  };
};

async function lockEntry(tx: Parameters<Parameters<ReturnType<typeof adminDb>['transaction']>[0]>[0], id: string) {
  const [e] = await tx.select().from(exportInterest).where(and(eq(exportInterest.id, id), isNull(exportInterest.deletedAt))).for('update');
  if (!e) throw notFound('Interest entry not found', 'It may have been deleted. Reload the page.');
  return e;
}

// ------------------------------------------------------------------ routes

export async function interestRoutes(app: FastifyInstance) {
  app.get('/directors/interest', async (req) => {
    requireDirector(requireCtx(req));
    return interestOverview(ccyOf(req.query as Record<string, unknown>));
  });

  app.post('/directors/interest', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const b = createSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const companyId = await resolveCompany(tx, b);
      const [row] = await tx.insert(exportInterest).values({ ...values(b), companyId, createdBy: ctx.userId, updatedBy: ctx.userId }).returning();
      await audit(tx, auditCtx(ctx, companyId), { entity: 'exportInterest', recordId: row.id, action: 'create', after: row as Row });
      return row;
    });
  });

  app.put('/directors/interest/:id', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = updateSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const e = await lockEntry(tx, id);
      if (e.version !== b.version) throw conflict();
      await resolveCompany(tx, { companyId: e.companyId, commercialInvoiceId: b.commercialInvoiceId, proformaInvoiceId: b.proformaInvoiceId });
      const [row] = await tx.update(exportInterest).set({ ...values(b), version: e.version + 1, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(exportInterest.id, id)).returning();
      await audit(tx, auditCtx(ctx, e.companyId), { entity: 'exportInterest', recordId: id, action: 'update', before: e as Row, after: row as Row });
      return row;
    });
  });

  app.post('/directors/interest/:id/settle', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = settleSchema.parse(req.body);
    if (b.status === 'SETTLED' && !b.date) throw badRequest('When was it received / paid?', { fields: { date: 'Pick a date' } });
    return adminDb().transaction(async (tx) => {
      const e = await lockEntry(tx, id);
      const patch =
        b.status === 'SETTLED'
          ? { status: 'SETTLED', settledDate: b.date ?? null, actualAmount: blank(b.actualAmount) ? round(b.actualAmount as string, 2) : e.computedAmount }
          : b.status === 'WAIVED'
            ? { status: 'WAIVED', settledDate: b.date ?? null, actualAmount: null }
            : { status: 'EXPECTED', settledDate: null, actualAmount: null };
      const [row] = await tx.update(exportInterest).set({ ...patch, version: e.version + 1, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(exportInterest.id, id)).returning();
      await audit(tx, auditCtx(ctx, e.companyId), { entity: 'exportInterest', recordId: id, action: `status-${b.status.toLowerCase()}`, before: e as Row, after: row as Row });
      return row;
    });
  });

  app.delete('/directors/interest/:id', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const { reason } = reasonSchema.parse(req.body ?? {});
    return adminDb().transaction(async (tx) => {
      const e = await lockEntry(tx, id);
      await tx.update(exportInterest).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: blank(reason) ?? 'Deleted on the Directors interest page', version: e.version + 1 }).where(eq(exportInterest.id, id));
      await audit(tx, auditCtx(ctx, e.companyId), { entity: 'exportInterest', recordId: id, action: 'delete', before: e as Row, meta: { reason: blank(reason) } });
      return { ok: true };
    });
  });
}
