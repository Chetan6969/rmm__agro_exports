/**
 * SQL building blocks shared by the Directors pages (board, dollar hedging, export interest), so every
 * page counts the same way: what "dispatched" means, which order an invoice belongs to, and when each
 * piece of a receivable is expected.
 */
import { sql, type SQL } from 'drizzle-orm';
import { adminDb, type DB } from '../../db/client.js';

/**
 * The Directors pages span EVERY company at once (directors don't switch companies). Reads run on the
 * admin connection, which bypasses Row Level Security, so one query returns all companies' data.
 */
export function crossCompany<T>(fn: (tx: DB) => Promise<T>): Promise<T> {
  return fn(adminDb());
}

/**
 * An export invoice whose goods have LEFT THE FACTORY: a factory dispatch date on the invoice or on one of
 * its lots — or it is already shipped (BL / LEO date). Only these count in Outstanding; the rest are shown
 * as "invoiced, not yet dispatched". `a` is the commercial_invoices alias (a fixed identifier, never input).
 */
export function dispatchedSql(a: string): SQL {
  const t = sql.raw(a);
  return sql`(${t}.factory_dispatch_date is not null or ${t}.bl_date is not null or ${t}.leo_date is not null
    or exists (select 1 from shipments sd where sd.commercial_invoice_id = ${t}.id and sd.deleted_at is null and sd.factory_dispatch_date is not null))`;
}

/**
 * LATERAL join body giving an invoice's order (proforma invoice): the linked one, else — for a standalone
 * invoice — the order with the same buyer PO ref (spaces ignored, same company first; a PO can be split
 * across companies). Use as: `left join lateral ${orderOfInvoiceSql('ci')} pi on true`.
 */
export function orderOfInvoiceSql(a: string): SQL {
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

/**
 * `with … recv` — receivables of DISPATCHED invoices broken into pieces by WHEN the money is expected.
 * Each invoice's pending is split across its expected-payment schedule (payment_schedule); receipts pay the
 * earliest installments first (FIFO). Any pending not covered by the schedule — and every invoice with no
 * schedule — falls back to one piece at the manual due date, else BL date + the order's payment tenor.
 * Exposes recv(id, due_date, pending_native, pending_rpt); `ciFx` converts invoice currency → reporting.
 */
export function receivablesCte(ciFx: SQL): SQL {
  return sql`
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
}
