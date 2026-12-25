/**
 * Directors → Dollar hedging. How much foreign currency the business is waiting to receive (open orders +
 * unpaid invoices, with MT), how much of it is covered (forwards, options, futures, PCFC, natural hedges),
 * what the cover is worth against today's market rate, and what matures when.
 *
 * Directors only (requireDirector on every route); reads span all companies on the admin connection;
 * writes run in one transaction with an audit row. A hedge's open amount is never stored — it is always
 * amount − utilised − cancelled, from its events.
 */
import {
  HEDGE_INSTRUMENT_KEYS,
  OPTION_TYPES,
  add,
  cancellationPnl,
  cmp,
  div,
  hedgeMtm,
  hedgeOpen,
  hedgeStatus,
  isDecimal,
  mul,
  round,
  sub,
} from '@rmm/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { requireCtx, requireDirector, type RequestContext } from '../../core/context.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import { adminDb, type DB } from '../../db/client.js';
import { commercialInvoices, companies, fxHedgeEvents, fxHedges, proformaInvoices } from '../../db/schema/index.js';
import { ensureUsdHistory } from '../exchange-rates.js';
import { crossCompany, orderOfInvoiceSql, receivablesCte } from './sql.js';

type Row = Record<string, unknown>;
type Tx = Parameters<Parameters<DB['transaction']>[0]>[0];
type HedgeView = Row & { open: string; mtm_inr: string; spot: string | null; days_to_maturity: number; matured_open: boolean; maturing_soon: boolean; events: Row[] };
type ExposureLine = Row & { kind: 'order' | 'invoice'; exposure: string; pending_mt: string; hedged: string; hedge_pct: number | null };

const s = (v: unknown) => (v == null ? '' : String(v));
const d0 = (v: unknown) => (v == null || String(v).trim() === '' ? '0' : String(v));
const today = () => new Date().toISOString().slice(0, 10);
const monthKey = (iso: string) => iso.slice(0, 7);
const addMonths = (ym: string, n: number) => {
  const [y, m] = ym.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return t.toISOString().slice(0, 7);
};

// ------------------------------------------------------------------ shared lookups

/** Latest market rate (₹ per unit) per currency: newest day first, open-market source preferred on a tie. */
export async function spotRates(tx: DB | Tx): Promise<Map<string, { rate: string; date: string; source: string }>> {
  const rows = (await tx.execute(sql`
    select distinct on (currency_code) currency_code, rate_to_inr::text as rate, to_char(rate_date, 'YYYY-MM-DD') as date, source
      from exchange_rates
     order by currency_code, rate_date desc, (source = 'fawazahmed0') desc, fetched_at desc`)) as unknown as Row[];
  const map = new Map(rows.map((r) => [s(r.currency_code), { rate: s(r.rate), date: s(r.date), source: s(r.source) }]));
  map.set('INR', { rate: '1', date: today(), source: 'INR' });
  return map;
}

/** Orders, invoices and companies for the pickers on the hedging / interest forms. */
export async function lookups() {
  return crossCompany(async (tx) => {
    const orders = (await tx.execute(sql`
      select pi.id, pi.document_number as number, pi.company_id, comp.name as company,
             coalesce(cust.name, nullif(pi.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             pi.total_quantity_mt::text as mt, pi.grand_total::text as value, pi.status
        from proforma_invoices pi
        left join companies comp on comp.id = pi.company_id
        left join customers cust on cust.id = pi.buyer_id
        left join currencies cu on cu.id = pi.currency_id
       where pi.deleted_at is null and pi.status <> 'CANCELLED'
       order by pi.document_date desc, pi.document_number desc
       limit 500`)) as unknown as Row[];
    const invoices = (await tx.execute(sql`
      select ci.id, ci.document_number as number, ci.company_id, comp.name as company,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             ci.invoice_total::text as amount, ci.total_quantity_mt::text as mt, pi.id as order_id, pi.document_number as order_number,
             to_char(ci.bl_date, 'YYYY-MM-DD') as bl_date
        from commercial_invoices ci
        left join companies comp on comp.id = ci.company_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cu on cu.id = ci.currency_id
        left join lateral ${orderOfInvoiceSql('ci')} pi on true
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
       order by ci.document_date desc, ci.document_number desc
       limit 1000`)) as unknown as Row[];
    const comps = (await tx.execute(sql`select id, name from companies where deleted_at is null order by name`)) as unknown as Row[];
    return { orders, invoices, companies: comps };
  });
}

/**
 * The company a treasury record belongs to: the one named, else the linked invoice's, else the linked
 * order's. Also checks that every linked record exists.
 */
export async function resolveCompany(tx: Tx, b: { companyId?: string | null; commercialInvoiceId?: string | null; proformaInvoiceId?: string | null }) {
  let fromInvoice: string | null = null;
  let fromOrder: string | null = null;
  if (b.commercialInvoiceId) {
    const [ci] = await tx.select({ companyId: commercialInvoices.companyId }).from(commercialInvoices).where(and(eq(commercialInvoices.id, b.commercialInvoiceId), isNull(commercialInvoices.deletedAt)));
    if (!ci) throw notFound('Export invoice not found', 'It may have been deleted. Pick another invoice.');
    fromInvoice = ci.companyId as string;
  }
  if (b.proformaInvoiceId) {
    const [pi] = await tx.select({ companyId: proformaInvoices.companyId }).from(proformaInvoices).where(and(eq(proformaInvoices.id, b.proformaInvoiceId), isNull(proformaInvoices.deletedAt)));
    if (!pi) throw notFound('Order not found', 'It may have been deleted. Pick another order.');
    fromOrder = pi.companyId as string;
  }
  if (b.companyId) {
    const [c] = await tx.select({ id: companies.id }).from(companies).where(and(eq(companies.id, b.companyId), isNull(companies.deletedAt)));
    if (!c) throw badRequest('Company not found', { fields: { companyId: 'Pick a company' } });
    return b.companyId;
  }
  const id = fromInvoice ?? fromOrder;
  if (!id) throw badRequest('Choose the company', { hint: 'Link an order or invoice, or pick the company that booked it.', fields: { companyId: 'Required' } });
  return id;
}

export const auditCtx = (ctx: RequestContext, companyId: string) => ({ userId: ctx.userId, companyId, ip: ctx.ip });

// ------------------------------------------------------------------ overview

export async function hedgingOverview() {
  // keep the ECB fallback rate current (no-op when today's rate is already stored)
  await ensureUsdHistory(new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)).catch(() => null);
  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Row[];
    const spots = await spotRates(tx);
    const now = today();

    // Orders in a foreign currency, with what has been invoiced / received against them (invoices find their
    // order by link or by buyer PO ref — orderOfInvoiceSql).
    const orderRows = await rows(sql`
      with inv as (
        select ci.id, ci.invoice_total::numeric as total, coalesce(ci.total_quantity_mt, 0)::numeric as mt, pi.id as order_id,
               coalesce((select sum(p.amount) from payments p where p.commercial_invoice_id = ci.id and p.deleted_at is null), 0)::numeric as paid
          from commercial_invoices ci
          left join lateral ${orderOfInvoiceSql('ci')} pi on true
         where ci.deleted_at is null and ci.status <> 'CANCELLED'
      )
      select pi.id, pi.company_id, comp.name as company, pi.document_number as number, to_char(pi.document_date, 'YYYY-MM-DD') as date,
             coalesce(cust.name, nullif(pi.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             coalesce(pi.grand_total, 0)::text as value, coalesce(pi.total_quantity_mt, 0)::text as order_mt,
             coalesce(sum(inv.total), 0)::text as invoiced, coalesce(sum(inv.mt), 0)::text as invoiced_mt,
             coalesce(sum(inv.paid), 0)::text as received, count(inv.id)::int as invoices
        from proforma_invoices pi
        left join companies comp on comp.id = pi.company_id
        left join customers cust on cust.id = pi.buyer_id
        left join currencies cu on cu.id = pi.currency_id
        left join inv on inv.order_id = pi.id
       where pi.deleted_at is null and pi.status in ('CONFIRMED', 'FULFILLED') and coalesce(cu.code, '') not in ('', 'INR')
       group by pi.id, comp.name, cust.name, cu.code
       order by pi.document_date desc, pi.document_number desc`);

    // Invoices with no order to roll up under: each is its own exposure line.
    const looseRows = await rows(sql`
      select ci.id, ci.company_id, comp.name as company, ci.document_number as number, to_char(ci.document_date, 'YYYY-MM-DD') as date,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer, coalesce(cu.code, '') as currency,
             ci.invoice_total::text as value, coalesce(ci.total_quantity_mt, 0)::text as mt,
             coalesce((select sum(p.amount) from payments p where p.commercial_invoice_id = ci.id and p.deleted_at is null), 0)::text as received
        from commercial_invoices ci
        left join lateral ${orderOfInvoiceSql('ci')} pi on true
        left join companies comp on comp.id = ci.company_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cu on cu.id = ci.currency_id
       where ci.deleted_at is null and ci.status <> 'CANCELLED' and pi.id is null and coalesce(cu.code, '') not in ('', 'INR')
       order by ci.document_date desc`);

    const hedgeRows = await rows(sql`
      select h.id, h.company_id, comp.name as company, h.instrument, h.option_type, h.counterparty, h.reference, h.currency_code,
             to_char(h.booking_date, 'YYYY-MM-DD') as booking_date, to_char(h.maturity_from, 'YYYY-MM-DD') as maturity_from,
             to_char(h.maturity_date, 'YYYY-MM-DD') as maturity_date,
             h.amount::text as amount, h.rate::text as rate, h.strike_high::text as strike_high, h.premium_inr::text as premium_inr,
             h.proforma_invoice_id, pi.document_number as order_number, h.commercial_invoice_id, ci.document_number as invoice_number,
             coalesce(h.proforma_invoice_id, cio.id) as order_id,
             h.status, h.rolled_from_id, h.note, h.version,
             coalesce(ev.utilised, 0)::text as utilised, coalesce(ev.cancelled, 0)::text as cancelled, coalesce(ev.pnl, 0)::text as cancel_pnl_inr
        from fx_hedges h
        left join companies comp on comp.id = h.company_id
        left join proforma_invoices pi on pi.id = h.proforma_invoice_id
        left join commercial_invoices ci on ci.id = h.commercial_invoice_id
        left join lateral ${orderOfInvoiceSql('ci')} cio on true
        left join (select hedge_id,
                          sum(amount) filter (where kind = 'UTILISE') as utilised,
                          sum(amount) filter (where kind = 'CANCEL') as cancelled,
                          sum(pnl_inr) filter (where kind = 'CANCEL') as pnl
                     from fx_hedge_events where deleted_at is null group by 1) ev on ev.hedge_id = h.id
       where h.deleted_at is null
       order by h.maturity_date asc, h.booking_date asc`);

    const eventRows = await rows(sql`
      select e.id, e.hedge_id, e.kind, to_char(e.event_date, 'YYYY-MM-DD') as date, e.amount::text as amount, e.rate::text as rate,
             e.pnl_inr::text as pnl_inr, e.commercial_invoice_id, ci.document_number as invoice_number, e.note
        from fx_hedge_events e
        left join commercial_invoices ci on ci.id = e.commercial_invoice_id
       where e.deleted_at is null
       order by e.event_date, e.created_at`);

    // Foreign-currency receivables (dispatched invoices) by the month they fall due — for the ladder.
    const recvRows = await rows(sql`${receivablesCte(sql`1`)}
      select coalesce(cu.code, '') as currency,
             to_char(greatest(r.due_date, date_trunc('month', current_date)::date), 'YYYY-MM') as ym,
             sum(r.pending_native)::text as amount
        from recv r
        join commercial_invoices ci on ci.id = r.id
        left join currencies cu on cu.id = ci.currency_id
       where r.due_date is not null
       group by 1, 2`);

    // ---- hedges: open amount, mark-to-market, flags
    const eventsBy = new Map<string, Row[]>();
    for (const e of eventRows) eventsBy.set(s(e.hedge_id), [...(eventsBy.get(s(e.hedge_id)) ?? []), e]);
    const hedges = hedgeRows.map((h): HedgeView => {
      const open = hedgeOpen(h.amount as string, d0(h.utilised), d0(h.cancelled));
      const spot = spots.get(s(h.currency_code));
      const isOpen = s(h.status) === 'OPEN' && cmp(open, 0) > 0;
      const mtm = isOpen && spot ? hedgeMtm({ instrument: s(h.instrument), optionType: s(h.option_type) || null, rate: s(h.rate), strikeHigh: s(h.strike_high) || null, premiumInr: s(h.premium_inr) || null }, open, spot.rate) : '0.00';
      const daysToMaturity = Math.round((Date.parse(`${s(h.maturity_date)}T00:00:00Z`) - Date.parse(`${now}T00:00:00Z`)) / 86_400_000);
      return {
        ...h,
        open,
        mtm_inr: mtm,
        spot: spot?.rate ?? null,
        days_to_maturity: daysToMaturity,
        matured_open: isOpen && daysToMaturity < 0,
        maturing_soon: isOpen && daysToMaturity >= 0 && daysToMaturity <= 7,
        events: eventsBy.get(s(h.id)) ?? [],
      };
    });
    const openHedges = hedges.filter((h) => s(h.status) === 'OPEN' && cmp(h.open, 0) > 0);
    const hedgedByOrder = new Map<string, string>();
    const hedgedByInvoice = new Map<string, string>();
    for (const h of openHedges) {
      if (h.order_id) hedgedByOrder.set(s(h.order_id), add([hedgedByOrder.get(s(h.order_id)) ?? '0', h.open], 2));
      else if (h.commercial_invoice_id) hedgedByInvoice.set(s(h.commercial_invoice_id), add([hedgedByInvoice.get(s(h.commercial_invoice_id)) ?? '0', h.open], 2));
    }

    // ---- exposure lines: open exposure = max(order value, invoiced) − received (never below 0)
    const ratio = (hedged: string, exposure: string) => (cmp(exposure, 0) > 0 ? Number(div(mul(hedged, '100', 4), exposure, 1)) : null);
    const exposure: ExposureLine[] = [
      ...orderRows.map((o): ExposureLine => {
        const base = cmp(o.value as string, o.invoiced as string) >= 0 ? (o.value as string) : (o.invoiced as string);
        const exp = sub(base, d0(o.received), 2);
        const expo = cmp(exp, 0) > 0 ? exp : '0.00';
        const pend = sub(d0(o.order_mt), d0(o.invoiced_mt), 3);
        const hedged = hedgedByOrder.get(s(o.id)) ?? '0.00';
        return { kind: 'order' as const, ...o, exposure: expo, pending_mt: cmp(pend, 0) > 0 ? pend : '0.000', hedged, hedge_pct: ratio(hedged, expo) };
      }),
      ...looseRows.map((i): ExposureLine => {
        const exp = sub(i.value as string, d0(i.received), 2);
        const expo = cmp(exp, 0) > 0 ? exp : '0.00';
        const hedged = hedgedByInvoice.get(s(i.id)) ?? '0.00';
        return { kind: 'invoice' as const, ...i, order_mt: i.mt, invoiced: i.value, invoiced_mt: i.mt, invoices: 1, exposure: expo, pending_mt: '0.000', hedged, hedge_pct: ratio(hedged, expo) };
      }),
    ].filter((l) => cmp(l.exposure, 0) > 0 || cmp(l.hedged, 0) > 0);

    // ---- totals per currency
    const currencies = [...new Set([...exposure.map((l) => s(l.currency)), ...openHedges.map((h) => s(h.currency_code))])].filter(Boolean).sort((a, b) => (a === 'USD' ? -1 : b === 'USD' ? 1 : a.localeCompare(b)));
    const totals = currencies.map((code) => {
      const exp = add(exposure.filter((l) => s(l.currency) === code).map((l) => l.exposure), 2);
      const hs = openHedges.filter((h) => s(h.currency_code) === code);
      const hedged = add(hs.map((h) => h.open), 2);
      const unhedged = cmp(exp, hedged) > 0 ? sub(exp, hedged, 2) : '0.00';
      const rated = hs.filter((h) => s(h.instrument) !== 'NATURAL');
      const ratedOpen = add(rated.map((h) => h.open), 2);
      const avgRate = cmp(ratedOpen, 0) > 0 ? div(add(rated.map((h) => mul(h.open, h.rate as string, 6)), 6), ratedOpen, 4) : null;
      const mt = add(exposure.filter((l) => s(l.currency) === code).map((l) => l.pending_mt), 3);
      return {
        currency: code,
        exposure: exp,
        hedged,
        unhedged,
        hedge_pct: ratio(hedged, exp),
        avg_rate: avgRate,
        pending_mt: mt,
        mtm_inr: add(hs.map((h) => h.mtm_inr), 2),
        realised_inr: add(hedges.filter((h) => s(h.currency_code) === code).map((h) => d0(h.cancel_pnl_inr)), 2),
        spot: spots.get(code) ?? null,
        open_contracts: hs.length,
      };
    });

    // ---- maturity ladder: next 12 months, cover maturing vs receivables falling due (matured-open folded into this month)
    const thisMonth = monthKey(now);
    const months = Array.from({ length: 12 }, (_, i) => addMonths(thisMonth, i));
    const ladder = currencies.map((code) => ({
      currency: code,
      months: months.map((ym) => {
        const hedgesDue = add(openHedges.filter((h) => s(h.currency_code) === code && (monthKey(s(h.maturity_date)) === ym || (ym === thisMonth && monthKey(s(h.maturity_date)) < thisMonth))).map((h) => h.open), 2);
        const recvDue = add(recvRows.filter((r) => s(r.currency) === code && s(r.ym) === ym).map((r) => s(r.amount)), 2);
        return { ym, hedges: hedgesDue, receivables: recvDue, gap: sub(recvDue, hedgesDue, 2) };
      }),
    }));

    // ---- alerts
    const alerts = [
      ...hedges.filter((h) => h.matured_open).map((h) => ({ level: 'high', kind: 'matured', hedge_id: h.id, text: `${s(h.reference) || s(h.instrument)} · ${s(h.currency_code)} ${round(h.open, 2)} matured ${Math.abs(h.days_to_maturity)} day(s) ago and is still open — utilise, cancel or roll it over.` })),
      ...hedges.filter((h) => h.maturing_soon).map((h) => ({ level: 'medium', kind: 'maturing', hedge_id: h.id, text: `${s(h.reference) || s(h.instrument)} · ${s(h.currency_code)} ${round(h.open, 2)} matures in ${h.days_to_maturity} day(s) (${s(h.maturity_date)}).` })),
      ...exposure
        .filter((l) => l.kind === 'order' && l.hedge_pct != null && l.hedge_pct < 50)
        .map((l) => ({ level: 'low', kind: 'underhedged', order_id: l.id, text: `${s(l.number)} (${s(l.buyer)}): ${s(l.currency)} ${round(l.exposure, 2)} exposed, only ${l.hedge_pct}% covered.` })),
    ];

    return { asOf: now, spots: Object.fromEntries(spots), totals, exposure, hedges, ladder, alerts };
  });
}

// ------------------------------------------------------------------ validation

const dec = z.string().trim().refine((v) => isDecimal(v), 'Enter a number');
const posDec = dec.refine((v) => cmp(v, 0) > 0, 'Must be more than 0');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');
const optUuid = z.uuid().nullable().optional();
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const blank = (v: string | null | undefined) => (v == null || v.trim() === '' ? null : v.trim());

const hedgeFields = {
  instrument: z.enum(HEDGE_INSTRUMENT_KEYS),
  optionType: z.enum(OPTION_TYPES).nullable().optional(),
  counterparty: optText(128),
  reference: optText(64),
  currencyCode: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter code, e.g. USD').default('USD'),
  bookingDate: day,
  maturityFrom: day.nullable().optional(),
  maturityDate: day,
  amount: posDec,
  rate: posDec,
  strikeHigh: dec.nullable().optional(),
  premiumInr: dec.nullable().optional(),
  proformaInvoiceId: optUuid,
  commercialInvoiceId: optUuid,
  note: optText(1000),
};
type HedgeInput = z.infer<z.ZodObject<typeof hedgeFields>>;
const checkHedge = (b: HedgeInput, ctx: z.RefinementCtx) => {
  if (b.maturityDate < b.bookingDate) ctx.addIssue({ code: 'custom', path: ['maturityDate'], message: 'Maturity must be on or after the booking date' });
  if (b.maturityFrom && b.maturityFrom > b.maturityDate) ctx.addIssue({ code: 'custom', path: ['maturityFrom'], message: 'Window start must be on or before maturity' });
  if (b.instrument === 'OPTION' && !b.optionType) ctx.addIssue({ code: 'custom', path: ['optionType'], message: 'Choose put, call or collar' });
  if (b.instrument === 'OPTION' && b.optionType === 'COLLAR' && (!b.strikeHigh || cmp(b.strikeHigh, b.rate) <= 0)) ctx.addIssue({ code: 'custom', path: ['strikeHigh'], message: 'Upper strike must be above the put strike' });
};
const createSchema = z.object({ ...hedgeFields, companyId: optUuid }).superRefine(checkHedge);
const updateSchema = z.object({ ...hedgeFields, version: z.number().int().min(1) }).superRefine(checkHedge);
const reasonSchema = z.object({ reason: z.string().trim().max(500).optional() });
const utiliseSchema = z.object({ date: day, amount: posDec, rate: dec.nullable().optional(), commercialInvoiceId: optUuid, note: optText(500) });
const cancelSchema = z.object({ date: day, amount: posDec, rate: posDec, note: optText(500) });
const rolloverSchema = z.object({ date: day, cancelRate: posDec, newRate: posDec, newMaturityDate: day, newMaturityFrom: day.nullable().optional(), newReference: optText(64), note: optText(500) });
const idParam = z.object({ id: z.uuid() });

const hedgeValues = (b: HedgeInput) => ({
  instrument: b.instrument,
  optionType: b.instrument === 'OPTION' ? (b.optionType ?? null) : null,
  counterparty: blank(b.counterparty),
  reference: blank(b.reference),
  currencyCode: b.currencyCode,
  bookingDate: b.bookingDate,
  maturityFrom: b.maturityFrom || null,
  maturityDate: b.maturityDate,
  amount: round(b.amount, 2),
  rate: round(b.rate, 4),
  strikeHigh: b.instrument === 'OPTION' && b.optionType === 'COLLAR' && b.strikeHigh ? round(b.strikeHigh, 4) : null,
  premiumInr: b.instrument === 'OPTION' && blank(b.premiumInr) ? round(b.premiumInr as string, 2) : null,
  proformaInvoiceId: b.proformaInvoiceId ?? null,
  commercialInvoiceId: b.commercialInvoiceId ?? null,
  note: blank(b.note),
});

// ------------------------------------------------------------------ write helpers

async function lockHedge(tx: Tx, id: string) {
  const [h] = await tx.select().from(fxHedges).where(and(eq(fxHedges.id, id), isNull(fxHedges.deletedAt))).for('update');
  if (!h) throw notFound('Hedge not found', 'It may have been deleted. Reload the page.');
  return h;
}

async function usage(tx: Tx, hedgeId: string) {
  const [u] = (await tx.execute(sql`
    select coalesce(sum(amount) filter (where kind = 'UTILISE'), 0)::text as utilised,
           coalesce(sum(amount) filter (where kind = 'CANCEL'), 0)::text as cancelled
      from fx_hedge_events where hedge_id = ${hedgeId} and deleted_at is null`)) as unknown as { utilised: string; cancelled: string }[];
  return u ?? { utilised: '0', cancelled: '0' };
}

/** Re-derive a hedge's status from its events and bump its version. */
async function restatus(tx: Tx, h: typeof fxHedges.$inferSelect, userId: string) {
  const u = await usage(tx, h.id);
  const status = hedgeStatus(h.amount, u.utilised, u.cancelled);
  await tx.update(fxHedges).set({ status, version: h.version + 1, updatedAt: new Date(), updatedBy: userId }).where(eq(fxHedges.id, h.id));
  return { status, open: hedgeOpen(h.amount, u.utilised, u.cancelled) };
}

// ------------------------------------------------------------------ routes

export async function hedgingRoutes(app: FastifyInstance) {
  app.get('/directors/hedging', async (req) => {
    requireDirector(requireCtx(req));
    return hedgingOverview();
  });

  app.get('/directors/lookups', async (req) => {
    requireDirector(requireCtx(req));
    return lookups();
  });

  app.post('/directors/hedges', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const b = createSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const companyId = await resolveCompany(tx, b);
      const [row] = await tx.insert(fxHedges).values({ ...hedgeValues(b), companyId, status: 'OPEN', createdBy: ctx.userId, updatedBy: ctx.userId }).returning();
      await audit(tx, auditCtx(ctx, companyId), { entity: 'fxHedges', recordId: row.id, action: 'create', after: row as Row });
      return row;
    });
  });

  app.put('/directors/hedges/:id', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = updateSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const h = await lockHedge(tx, id);
      if (h.version !== b.version) throw conflict();
      await resolveCompany(tx, { companyId: h.companyId, commercialInvoiceId: b.commercialInvoiceId, proformaInvoiceId: b.proformaInvoiceId });
      const u = await usage(tx, id);
      const used = add([u.utilised, u.cancelled], 2);
      if (cmp(b.amount, used) < 0) throw badRequest('Amount is below what is already used', { hint: `${round(used, 2)} of this hedge is already utilised or cancelled.`, fields: { amount: `At least ${round(used, 2)}` } });
      const values = hedgeValues(b);
      const status = h.status === 'CANCELLED' && cmp(hedgeOpen(values.amount, u.utilised, u.cancelled), 0) === 0 ? 'CANCELLED' : hedgeStatus(values.amount, u.utilised, u.cancelled);
      const [row] = await tx.update(fxHedges).set({ ...values, status, version: h.version + 1, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(fxHedges.id, id)).returning();
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: id, action: 'update', before: h as Row, after: row as Row });
      return row;
    });
  });

  app.delete('/directors/hedges/:id', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const { reason } = reasonSchema.parse(req.body ?? {});
    return adminDb().transaction(async (tx) => {
      const h = await lockHedge(tx, id);
      const [successor] = await tx.select({ id: fxHedges.id }).from(fxHedges).where(and(eq(fxHedges.rolledFromId, id), isNull(fxHedges.deletedAt)));
      if (successor) throw badRequest('This hedge was rolled over', 'Delete the new contract it was rolled into first.');
      await tx.update(fxHedges).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: blank(reason) ?? 'Deleted on the Directors hedging page', version: h.version + 1 }).where(eq(fxHedges.id, id));
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: id, action: 'delete', before: h as Row, meta: { reason: blank(reason) } });
      return { ok: true };
    });
  });

  app.post('/directors/hedges/:id/utilise', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = utiliseSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const h = await lockHedge(tx, id);
      if (h.status !== 'OPEN') throw badRequest('This hedge is no longer open', 'Only an open hedge can be utilised.');
      const u = await usage(tx, id);
      const open = hedgeOpen(h.amount, u.utilised, u.cancelled);
      if (cmp(b.amount, open) > 0) throw badRequest('More than the open amount', { hint: `Only ${h.currencyCode} ${round(open, 2)} is still open on this hedge.`, fields: { amount: `At most ${round(open, 2)}` } });
      if (b.commercialInvoiceId) await resolveCompany(tx, { companyId: h.companyId, commercialInvoiceId: b.commercialInvoiceId });
      const [ev] = await tx
        .insert(fxHedgeEvents)
        .values({ companyId: h.companyId, hedgeId: id, kind: 'UTILISE', eventDate: b.date, amount: round(b.amount, 2), rate: blank(b.rate) ? round(b.rate as string, 4) : h.rate, commercialInvoiceId: b.commercialInvoiceId ?? null, note: blank(b.note), createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning();
      const st = await restatus(tx, h, ctx.userId);
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: id, action: 'utilise', after: ev as Row, meta: st });
      return { event: ev, ...st };
    });
  });

  app.post('/directors/hedges/:id/cancel', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = cancelSchema.parse(req.body);
    return adminDb().transaction(async (tx) => {
      const h = await lockHedge(tx, id);
      if (h.status !== 'OPEN') throw badRequest('This hedge is no longer open', 'Only an open hedge can be cancelled.');
      const u = await usage(tx, id);
      const open = hedgeOpen(h.amount, u.utilised, u.cancelled);
      if (cmp(b.amount, open) > 0) throw badRequest('More than the open amount', { hint: `Only ${h.currencyCode} ${round(open, 2)} is still open on this hedge.`, fields: { amount: `At most ${round(open, 2)}` } });
      const pnl = cancellationPnl(h.rate, b.rate, b.amount);
      const [ev] = await tx
        .insert(fxHedgeEvents)
        .values({ companyId: h.companyId, hedgeId: id, kind: 'CANCEL', eventDate: b.date, amount: round(b.amount, 2), rate: round(b.rate, 4), pnlInr: pnl, note: blank(b.note), createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning();
      const st = await restatus(tx, h, ctx.userId);
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: id, action: 'cancel', after: ev as Row, meta: { ...st, pnlInr: pnl } });
      return { event: ev, pnlInr: pnl, ...st };
    });
  });

  app.post('/directors/hedges/:id/rollover', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const b = rolloverSchema.parse(req.body);
    if (b.newMaturityDate < b.date) throw badRequest('New maturity is before the roll-over date', { fields: { newMaturityDate: 'Must be on or after the roll-over date' } });
    return adminDb().transaction(async (tx) => {
      const h = await lockHedge(tx, id);
      if (h.status !== 'OPEN') throw badRequest('This hedge is no longer open', 'Only an open hedge can be rolled over.');
      const u = await usage(tx, id);
      const open = hedgeOpen(h.amount, u.utilised, u.cancelled);
      if (cmp(open, 0) <= 0) throw badRequest('Nothing left to roll over', 'This hedge has no open amount.');
      const pnl = cancellationPnl(h.rate, b.cancelRate, open);
      const [ev] = await tx
        .insert(fxHedgeEvents)
        .values({ companyId: h.companyId, hedgeId: id, kind: 'CANCEL', eventDate: b.date, amount: open, rate: round(b.cancelRate, 4), pnlInr: pnl, note: ['Rolled over', blank(b.note)].filter(Boolean).join(' — '), createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning();
      const st = await restatus(tx, h, ctx.userId);
      const [next] = await tx
        .insert(fxHedges)
        .values({
          companyId: h.companyId,
          instrument: h.instrument,
          optionType: h.optionType,
          counterparty: h.counterparty,
          reference: blank(b.newReference) ?? h.reference,
          currencyCode: h.currencyCode,
          bookingDate: b.date,
          maturityFrom: b.newMaturityFrom || null,
          maturityDate: b.newMaturityDate,
          amount: open,
          rate: round(b.newRate, 4),
          strikeHigh: h.strikeHigh,
          premiumInr: null,
          proformaInvoiceId: h.proformaInvoiceId,
          commercialInvoiceId: h.commercialInvoiceId,
          status: 'OPEN',
          rolledFromId: h.id,
          note: blank(b.note),
          createdBy: ctx.userId,
          updatedBy: ctx.userId,
        })
        .returning();
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: id, action: 'rollover', after: ev as Row, meta: { ...st, pnlInr: pnl, newHedgeId: next.id } });
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: next.id, action: 'create', after: next as Row, meta: { rolledFrom: id } });
      return { cancelled: ev, pnlInr: pnl, hedge: next };
    });
  });

  app.delete('/directors/hedge-events/:id', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { id } = idParam.parse(req.params);
    const { reason } = reasonSchema.parse(req.body ?? {});
    return adminDb().transaction(async (tx) => {
      const [ev] = await tx.select().from(fxHedgeEvents).where(and(eq(fxHedgeEvents.id, id), isNull(fxHedgeEvents.deletedAt)));
      if (!ev) throw notFound('Entry not found', 'It may have been removed already. Reload the page.');
      const h = await lockHedge(tx, ev.hedgeId);
      if (ev.kind === 'CANCEL') {
        const [successor] = await tx.select({ id: fxHedges.id }).from(fxHedges).where(and(eq(fxHedges.rolledFromId, h.id), isNull(fxHedges.deletedAt)));
        if (successor) throw badRequest('This cancellation was a roll-over', 'Delete the new contract it was rolled into first.');
      }
      await tx.update(fxHedgeEvents).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: blank(reason) ?? 'Removed on the Directors hedging page', version: ev.version + 1 }).where(eq(fxHedgeEvents.id, id));
      const st = await restatus(tx, h, ctx.userId);
      await audit(tx, auditCtx(ctx, h.companyId), { entity: 'fxHedges', recordId: h.id, action: `remove-${ev.kind.toLowerCase()}`, before: ev as Row, meta: { ...st, reason: blank(reason) } });
      return { ok: true, ...st };
    });
  });
}
