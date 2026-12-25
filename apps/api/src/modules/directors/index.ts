/**
 * Hidden "Directors" board — payments & order-pipeline MIS, visible ONLY to people on the
 * directors allowlist (schema/directors.ts). Every route is gated by `requireDirector`, which
 * ignores super-admin / admin status and returns a plain 404 to everyone else, so the board's
 * existence stays hidden.
 *
 * Dashboard figures span ALL companies at once (directors don't switch companies) and are
 * reported in USD or INR.
 * Managing the allowlist is done here too (a director can add/remove directors) — there is no
 * screen for it anywhere else, so no admin can see or change who is a director.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { adminDb, db, type DB } from '../../db/client.js';
import { directors, users } from '../../db/schema/index.js';
import { requireCtx, requireDirector } from '../../core/context.js';
import { badRequest } from '../../core/errors.js';
import { ensureUsdHistory } from '../exchange-rates.js';
import { fx, fxFromInr, type MisCurrency } from '../mis/filter.js';

const ccyOf = (q: Record<string, unknown>): MisCurrency => (String(q?.ccy ?? '').toUpperCase() === 'INR' ? 'INR' : 'USD');

/**
 * Directors board spans EVERY company at once (directors don't switch companies). Reads run on the
 * admin connection, which bypasses Row Level Security, so one query returns all companies' data.
 */
function crossCompany<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return fn(adminDb());
}

/**
 * An export invoice whose goods have LEFT THE FACTORY: a factory dispatch date on the invoice or on one of
 * its lots — or it is already shipped (BL / LEO date). Only these count in Outstanding; the rest are shown
 * as "invoiced, not yet dispatched". `a` is the commercial_invoices alias (a fixed identifier, never input).
 */
export function dispatchedSql(a: string) {
  const t = sql.raw(a);
  return sql`(${t}.factory_dispatch_date is not null or ${t}.bl_date is not null or ${t}.leo_date is not null
    or exists (select 1 from shipments sd where sd.commercial_invoice_id = ${t}.id and sd.deleted_at is null and sd.factory_dispatch_date is not null))`;
}

/**
 * LATERAL join body giving an invoice's order (proforma invoice): the linked one, else — for a standalone
 * invoice — the order with the same buyer PO ref (spaces ignored, same company first; a PO can be split
 * across companies). Use as: `left join lateral ${orderOfInvoiceSql('ci')} pi on true`.
 */
export function orderOfInvoiceSql(a: string) {
  const t = sql.raw(a);
  return sql`(
    select p.* from proforma_invoices p
     where p.deleted_at is null
       and (p.id = ${t}.proforma_invoice_id
            or (${t}.proforma_invoice_id is null and nullif(replace(${t}.buyer_po_ref, ' ', ''), '') is not null
                and upper(replace(p.buyer_po_ref, ' ', '')) = upper(replace(${t}.buyer_po_ref, ' ', ''))))
     order by (p.id = ${t}.proforma_invoice_id) desc nulls last, (p.company_id = ${t}.company_id) desc, p.document_date desc
     limit 1)`;
}

/** Director-facing payments + pipeline board for the active company. */
async function dashboard(ccy: MisCurrency) {
  if (ccy === 'USD') {
    const [first] = (await crossCompany((tx) =>
      tx.execute(sql`select to_char(min(d), 'YYYY-MM-DD') as d from (
        select min(document_date) as d from commercial_invoices where deleted_at is null
        union all select min(document_date) from proforma_invoices where deleted_at is null) x`),
    )) as unknown as { d: string | null }[];
    if (first?.d) await ensureUsdHistory(first.d);
  }
  const ciFx = fx('ci', ccy);
  const piFx = fx('pi', ccy);

  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    const one = async (q: ReturnType<typeof sql>) => (await rows(q))[0] ?? {};

    // Receivables broken into pieces by WHEN the money is expected. Each invoice's pending is split
    // across its expected-payment schedule (payment_schedule); receipts pay the earliest installments
    // first (FIFO). Any pending not covered by the schedule — and every invoice with no schedule —
    // falls back to one piece at the manual due date, else BL date + the order's payment tenor.
    const recvCte = sql`
      with pay as (
        select commercial_invoice_id, sum(amount) as paid from payments where deleted_at is null group by 1
      ),
      sched as (
        select ps.commercial_invoice_id as id, ps.due_date, ps.amount::numeric as amount,
               sum(ps.amount) over (partition by ps.commercial_invoice_id order by ps.due_date, ps.id
                                    rows between unbounded preceding and current row) as cum
          from payment_schedule ps where ps.deleted_at is null
      ),
      base as (
        select ci.id, ci.invoice_total::numeric as total, coalesce(pp.paid, 0)::numeric as paid,
               coalesce(
                 ci.payment_due_date,
                 case when ci.bl_date is not null
                      then (ci.bl_date + make_interval(days => coalesce(pi.lc_tenor_days, 0)))::date end
               ) as fallback_due
          from commercial_invoices ci
          left join proforma_invoices pi on pi.id = ci.proforma_invoice_id
          left join pay pp on pp.commercial_invoice_id = ci.id
         where ci.deleted_at is null and ci.status <> 'CANCELLED' and ${dispatchedSql('ci')}
      ),
      sched_sum as (select id, sum(amount) as ssum from sched group by 1),
      recv_items as (
        -- one piece per scheduled installment (its still-unpaid portion, FIFO against receipts)
        select s.id, s.due_date,
               greatest(0, least(s.cum, b.total) - greatest(s.cum - s.amount, b.paid)) as pending_native
          from sched s join base b on b.id = s.id
        union all
        -- remainder not covered by the schedule (and all no-schedule invoices) at the fallback due date
        select b.id, b.fallback_due as due_date,
               (b.total - b.paid) - greatest(0, least(coalesce(ss.ssum, 0), b.total) - b.paid) as pending_native
          from base b left join sched_sum ss on ss.id = b.id
      ),
      recv as (
        select ri.id, ri.due_date, ri.pending_native, (ri.pending_native * ${ciFx}) as pending_rpt
          from recv_items ri
          join commercial_invoices ci on ci.id = ri.id
         where ri.pending_native > 0.005
      )`;

    // Receivables split into time buckets by due date.
    const buckets = await rows(sql`${recvCte}
      select case
               when due_date is null then 'undated'
               when due_date < current_date then 'overdue'
               when due_date <= current_date + 7 then 'd7'
               when due_date <= current_date + 14 then 'd14'
               when due_date <= current_date + 30 then 'd30'
               when due_date <= current_date + 90 then 'd90'
               else 'later'
             end as bucket,
             count(*)::int as count,
             coalesce(sum(pending_rpt), 0)::text as pending_rpt
        from recv where pending_native > 0.005
       group by 1`);

    // Overall: everything invoiced; Outstanding = still unpaid on DISPATCHED invoices only; the unpaid part
    // of invoices whose goods have not left the factory is reported separately, so
    // invoiced = received + outstanding + not-yet-dispatched (all in the reporting currency).
    const disp = dispatchedSql('ci');
    const money = await one(sql`
      select coalesce(sum(ci.invoice_total * ${ciFx}), 0)::text as invoiced_rpt,
             coalesce(sum(case when ${disp} then (ci.invoice_total - coalesce(pp.paid, 0)) * ${ciFx} end), 0)::text as outstanding_rpt,
             coalesce(sum(case when not ${disp} then (ci.invoice_total - coalesce(pp.paid, 0)) * ${ciFx} end), 0)::text as not_dispatched_rpt,
             (count(*) filter (where not ${disp}))::int as not_dispatched_count
        from commercial_invoices ci
        left join (select commercial_invoice_id, sum(amount) as paid from payments where deleted_at is null group by 1) pp
               on pp.commercial_invoice_id = ci.id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'`);
    const received = await one(sql`
      select coalesce(sum(p.amount * ${ciFx}), 0)::text as received_rpt
        from payments p join commercial_invoices ci on ci.id = p.commercial_invoice_id
       where p.deleted_at is null and ci.deleted_at is null and ci.status <> 'CANCELLED'`);

    // The actual overdue / soon-due invoices (list), for action.
    const dueList = await rows(sql`${recvCte}
      select ci.id as id,
             ci.document_number as number,
             coalesce(co.name, '-') as company,
             to_char(r.due_date, 'YYYY-MM-DD') as due_date,
             (r.due_date - current_date)::int as days,
             coalesce(cust.name, ci.buyer_id_text, '-') as buyer,
             coalesce(cur.code, '') as currency,
             r.pending_native::text as pending,
             r.pending_rpt::text as pending_rpt,
             ci.lc_number
        from recv r
        join commercial_invoices ci on ci.id = r.id
        left join companies co on co.id = ci.company_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cur on cur.id = ci.currency_id
       where r.pending_native > 0.005 and (r.due_date is null or r.due_date <= current_date + 90)
       order by r.due_date asc nulls last
       limit 200`);

    // Order pipeline: shipments (lots) not yet shipped, by target ship month.
    const pipeline = await rows(sql`
      select case
               when target_ship_date is null then 'undated'
               when target_ship_date < current_date then 'overdue'
               when target_ship_date <= current_date + 30 then 'm1'
               when target_ship_date <= current_date + 60 then 'm2'
               when target_ship_date <= current_date + 90 then 'm3'
               else 'later'
             end as bucket,
             count(*)::int as count,
             coalesce(sum(quantity_mt), 0)::text as qty_mt,
             coalesce(sum(container_count), 0)::int as containers
        from shipments
       where status in ('PLANNED', 'IN_PROGRESS')
       group by 1`);

    // Orders received but not yet actioned: no commercial invoice made AND packaging not ordered.
    const packagingOrdered = sql`(
      exists (select 1 from packaging_items pk where pk.proforma_invoice_id = pi.id and pk.status = 'ORDERED')
      or exists (select 1 from vendor_pos vp where vp.proforma_invoice_id = pi.id and vp.category = 'PACKAGING'
                   and vp.status <> 'CANCELLED' and vp.deleted_at is null))`;
    const hasInvoice = sql`exists (select 1 from commercial_invoices ci where ci.proforma_invoice_id = pi.id
                   and ci.deleted_at is null and ci.status <> 'CANCELLED')`;
    const unactioned = await rows(sql`
      select pi.id as id,
             pi.document_number as number,
             coalesce(co.name, '-') as company,
             to_char(pi.document_date, 'YYYY-MM-DD') as date,
             coalesce(cust.name, pi.buyer_id_text, '-') as buyer,
             coalesce(cur.code, '') as currency,
             pi.grand_total::text as value,
             (pi.grand_total * ${piFx})::text as value_rpt,
             pi.total_quantity_mt::text as qty_mt
        from proforma_invoices pi
        left join companies co on co.id = pi.company_id
        left join customers cust on cust.id = pi.buyer_id
        left join currencies cur on cur.id = pi.currency_id
       where pi.deleted_at is null and pi.status = 'CONFIRMED'
         and not ${hasInvoice} and not ${packagingOrdered}
       order by pi.document_date desc, pi.document_number desc
       limit 100`);
    const unactionedTotal = await one(sql`
      select count(*)::int as count, coalesce(sum(pi.grand_total * ${piFx}), 0)::text as value_rpt,
             coalesce(sum(pi.total_quantity_mt), 0)::text as qty_mt
        from proforma_invoices pi
       where pi.deleted_at is null and pi.status = 'CONFIRMED'
         and not ${hasInvoice} and not ${packagingOrdered}`);

    // Per-company split: invoiced / received / outstanding + goods still in the pipeline.
    const byCompany = (await rows(sql`
      select c.name as company,
             coalesce((select sum(ci.invoice_total * ${ciFx}) from commercial_invoices ci
                        where ci.company_id = c.id and ci.deleted_at is null and ci.status <> 'CANCELLED'), 0)::float8 as invoiced,
             coalesce((select sum(p.amount * ${ciFx}) from payments p
                        join commercial_invoices ci on ci.id = p.commercial_invoice_id
                        where ci.company_id = c.id and p.deleted_at is null and ci.deleted_at is null and ci.status <> 'CANCELLED'), 0)::float8 as received,
             coalesce((select sum((ci.invoice_total - coalesce((select sum(p.amount) from payments p
                                     where p.commercial_invoice_id = ci.id and p.deleted_at is null), 0)) * ${ciFx})
                         from commercial_invoices ci
                        where ci.company_id = c.id and ci.deleted_at is null and ci.status <> 'CANCELLED' and ${disp}), 0)::float8 as outstanding,
             coalesce((select sum(s.quantity_mt) from shipments s
                        where s.company_id = c.id and s.status in ('PLANNED', 'IN_PROGRESS')), 0)::float8 as pipeline_mt
        from companies c`))
      .map((r) => ({
        company: String(r.company),
        invoiced_rpt: Math.round(Number(r.invoiced) * 100) / 100,
        received_rpt: Math.round(Number(r.received) * 100) / 100,
        outstanding_rpt: Math.round(Number(r.outstanding) * 100) / 100, // dispatched invoices only
        pipeline_mt: Math.round(Number(r.pipeline_mt) * 1000) / 1000,
      }))
      .filter((r) => r.invoiced_rpt > 0.5 || r.received_rpt > 0.5 || r.pipeline_mt > 0.001)
      .sort((a, b) => b.invoiced_rpt - a.invoiced_rpt);

    // Shipment-side costs (recorded in ₹ on each lot), by category, in the reporting currency.
    // Net margin = everything invoiced − these costs (sale side only — goods/procurement cost is not here).
    const costFx = fxFromInr(sql`coalesce(s.target_ship_date, pi.document_date)`, ccy);
    const costByCat = (await rows(sql`
      select coalesce(nullif(sc.category, ''), 'Other') as category,
             coalesce(sum(sc.amount * ${costFx}), 0)::float8 as amount
        from shipment_charges sc
        join shipments s on s.id = sc.shipment_id and s.deleted_at is null and s.status <> 'CANCELLED'
        join proforma_invoices pi on pi.id = s.proforma_invoice_id
       group by 1 having coalesce(sum(sc.amount * ${costFx}), 0) > 0.005 order by 2 desc`))
      .map((r) => ({ name: String(r.category), value: Math.round(Number(r.amount) * 100) / 100 }));
    const totalCost = Math.round(costByCat.reduce((t, r) => t + r.value, 0) * 100) / 100;

    return {
      currency: ccy,
      receivables: {
        buckets,
        invoiced_rpt: money.invoiced_rpt,
        received_rpt: received.received_rpt,
        outstanding_rpt: money.outstanding_rpt,
        not_dispatched_rpt: money.not_dispatched_rpt,
        not_dispatched_count: money.not_dispatched_count,
        dueList,
      },
      pipeline,
      unactioned: { total: unactionedTotal, orders: unactioned },
      byCompany,
      costs: { total_rpt: String(totalCost), byCategory: costByCat },
    };
  });
}

/** Country-wise money (receivables) + goods (shipment MT), plus a 6-month outlook, for the charts. */
async function geo(ccy: MisCurrency) {
  if (ccy === 'USD') {
    const [first] = (await crossCompany((tx) =>
      tx.execute(sql`select to_char(min(d), 'YYYY-MM-DD') as d from (
        select min(document_date) as d from commercial_invoices where deleted_at is null
        union all select min(document_date) from proforma_invoices where deleted_at is null) x`),
    )) as unknown as { d: string | null }[];
    if (first?.d) await ensureUsdHistory(first.d);
  }
  const ciFx = fx('ci', ccy);

  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    const n = (v: unknown) => Number(v ?? 0);

    // Money per destination country: invoiced + still-pending (in the reporting currency).
    const money = await rows(sql`
      select coalesce(co.name, nullif(ci.destination_country_id_text, ''), 'Other') as country,
             coalesce(sum(ci.invoice_total * ${ciFx}), 0)::float8 as invoiced,
             -- pending receivable counts dispatched invoices only (same rule as Outstanding)
             coalesce(sum(case when ${dispatchedSql('ci')} then (ci.invoice_total - coalesce(pp.paid, 0)) * ${ciFx} end), 0)::float8 as pending
        from commercial_invoices ci
        left join countries co on co.id = ci.destination_country_id
        left join (select commercial_invoice_id, sum(amount) as paid from payments where deleted_at is null group by 1) pp
               on pp.commercial_invoice_id = ci.id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
       group by 1`);
    const recv = await rows(sql`
      select coalesce(co.name, nullif(ci.destination_country_id_text, ''), 'Other') as country,
             coalesce(sum(p.amount * ${ciFx}), 0)::float8 as received
        from payments p
        join commercial_invoices ci on ci.id = p.commercial_invoice_id
        left join countries co on co.id = ci.destination_country_id
       where p.deleted_at is null and ci.deleted_at is null and ci.status <> 'CANCELLED'
       group by 1`);
    // Goods still to ship per country (planned / in-progress lots), via the order's destination.
    const goods = await rows(sql`
      select coalesce(co.name, nullif(pi.destination_country_id_text, ''), 'Other') as country,
             coalesce(sum(s.quantity_mt), 0)::float8 as qty_mt,
             coalesce(sum(s.container_count), 0)::int as containers
        from shipments s
        join proforma_invoices pi on pi.id = s.proforma_invoice_id
        left join countries co on co.id = pi.destination_country_id
       where s.status in ('PLANNED', 'IN_PROGRESS')
       group by 1`);

    // Receivables due per month per country (overdue folded into the current month).
    const moneyMonthly = await rows(sql`
      with recv as (
        select (ci.invoice_total - coalesce(pp.paid, 0)) as pending_native,
               ((ci.invoice_total - coalesce(pp.paid, 0)) * ${ciFx}) as pending_rpt,
               coalesce(co.name, nullif(ci.destination_country_id_text, ''), 'Other') as country,
               coalesce(ci.payment_due_date, case when ci.bl_date is not null
                        then (ci.bl_date + make_interval(days => coalesce(pi.lc_tenor_days, 0)))::date end) as due_date
          from commercial_invoices ci
          left join proforma_invoices pi on pi.id = ci.proforma_invoice_id
          left join countries co on co.id = ci.destination_country_id
          left join (select commercial_invoice_id, sum(amount) as paid from payments where deleted_at is null group by 1) pp
                 on pp.commercial_invoice_id = ci.id
         where ci.deleted_at is null and ci.status <> 'CANCELLED' and ${dispatchedSql('ci')})
      select to_char(greatest(due_date, date_trunc('month', current_date)::date), 'YYYY-MM') as ym,
             country, coalesce(sum(pending_rpt), 0)::float8 as v
        from recv
       where pending_native > 0.005 and due_date is not null
         and due_date < (date_trunc('month', current_date) + interval '6 months')::date
       group by 1, 2`);
    // Goods (MT) to ship per month per country, by target ship date.
    const goodsMonthly = await rows(sql`
      select to_char(greatest(s.target_ship_date, date_trunc('month', current_date)::date), 'YYYY-MM') as ym,
             coalesce(co.name, nullif(pi.destination_country_id_text, ''), 'Other') as country,
             coalesce(sum(s.quantity_mt), 0)::float8 as v
        from shipments s
        join proforma_invoices pi on pi.id = s.proforma_invoice_id
        left join countries co on co.id = pi.destination_country_id
       where s.status in ('PLANNED', 'IN_PROGRESS') and s.target_ship_date is not null
         and s.target_ship_date < (date_trunc('month', current_date) + interval '6 months')::date
       group by 1, 2`);

    type C = { country: string; invoiced_rpt: number; pending_rpt: number; received_rpt: number; qty_mt: number; containers: number };
    const byCountry = new Map<string, C>();
    const get = (c: string) => {
      let r = byCountry.get(c);
      if (!r) { r = { country: c, invoiced_rpt: 0, pending_rpt: 0, received_rpt: 0, qty_mt: 0, containers: 0 }; byCountry.set(c, r); }
      return r;
    };
    for (const m of money) { const r = get(String(m.country)); r.invoiced_rpt = n(m.invoiced); r.pending_rpt = n(m.pending); }
    for (const m of recv) get(String(m.country)).received_rpt = n(m.received);
    for (const g of goods) { const r = get(String(g.country)); r.qty_mt = n(g.qty_mt); r.containers = n(g.containers); }
    const countries = [...byCountry.values()]
      .filter((c) => c.invoiced_rpt > 0.5 || c.pending_rpt > 0.5 || c.qty_mt > 0.001)
      .sort((a, b) => b.pending_rpt - a.pending_rpt || b.invoiced_rpt - a.invoiced_rpt)
      .map((c) => ({
        country: c.country,
        invoiced_rpt: Math.round(c.invoiced_rpt * 100) / 100,
        pending_rpt: Math.round(c.pending_rpt * 100) / 100,
        received_rpt: Math.round(c.received_rpt * 100) / 100,
        qty_mt: Math.round(c.qty_mt * 1000) / 1000,
        containers: c.containers,
      }));

    // 6-month window from the current month.
    const now = new Date();
    const months: { ym: string; label: string }[] = [];
    for (let i = 0; i < 6; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      months.push({ ym: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, label: d.toLocaleString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) });
    }
    const pivot = (flat: Record<string, unknown>[], topN: number) => {
      const totals = new Map<string, number>();
      for (const row of flat) totals.set(String(row.country), (totals.get(String(row.country)) ?? 0) + n(row.v));
      const series = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).map(([c]) => c);
      const setSeries = new Set(series);
      const cell = new Map<string, number>();
      let hasOther = false;
      for (const row of flat) {
        const inTop = setSeries.has(String(row.country));
        if (!inTop) hasOther = true;
        const k = `${row.ym}|${inTop ? String(row.country) : '__other'}`;
        cell.set(k, (cell.get(k) ?? 0) + n(row.v));
      }
      const r2 = (x: number) => Math.round(x * 100) / 100;
      const out = months.map((mo) => {
        const values = series.map((c) => r2(cell.get(`${mo.ym}|${c}`) ?? 0));
        const other = r2(cell.get(`${mo.ym}|__other`) ?? 0);
        return { ym: mo.ym, label: mo.label, values, other, total: r2(values.reduce((s, x) => s + x, 0) + other) };
      });
      return { series, hasOther, months: out };
    };

    return { currency: ccy, countries, money: pivot(moneyMonthly, 5), goods: pivot(goodsMonthly, 5) };
  });
}

/** Richer MIS: top buyers, goods by product, a 12-month invoiced-vs-received trend, and headline counts. */
async function analytics(ccy: MisCurrency) {
  if (ccy === 'USD') {
    const [first] = (await crossCompany((tx) =>
      tx.execute(sql`select to_char(min(document_date), 'YYYY-MM-DD') as d from commercial_invoices where deleted_at is null`),
    )) as unknown as { d: string | null }[];
    if (first?.d) await ensureUsdHistory(first.d);
  }
  const ciFx = fx('ci', ccy);

  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    const one = async (q: ReturnType<typeof sql>) => (await rows(q))[0] ?? {};
    const n = (v: unknown) => Number(v ?? 0);
    const r2 = (x: number) => Math.round(x * 100) / 100;

    // Top buyers by invoiced value (reporting currency).
    const buyersRaw = await rows(sql`
      select coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as name,
             coalesce(sum(ci.invoice_total * ${ciFx}), 0)::float8 as value,
             count(*)::int as invoices
        from commercial_invoices ci
        left join customers cust on cust.id = ci.buyer_id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
       group by 1`);

    // Goods by product: net weight (MT) + invoiced value, from the invoice lines.
    const productsRaw = await rows(sql`
      select coalesce(pr.name, '-') as name,
             coalesce(sum(l.quantity_mt), 0)::float8 as mt,
             coalesce(sum(l.amount * ${ciFx}), 0)::float8 as value
        from commercial_invoice_lines l
        join commercial_invoices ci on ci.id = l.document_id
        left join products pr on pr.id = l.product_id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
       group by 1`);

    // 12-month trend: invoiced (by invoice date) and received (by payment date).
    const invMonthly = await rows(sql`
      select to_char(date_trunc('month', ci.document_date), 'YYYY-MM') as ym,
             coalesce(sum(ci.invoice_total * ${ciFx}), 0)::float8 as v
        from commercial_invoices ci
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
         and ci.document_date >= (date_trunc('month', current_date) - interval '11 months')::date
       group by 1`);
    const rcvMonthly = await rows(sql`
      select to_char(date_trunc('month', p.payment_date), 'YYYY-MM') as ym,
             coalesce(sum(p.amount * ${ciFx}), 0)::float8 as v
        from payments p
        join commercial_invoices ci on ci.id = p.commercial_invoice_id
       where p.deleted_at is null and ci.deleted_at is null and ci.status <> 'CANCELLED'
         and p.payment_date >= (date_trunc('month', current_date) - interval '11 months')::date
       group by 1`);

    // Headline counts.
    const counts = await one(sql`
      select count(*)::int as invoices,
             count(distinct coalesce(cust.name, nullif(ci.buyer_id_text, ''), ci.id::text)) as buyers
        from commercial_invoices ci
        left join customers cust on cust.id = ci.buyer_id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'`);
    const openOrders = await one(sql`
      select count(*)::int as orders
        from proforma_invoices pi
       where pi.deleted_at is null and pi.status = 'CONFIRMED'`);

    // Rank + lump the long tail into "Other" so the pie/bar stays readable.
    const rank = (list: Record<string, unknown>[], valueKey: string, topN: number) => {
      const sorted = [...list].sort((a, b) => n(b[valueKey]) - n(a[valueKey]));
      const top = sorted.slice(0, topN);
      const rest = sorted.slice(topN);
      const out = top.map((r) => ({ ...r }));
      if (rest.length) {
        const lump: Record<string, unknown> = { name: `Other (${rest.length})` };
        for (const k of Object.keys(list[0] ?? {})) if (k !== 'name') lump[k] = rest.reduce((s, r) => s + n(r[k]), 0);
        out.push(lump);
      }
      return out;
    };

    const topBuyers = rank(buyersRaw.filter((b) => n(b.value) > 0.5), 'value', 7).map((b) => ({ name: String(b.name), value: r2(n(b.value)), invoices: n(b.invoices) }));
    const byProduct = rank(productsRaw.filter((p) => n(p.mt) > 0.001 || n(p.value) > 0.5), 'mt', 7).map((p) => ({ name: String(p.name), mt: Math.round(n(p.mt) * 1000) / 1000, value: r2(n(p.value)) }));

    // 12-month skeleton (oldest → newest), merged with both series.
    const now = new Date();
    const invMap = new Map(invMonthly.map((r) => [String(r.ym), n(r.v)]));
    const rcvMap = new Map(rcvMonthly.map((r) => [String(r.ym), n(r.v)]));
    const monthly: { ym: string; label: string; invoiced: number; received: number }[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      monthly.push({ ym, label: d.toLocaleString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }), invoiced: r2(invMap.get(ym) ?? 0), received: r2(rcvMap.get(ym) ?? 0) });
    }

    return {
      currency: ccy,
      counts: { invoices: n(counts.invoices), buyers: n(counts.buyers), orders: n(openOrders.orders) },
      topBuyers,
      byProduct,
      monthly,
    };
  });
}

/**
 * Export-invoice life cycle: one row per lot/shipment with its whole journey — PO, qty, amount,
 * shipping bill, origin/destination, factory dispatch, vessel, EGM, BL, LEO, document dispatch,
 * courier and money received (with date). Amounts are left in each document's own currency.
 */
async function lifecycle() {
  return crossCompany(async (tx) => {
    // One row per EXPORT INVOICE (commercial invoice). Every column is pulled from where the data
    // actually lives — the invoice itself for invoice no / PO / qty / amount / shipping bill / BL /
    // port of loading (origin) / port of discharge (destination) / vessel; the matching shipment
    // lot for the fields only it carries (ETD, LEO, EGM, gateway EGM, factory & document dispatch,
    // courier); payments for money received. Each falls back to the shipment when the invoice is blank.
    const rows = (await tx.execute(sql`
      select ci.id,
             ci.status,
             ci.document_number as invoice_number,
             to_char(ci.document_date, 'YYYY-MM-DD') as invoice_date,
             coalesce(comp.name, '-') as company,
             coalesce(ci.buyer_po_ref, pi.buyer_po_ref) as buyer_po_ref,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer,
             ci.total_quantity_mt::text as quantity_mt,
             -- "Lot 1, 2 / 5,000 MT": this invoice's lot numbers and the order's total quantity
             (select string_agg(q.lot_no::text, ', ' order by q.lot_no)
                from (select distinct s4.lot_no from shipments s4
                       where s4.commercial_invoice_id = ci.id and s4.deleted_at is null) q) as lot_nos,
             pi.total_quantity_mt::text as order_mt,
             pi.document_number as order_number,
             ${dispatchedSql('ci')} as dispatched,
             coalesce(ci.no_of_containers, s.container_count) as container_count,
             ci.invoice_total::text as invoice_amount,
             coalesce(cur.code, '') as currency,
             coalesce(pol.name, nullif(ci.port_of_loading_id_text, ''), s.origin) as origin,
             coalesce(ci.final_destination, pod.name, nullif(ci.port_of_discharge_id_text, ''), dc.name, s.destination) as destination,
             to_char(coalesce(ci.factory_dispatch_date, s.factory_dispatch_date), 'YYYY-MM-DD') as factory_dispatch_date,
             coalesce(ci.shipping_bill_number, s.sb_number) as sb_number,
             to_char(coalesce(ci.shipping_bill_date, s.sb_date), 'YYYY-MM-DD') as sb_date,
             coalesce(ci.vessel_flight_name, s.vessel) as vessel,
             to_char(s.etd, 'YYYY-MM-DD') as etd,
             coalesce(ci.egm_number, s.egm_no) as egm_no,
             to_char(coalesce(ci.egm_date, s.egm_date), 'YYYY-MM-DD') as egm_date,
             coalesce(ci.gateway_egm, s.gateway_egm) as gateway_egm,
             coalesce(ci.bl_number, s.bl_number) as bl_number,
             to_char(coalesce(ci.bl_date, s.bl_date), 'YYYY-MM-DD') as bl_date,
             coalesce(s.bl_status, '') as bl_status,
             to_char(coalesce(ci.leo_date, s.leo_date), 'YYYY-MM-DD') as leo_date,
             to_char(coalesce(ci.doc_dispatch_date, s.doc_dispatch_date), 'YYYY-MM-DD') as doc_dispatch_date,
             coalesce(ci.dhl_details, s.dhl_details) as dhl_details,
             coalesce(pp.paid, 0)::text as received,
             to_char(pp.last_paid, 'YYYY-MM-DD') as received_date
        from commercial_invoices ci
        left join companies comp on comp.id = ci.company_id
        left join lateral ${orderOfInvoiceSql('ci')} pi on true
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cur on cur.id = ci.currency_id
        left join ports pol on pol.id = ci.port_of_loading_id
        left join ports pod on pod.id = ci.port_of_discharge_id
        left join countries dc on dc.id = ci.destination_country_id
        left join lateral (
          select * from shipments s2
           where s2.commercial_invoice_id = ci.id and s2.deleted_at is null
           order by s2.lot_no limit 1
        ) s on true
        left join (select commercial_invoice_id, sum(amount) as paid, max(payment_date) as last_paid
                     from payments where deleted_at is null group by 1) pp
               on pp.commercial_invoice_id = ci.id
       where ci.deleted_at is null and ci.status <> 'CANCELLED'
       order by ci.document_date desc nulls last, ci.document_number desc
       limit 1000`)) as unknown as Record<string, unknown>[];
    return { rows };
  });
}

/** Full detail of one export invoice: header, product lines, expected schedule and money received. */
async function invoiceDetail(id: string) {
  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    const [header] = await rows(sql`
      select ci.id,
             ci.document_number as invoice_number,
             to_char(ci.document_date, 'YYYY-MM-DD') as invoice_date,
             ci.status,
             coalesce(comp.name, '-') as company,
             coalesce(ci.buyer_po_ref, pi.buyer_po_ref) as buyer_po_ref,
             coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer,
             coalesce(cur.code, '') as currency,
             ci.invoice_total::text as invoice_amount,
             (ci.invoice_total * ci.exchange_rate)::text as value_inr,
             ci.total_quantity_mt::text as quantity_mt,
             coalesce(ci.no_of_containers, s.container_count) as container_count,
             ci.lc_number,
             to_char(ci.lc_date, 'YYYY-MM-DD') as lc_date,
             to_char(ci.payment_due_date, 'YYYY-MM-DD') as payment_due_date,
             ci.bl_number,
             to_char(ci.bl_date, 'YYYY-MM-DD') as bl_date,
             coalesce(pol.name, nullif(ci.port_of_loading_id_text, ''), s.origin) as origin,
             coalesce(ci.final_destination, pod.name, nullif(ci.port_of_discharge_id_text, ''), dc.name, s.destination) as destination,
             coalesce(ci.vessel_flight_name, s.vessel) as vessel,
             coalesce(ci.shipping_bill_number, s.sb_number) as sb_number,
             to_char(coalesce(ci.shipping_bill_date, s.sb_date), 'YYYY-MM-DD') as sb_date,
             coalesce(ci.egm_number, s.egm_no) as egm_no,
             to_char(coalesce(ci.leo_date, s.leo_date), 'YYYY-MM-DD') as leo_date,
             to_char(coalesce(ci.factory_dispatch_date, s.factory_dispatch_date), 'YYYY-MM-DD') as factory_dispatch_date,
             to_char(coalesce(ci.doc_dispatch_date, s.doc_dispatch_date), 'YYYY-MM-DD') as doc_dispatch_date,
             coalesce(ci.dhl_details, s.dhl_details) as dhl_details
        from commercial_invoices ci
        left join companies comp on comp.id = ci.company_id
        left join proforma_invoices pi on pi.id = ci.proforma_invoice_id
        left join customers cust on cust.id = ci.buyer_id
        left join currencies cur on cur.id = ci.currency_id
        left join ports pol on pol.id = ci.port_of_loading_id
        left join ports pod on pod.id = ci.port_of_discharge_id
        left join countries dc on dc.id = ci.destination_country_id
        left join lateral (
          select * from shipments s2 where s2.commercial_invoice_id = ci.id and s2.deleted_at is null order by s2.lot_no limit 1
        ) s on true
       where ci.id = ${id} and ci.deleted_at is null
       limit 1`);
    if (!header) throw badRequest('Invoice not found', 'It may have been deleted.');
    const lines = await rows(sql`
      select coalesce(p.name, nullif(cl.brand, ''), '-') as product,
             nullif(cl.brand, '') as brand,
             nullif(cl.packing_text, '') as packing,
             nullif(cl.hs_code, '') as hs_code,
             cl.quantity_mt::text as quantity_mt,
             cl.rate_per_mt::text as rate_per_mt,
             cl.amount::text as amount
        from commercial_invoice_lines cl
        left join products p on p.id = cl.product_id
       where cl.document_id = ${id}
       order by cl.position`);
    const schedule = await rows(sql`
      select to_char(due_date, 'YYYY-MM-DD') as due_date, amount::text as amount, note
        from payment_schedule where commercial_invoice_id = ${id} and deleted_at is null order by due_date`);
    const payments = await rows(sql`
      select to_char(payment_date, 'YYYY-MM-DD') as date, amount::text as amount, mode, reference, note
        from payments where commercial_invoice_id = ${id} and deleted_at is null order by payment_date`);
    // Shipment-side costs booked on this invoice's lot(s), in ₹ (as recorded).
    const costLines = await rows(sql`
      select coalesce(nullif(sc.category, ''), 'Other') as category, sc.label,
             sc.planned_amount::text as planned, sc.actual_amount::text as actual, sc.amount::text as amount
        from shipment_charges sc
        join shipments s on s.id = sc.shipment_id and s.deleted_at is null
       where s.commercial_invoice_id = ${id}
       order by sc.category, sc.position`);
    const costTotalInr = costLines.reduce((t, c) => t + Number(c.amount ?? 0), 0);
    const costs = { lines: costLines, total_inr: String(Math.round(costTotalInr * 100) / 100), value_inr: String(header.value_inr ?? '') };
    return { header, lines, schedule, payments, costs };
  });
}

/** Full detail of one order (proforma invoice): header and its product lines. */
async function orderDetail(id: string) {
  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    const [header] = await rows(sql`
      select pi.id,
             pi.document_number as number,
             to_char(pi.document_date, 'YYYY-MM-DD') as date,
             pi.status,
             coalesce(comp.name, '-') as company,
             pi.buyer_po_ref,
             coalesce(cust.name, nullif(pi.buyer_id_text, ''), '-') as buyer,
             coalesce(cur.code, '') as currency,
             pi.grand_total::text as value,
             pi.total_quantity_mt::text as quantity_mt
        from proforma_invoices pi
        left join companies comp on comp.id = pi.company_id
        left join customers cust on cust.id = pi.buyer_id
        left join currencies cur on cur.id = pi.currency_id
       where pi.id = ${id} and pi.deleted_at is null
       limit 1`);
    if (!header) throw badRequest('Order not found', 'It may have been deleted.');
    const lines = await rows(sql`
      select coalesce(p.name, nullif(ol.brand, ''), '-') as product,
             nullif(ol.packing_text, '') as packing,
             ol.quantity_mt::text as quantity_mt,
             ol.rate_per_mt::text as rate_per_mt,
             ol.amount::text as amount
        from proforma_invoice_lines ol
        left join products p on p.id = ol.product_id
       where ol.document_id = ${id}
       order by ol.position`);
    return { header, lines };
  });
}

/**
 * Drill-down lists that can't be derived from data the board already holds: the shipment pipeline
 * (planned/in-progress lots) and the invoices that contain a given product.
 */
async function drill(type: string, key: string) {
  return crossCompany(async (tx) => {
    const rows = async (q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as Record<string, unknown>[];
    if (type === 'product') {
      const list = await rows(sql`
        select ci.id,
               ci.document_number as invoice_number,
               coalesce(comp.name, '-') as company,
               coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer,
               coalesce(cur.code, '') as currency,
               sum(cl.quantity_mt)::text as quantity_mt,
               sum(cl.amount)::text as amount
          from commercial_invoice_lines cl
          join commercial_invoices ci on ci.id = cl.document_id and ci.deleted_at is null and ci.status <> 'CANCELLED'
          left join products p on p.id = cl.product_id
          left join companies comp on comp.id = ci.company_id
          left join customers cust on cust.id = ci.buyer_id
          left join currencies cur on cur.id = ci.currency_id
         where coalesce(p.name, nullif(cl.brand, ''), '-') = ${key}
         group by ci.id, ci.document_number, comp.name, cust.name, ci.buyer_id_text, cur.code
         order by ci.document_number desc
         limit 500`);
      return { kind: 'invoices' as const, rows: list };
    }
    // pipeline (optionally one bucket): planned / in-progress lots not yet shipped
    const bucketWhere =
      key === 'overdue' ? sql`and s.target_ship_date < current_date`
      : key === 'm1' ? sql`and s.target_ship_date >= current_date and s.target_ship_date <= current_date + 30`
      : key === 'm2' ? sql`and s.target_ship_date > current_date + 30 and s.target_ship_date <= current_date + 60`
      : key === 'm3' ? sql`and s.target_ship_date > current_date + 60 and s.target_ship_date <= current_date + 90`
      : key === 'later' ? sql`and s.target_ship_date > current_date + 90`
      : key === 'undated' ? sql`and s.target_ship_date is null`
      : sql``;
    const list = await rows(sql`
      select s.id,
             coalesce(co.name, '-') as company,
             s.lot_no,
             to_char(s.target_ship_date, 'YYYY-MM-DD') as target_ship_date,
             s.quantity_mt::text as quantity_mt,
             s.container_count,
             s.status,
             coalesce(ci.document_number, '-') as invoice_number
        from shipments s
        left join companies co on co.id = s.company_id
        left join commercial_invoices ci on ci.id = s.commercial_invoice_id
       where s.status in ('PLANNED', 'IN_PROGRESS') ${bucketWhere}
       order by s.target_ship_date asc nulls last
       limit 500`);
    return { kind: 'lots' as const, rows: list };
  });
}

async function listMembers() {
  return db()
    .select({ userId: directors.userId, username: users.username, fullName: users.fullName, addedAt: directors.createdAt })
    .from(directors)
    .innerJoin(users, eq(users.id, directors.userId))
    .orderBy(users.fullName);
}

export async function directorsRoutes(app: FastifyInstance) {
  app.get('/directors/dashboard', async (req) => {
    requireDirector(requireCtx(req));
    return dashboard(ccyOf(req.query as Record<string, unknown>));
  });

  app.get('/directors/geo', async (req) => {
    requireDirector(requireCtx(req));
    return geo(ccyOf(req.query as Record<string, unknown>));
  });

  app.get('/directors/analytics', async (req) => {
    requireDirector(requireCtx(req));
    return analytics(ccyOf(req.query as Record<string, unknown>));
  });

  app.get('/directors/lifecycle', async (req) => {
    requireDirector(requireCtx(req));
    return lifecycle();
  });

  app.get('/directors/invoice/:id', async (req) => {
    requireDirector(requireCtx(req));
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return invoiceDetail(id);
  });

  app.get('/directors/order/:id', async (req) => {
    requireDirector(requireCtx(req));
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return orderDetail(id);
  });

  app.get('/directors/drill', async (req) => {
    requireDirector(requireCtx(req));
    const { type, key } = z.object({ type: z.enum(['pipeline', 'product']), key: z.string().default('') }).parse(req.query);
    return drill(type, key);
  });

  app.get('/directors/members', async (req) => {
    requireDirector(requireCtx(req));
    return { members: await listMembers() };
  });

  app.post('/directors/members', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { username } = z.object({ username: z.string().trim().min(1) }).parse(req.body);
    const [u] = await db()
      .select({ id: users.id })
      .from(users)
      .where(and(sql`lower(${users.username}) = lower(${username})`, eq(users.isActive, true), isNull(users.deletedAt)))
      .limit(1);
    if (!u) throw badRequest('No active user with that username', { hint: 'Check the spelling. The person must already be a user of the ERP.', fields: { username: 'Not found' } });
    await db().insert(directors).values({ userId: u.id, createdBy: ctx.userId }).onConflictDoNothing();
    return { members: await listMembers() };
  });

  app.delete('/directors/members/:userId', async (req) => {
    const ctx = requireCtx(req);
    requireDirector(ctx);
    const { userId } = z.object({ userId: z.uuid() }).parse(req.params);
    const all = await listMembers();
    if (all.length <= 1) throw badRequest('Cannot remove the last director', 'There must always be at least one director, otherwise no one could open this board again. Add another director first.');
    await db().delete(directors).where(eq(directors.userId, userId));
    return { members: await listMembers() };
  });
}
