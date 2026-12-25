/**
 * SQL building blocks for shipment charges (Sales → Expenses, Directors costing, MIS). One definition
 * of a "live" charge so every page counts the same rows.
 */
import { INTEREST_CHARGE_NAMES } from '@rmm/shared';
import { sql, type SQL } from 'drizzle-orm';

/**
 * Live charges, each with the lot / order / invoice it belongs to and the date its ₹ amount is
 * converted on. A lot charge inherits the lot's order and invoice. Left out: deleted charges, charges
 * of a deleted or cancelled lot, and charges of a deleted or cancelled invoice.
 *   invoice_id = the charge's own invoice, else its lot's
 *   order_id   = the charge's own order, else its lot's, else its invoice's linked PI
 *   cost_date  = lot target date → invoice date → order date → entry date
 * Runs under RLS in a tenant transaction (one company) or on the admin connection (all companies).
 */
export const liveChargesSql: SQL = sql`(
  select sc.*,
         s.lot_no,
         coalesce(sc.commercial_invoice_id, s.commercial_invoice_id) as invoice_id,
         coalesce(sc.proforma_invoice_id, s.proforma_invoice_id, ci.proforma_invoice_id) as order_id,
         coalesce(s.target_ship_date, ci.document_date, po.document_date, sc.created_at::date) as cost_date
    from shipment_charges sc
    left join shipments s on s.id = sc.shipment_id
    left join commercial_invoices ci on ci.id = coalesce(sc.commercial_invoice_id, s.commercial_invoice_id)
    left join proforma_invoices po on po.id = coalesce(sc.proforma_invoice_id, s.proforma_invoice_id, ci.proforma_invoice_id)
   where sc.deleted_at is null
     and (sc.shipment_id is null or (s.id is not null and s.deleted_at is null and s.status <> 'CANCELLED'))
     and (ci.id is null or (ci.deleted_at is null and ci.status <> 'CANCELLED'))
)`;

/** true when the charge (alias `a`) is interest — those are counted on Directors → Export interest. */
export function isInterestChargeSql(a: string): SQL {
  const t = sql.raw(a);
  const names = sql.join(INTEREST_CHARGE_NAMES.map((n) => sql`${n.toLowerCase()}`), sql`, `);
  return sql`(lower(trim(${t}.label)) in (${names})
              or exists (select 1 from charge_heads h where h.id = ${t}.charge_head_id and lower(trim(h.name)) in (${names})))`;
}
