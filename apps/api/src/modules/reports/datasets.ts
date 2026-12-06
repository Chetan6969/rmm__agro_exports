/**
 * Report datasets — the catalog behind the standalone "Report exports" section.
 *
 * Each dataset is a plain tabular query over the real tables, honouring the shared MIS filter
 * (dates, buyer, destination, product/variety, currency, status). Unlike the MIS "Custom reports"
 * screen, these are collected ACROSS every company the caller may see (see collect.ts), so the
 * Company column is prepended there — the per-company SQL below never selects it.
 *
 * No synthetic figures: every value comes straight from a stored column. Money columns stay in each
 * document's own currency (there is a Currency column), so totals only sum unit columns (MT, bags,
 * containers) where a cross-document, cross-currency sum is actually meaningful.
 */
import { type SQL, sql } from 'drizzle-orm';
import { docWhere, type MisFilter } from '../mis/filter.js';

export interface ReportColumn {
  key: string;
  label: string;
  /** Right-aligned numeric column. */
  num?: boolean;
  /** Summed in the totals row (only unit columns — MT / bags / containers — never mixed-currency money). */
  total?: boolean;
  /** Approximate width hint (Excel column width / PDF column weight). */
  width?: number;
}

export interface ReportDataset {
  key: string;
  label: string;
  /** One-line description shown on the page. */
  hint: string;
  columns: ReportColumn[];
  /** Per-company SQL; the collector runs it once per company and tags rows with the company. */
  build: (f: MisFilter) => SQL;
}

/** Hard cap per company, so one huge tenant cannot exhaust memory; the collector also caps the merge. */
const PER_COMPANY_LIMIT = 10000;

export const DATASETS: ReportDataset[] = [
  {
    key: 'invoices',
    label: 'Commercial invoices',
    hint: 'One row per commercial invoice: buyer, destination, value, received and pending.',
    columns: [
      { key: 'number', label: 'Invoice', width: 16 },
      { key: 'date', label: 'Date', width: 11 },
      { key: 'buyer', label: 'Buyer', width: 26 },
      { key: 'country', label: 'Destination', width: 16 },
      { key: 'currency', label: 'Ccy', width: 6 },
      { key: 'incoterm', label: 'Incoterm', width: 10 },
      { key: 'qty_mt', label: 'Qty MT', num: true, total: true, width: 11 },
      { key: 'total', label: 'Total', num: true, width: 14 },
      { key: 'received', label: 'Received', num: true, width: 14 },
      { key: 'pending', label: 'Pending', num: true, width: 14 },
      { key: 'status', label: 'Status', width: 12 },
    ],
    build: (f) => sql`
      select ci.document_number as number, to_char(ci.document_date,'YYYY-MM-DD') as date,
             coalesce(cust.name, ci.buyer_id_text, '-') as buyer, coalesce(co.name,'') as country,
             coalesce(cur.code,'') as currency, coalesce(ci.incoterm,'') as incoterm,
             coalesce((select sum(l.quantity_mt) from commercial_invoice_lines l where l.document_id=ci.id),0) as qty_mt,
             ci.invoice_total as total, coalesce(pp.paid,0) as received,
             (ci.invoice_total-coalesce(pp.paid,0)) as pending, ci.status
      from commercial_invoices ci
      left join customers cust on cust.id=ci.buyer_id
      left join countries co on co.id=ci.destination_country_id
      left join currencies cur on cur.id=ci.currency_id
      left join (select commercial_invoice_id, sum(amount) as paid from payments where deleted_at is null group by commercial_invoice_id) pp on pp.commercial_invoice_id=ci.id
      where ${docWhere('ci', 'commercial_invoice_lines', f)}
      order by ci.document_date desc, ci.document_number desc limit ${PER_COMPANY_LIMIT}`,
  },
  {
    key: 'lines',
    label: 'Invoice line items',
    hint: 'One row per product line across all commercial invoices.',
    columns: [
      { key: 'number', label: 'Invoice', width: 16 },
      { key: 'date', label: 'Date', width: 11 },
      { key: 'buyer', label: 'Buyer', width: 24 },
      { key: 'product', label: 'Product', width: 22 },
      { key: 'variety', label: 'Variety', width: 14 },
      { key: 'hs_code', label: 'HS code', width: 12 },
      { key: 'bags', label: 'Bags', num: true, total: true, width: 10 },
      { key: 'qty_mt', label: 'Qty MT', num: true, total: true, width: 11 },
      { key: 'rate', label: 'Rate/MT', num: true, width: 12 },
      { key: 'amount', label: 'Amount', num: true, width: 14 },
      { key: 'currency', label: 'Ccy', width: 6 },
    ],
    build: (f) => sql`
      select ci.document_number as number, to_char(ci.document_date,'YYYY-MM-DD') as date,
             coalesce(cust.name, ci.buyer_id_text, '-') as buyer, coalesce(p.name, l.product_id_text, '') as product,
             coalesce(p.variety,'') as variety, coalesce(l.hs_code,'') as hs_code, coalesce(l.no_of_bags,0) as bags,
             l.quantity_mt as qty_mt, l.rate_per_mt as rate, l.amount as amount, coalesce(cur.code,'') as currency
      from commercial_invoice_lines l
      join commercial_invoices ci on ci.id=l.document_id
      left join customers cust on cust.id=ci.buyer_id
      left join products p on p.id=l.product_id
      left join currencies cur on cur.id=ci.currency_id
      where ${docWhere('ci', 'commercial_invoice_lines', f)}
      order by ci.document_date desc, ci.document_number desc, l.position limit ${PER_COMPANY_LIMIT}`,
  },
  {
    key: 'orders',
    label: 'Orders (proforma)',
    hint: 'One row per proforma invoice / order contract.',
    columns: [
      { key: 'number', label: 'Order', width: 16 },
      { key: 'date', label: 'Date', width: 11 },
      { key: 'buyer', label: 'Buyer', width: 26 },
      { key: 'country', label: 'Destination', width: 16 },
      { key: 'currency', label: 'Ccy', width: 6 },
      { key: 'qty_mt', label: 'Qty MT', num: true, total: true, width: 11 },
      { key: 'total', label: 'Value', num: true, width: 14 },
      { key: 'status', label: 'Status', width: 12 },
    ],
    build: (f) => sql`
      select pi.document_number as number, to_char(pi.document_date,'YYYY-MM-DD') as date,
             coalesce(cust.name, pi.buyer_id_text, '-') as buyer, coalesce(co.name,'') as country,
             coalesce(cur.code,'') as currency, pi.total_quantity_mt as qty_mt, pi.grand_total as total, pi.status
      from proforma_invoices pi
      left join customers cust on cust.id=pi.buyer_id
      left join countries co on co.id=pi.destination_country_id
      left join currencies cur on cur.id=pi.currency_id
      where ${docWhere('pi', 'proforma_invoice_lines', f)}
      order by pi.document_date desc, pi.document_number desc limit ${PER_COMPANY_LIMIT}`,
  },
  {
    key: 'payments',
    label: 'Receipts',
    hint: 'Payments received against commercial invoices.',
    columns: [
      { key: 'date', label: 'Date', width: 11 },
      { key: 'number', label: 'Invoice', width: 16 },
      { key: 'buyer', label: 'Buyer', width: 26 },
      { key: 'amount', label: 'Amount', num: true, width: 14 },
      { key: 'currency', label: 'Ccy', width: 6 },
      { key: 'mode', label: 'Mode', width: 12 },
      { key: 'reference', label: 'Reference', width: 20 },
    ],
    build: (f) => sql`
      select to_char(p.payment_date,'YYYY-MM-DD') as date, ci.document_number as number,
             coalesce(cust.name, ci.buyer_id_text, '-') as buyer, p.amount as amount, coalesce(cur.code,'') as currency,
             coalesce(p.mode,'') as mode, coalesce(p.reference,'') as reference
      from payments p
      join commercial_invoices ci on ci.id=p.commercial_invoice_id
      left join customers cust on cust.id=ci.buyer_id
      left join currencies cur on cur.id=ci.currency_id
      where p.deleted_at is null and ${docWhere('ci', 'commercial_invoice_lines', f)}
      order by p.payment_date desc limit ${PER_COMPANY_LIMIT}`,
  },
  {
    key: 'shipments',
    label: 'Shipments',
    hint: 'Shipment lots with vessel and B/L details.',
    columns: [
      { key: 'order_no', label: 'Order', width: 16 },
      { key: 'buyer', label: 'Buyer', width: 24 },
      { key: 'market', label: 'Market', width: 12 },
      { key: 'status', label: 'Status', width: 12 },
      { key: 'qty_mt', label: 'Qty MT', num: true, total: true, width: 11 },
      { key: 'containers', label: 'Ctrs', num: true, total: true, width: 8 },
      { key: 'target_date', label: 'Target', width: 11 },
      { key: 'vessel_name', label: 'Vessel', width: 20 },
      { key: 'bl_number', label: 'B/L no.', width: 16 },
    ],
    build: (f) => sql`
      select pi.document_number as order_no, coalesce(cust.name, pi.buyer_id_text, '-') as buyer, s.market, s.status,
             s.quantity_mt as qty_mt, s.container_count as containers,
             to_char(s.target_ship_date,'YYYY-MM-DD') as target_date,
             coalesce(ob.vessel_name,'') as vessel_name, coalesce(ob.bl_number,'') as bl_number
      from shipments s
      join proforma_invoices pi on pi.id=s.proforma_invoice_id
      left join customers cust on cust.id=pi.buyer_id
      left join ocean_bills ob on ob.id=s.ocean_bill_id
      where s.deleted_at is null and ${docWhere('pi', 'proforma_invoice_lines', f)}
      order by s.target_ship_date desc nulls last limit ${PER_COMPANY_LIMIT}`,
  },
];

export const DATASET_MAP: Record<string, ReportDataset> = Object.fromEntries(DATASETS.map((d) => [d.key, d]));
