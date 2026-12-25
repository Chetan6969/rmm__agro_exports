/**
 * The cost tree behind Sales → Expenses and Directors → Shipment costing:
 *   order (PO) → its lots (each with the invoice made for it) → invoices of the order not yet tied to a lot,
 *   plus invoices without any order. Every node carries its charges and totals, so the page can show a
 *   tentative costing per shipment (cost, cost / MT, cost as % of invoice value).
 *
 * One builder for both pages: Sales runs it in a tenant transaction (RLS → one company, ₹); Directors run
 * it on the admin connection (all companies) in ₹ or US$. Money is exact decimals (shared money.ts).
 */
import { add, chargeCategoryOrder, cmp, div, mul, OTHER_CHARGE_CATEGORY, round, sub } from '@rmm/shared';
import { sql, type SQL } from 'drizzle-orm';
import { fx, fxFromInr, type MisCurrency } from '../mis/filter.js';
import { orderOfInvoiceSql } from '../directors/sql.js';
import { liveChargesSql } from './sql.js';

type Row = Record<string, unknown>;
export type Run = (q: SQL) => Promise<Row[]>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const n0 = (v: unknown) => (s(v).trim() === '' ? '0' : s(v));
const dateOf = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export interface ChargeFile { id: string; name: string; mime: string; size: number }
export interface ChargeView {
  id: string;
  companyId: string;
  version: number;
  shipmentId: string | null;
  proformaInvoiceId: string | null;
  commercialInvoiceId: string | null;
  /** Where it sits in the tree: the order / lot / invoice it belongs to (lot charges inherit). */
  orderId: string | null;
  lotNo: number | null;
  invoiceId: string | null;
  chargeHeadId: string | null;
  headCode: string | null;
  label: string;
  category: string;
  qty: string;
  rate: string;
  /** ₹ as recorded. */
  planned: string;
  actual: string | null;
  gst: string;
  gstClaimable: boolean;
  amountInr: string;
  /** Cost counted, in the reporting currency. */
  amount: string;
  status: string;
  vendorId: string | null;
  vendor: string | null;
  vendorName: string | null;
  billNo: string | null;
  billDate: string | null;
  paidDate: string | null;
  note: string | null;
  fcCurrency: string | null;
  fcAmount: string | null;
  fxRate: string | null;
  files: ChargeFile[];
  createdAt: string | null;
}

export interface Totals {
  /** All money in the reporting currency. */
  estimate: string;
  billed: string;
  cost: string;
  gst: string;
  unpaid: string;
  count: number;
  /** Lines still on an estimate (no bill amount yet) — the costing is tentative while > 0. */
  estimateOnly: number;
  /** Bill received / paid but no bill uploaded. */
  billsMissing: number;
}

interface Measures {
  mt: string;
  containers: number;
  /** Invoice value in the reporting currency (an order with no invoice yet uses the order value). */
  value: string;
  costPerMt: string | null;
  costPerContainer: string | null;
  costPct: string | null;
  margin: string | null;
  tentative: boolean;
}

export interface InvoiceRef { id: string; number: string; date: string | null; currency: string; valueFc: string; value: string; mt: string; containers: number }
export interface InvoiceNode extends Measures, InvoiceRef {
  kind: 'invoice';
  companyId: string;
  company: string;
  buyer: string;
  buyerPoRef: string | null;
  orderId: string | null;
  charges: ChargeView[];
  totals: Totals;
}
export interface LotNode extends Measures {
  kind: 'lot';
  id: string;
  companyId: string;
  orderId: string;
  lotNo: number;
  status: string;
  market: string | null;
  targetShipDate: string | null;
  invoice: InvoiceRef | null;
  charges: ChargeView[];
  totals: Totals;
}
export interface OrderNode extends Measures {
  kind: 'order';
  id: string;
  companyId: string;
  company: string;
  number: string;
  date: string | null;
  status: string;
  buyer: string;
  buyerPoRef: string | null;
  currency: string;
  orderMt: string;
  orderValueFc: string;
  orderValue: string;
  /** Charges booked on the order itself (not on a lot or invoice). */
  charges: ChargeView[];
  ownTotals: Totals;
  lots: LotNode[];
  invoices: InvoiceNode[];
  /** Roll-up: order + lots + invoices. */
  totals: Totals;
}
export interface CostTree {
  currency: MisCurrency;
  orders: OrderNode[];
  looseInvoices: InvoiceNode[];
  totals: Totals & Pick<Measures, 'mt' | 'value' | 'costPerMt' | 'costPct' | 'margin'>;
  byCategory: { category: string; cost: string; count: number }[];
  byHead: { label: string; category: string; cost: string; count: number }[];
}

export function totalsOf(list: ChargeView[]): Totals {
  const billedLines = list.filter((c) => c.actual != null);
  return {
    estimate: add(list.map((c) => c.planned), 2),
    billed: add(billedLines.map((c) => c.actual as string), 2),
    cost: add(list.map((c) => c.amount), 2),
    gst: add(list.map((c) => c.gst), 2),
    unpaid: add(list.filter((c) => c.status === 'BILLED').map((c) => c.amount), 2),
    count: list.length,
    estimateOnly: list.filter((c) => c.actual == null && c.status === 'ESTIMATE').length,
    billsMissing: list.filter((c) => c.status !== 'ESTIMATE' && c.files.length === 0).length,
  };
}

function measures(t: Totals, mt: string, containers: number, value: string): Measures {
  const has = (v: string) => cmp(v, 0) > 0;
  return {
    mt: round(mt, 3),
    containers,
    value: round(value, 2),
    costPerMt: has(mt) ? div(t.cost, mt, 2) : null,
    costPerContainer: containers > 0 ? div(t.cost, String(containers), 2) : null,
    costPct: has(value) ? div(mul(t.cost, 100, 6), value, 2) : null,
    margin: has(value) ? sub(value, t.cost, 2) : null,
    tentative: t.estimateOnly > 0,
  };
}

/** Live charges (`c` = liveChargesSql row) matching `where`, converted to the reporting currency. */
export async function queryCharges(run: Run, ccy: MisCurrency, where: SQL): Promise<ChargeView[]> {
  const chargeRows = await run(sql`
    select c.id, c.company_id, c.version, c.shipment_id, c.proforma_invoice_id, c.commercial_invoice_id, c.order_id, c.lot_no, c.invoice_id,
           c.charge_head_id, h.code as head_code, c.label, c.category, c.qty::text as qty, c.rate::text as rate,
           c.planned_amount::text as planned, c.actual_amount::text as actual, c.gst_amount::text as gst, c.gst_claimable,
           c.amount::text as amount_inr, coalesce(${fxFromInr(sql`c.cost_date`, ccy)}, 0)::text as fx, c.status,
           c.vendor_id, coalesce(sp.name, c.vendor_name) as vendor, c.vendor_name, c.bill_no, c.bill_date, c.paid_date, c.note,
           c.fc_currency, c.fc_amount::text as fc_amount, c.fx_rate::text as fx_rate, c.created_at,
           coalesce((select json_agg(json_build_object('id', f.id, 'name', f.original_name, 'mime', f.mime_type, 'size', f.size_bytes) order by cf.created_at)
                       from shipment_charge_files cf join files f on f.id = cf.file_id
                      where cf.charge_id = c.id), '[]'::json) as files
      from ${liveChargesSql} c
      left join charge_heads h on h.id = c.charge_head_id
      left join service_providers sp on sp.id = c.vendor_id
     where ${where}
     order by c.position, c.created_at`);

  return chargeRows.map((r): ChargeView => {
    const f = n0(r.fx);
    const rpt = (v: unknown) => round(mul(n0(v), f, 6), 2);
    return {
      id: s(r.id),
      companyId: s(r.company_id),
      version: Number(r.version ?? 1),
      shipmentId: (r.shipment_id as string) ?? null,
      proformaInvoiceId: (r.proforma_invoice_id as string) ?? null,
      commercialInvoiceId: (r.commercial_invoice_id as string) ?? null,
      orderId: (r.order_id as string) ?? null,
      lotNo: r.lot_no == null ? null : Number(r.lot_no),
      invoiceId: (r.invoice_id as string) ?? null,
      chargeHeadId: (r.charge_head_id as string) ?? null,
      headCode: (r.head_code as string) ?? null,
      label: s(r.label),
      category: s(r.category) || OTHER_CHARGE_CATEGORY,
      qty: n0(r.qty),
      rate: n0(r.rate),
      planned: rpt(r.planned),
      actual: r.actual == null ? null : rpt(r.actual),
      gst: rpt(r.gst),
      gstClaimable: r.gst_claimable !== false,
      amountInr: round(n0(r.amount_inr), 2),
      amount: rpt(r.amount_inr),
      status: s(r.status) || 'ESTIMATE',
      vendorId: (r.vendor_id as string) ?? null,
      vendor: (r.vendor as string) ?? null,
      vendorName: (r.vendor_name as string) ?? null,
      billNo: (r.bill_no as string) ?? null,
      billDate: dateOf(r.bill_date),
      paidDate: dateOf(r.paid_date),
      note: (r.note as string) ?? null,
      fcCurrency: (r.fc_currency as string) ?? null,
      fcAmount: (r.fc_amount as string) ?? null,
      fxRate: (r.fx_rate as string) ?? null,
      files: Array.isArray(r.files) ? (r.files as ChargeFile[]) : [],
      createdAt: r.created_at == null ? null : new Date(r.created_at as string).toISOString(),
    };
  });
}

/** Build the tree. `companyId` narrows it to one company (Directors filter); RLS already does it for Sales. */
export async function buildCostTree(run: Run, ccy: MisCurrency, companyId?: string | null): Promise<CostTree> {
  const onlyCo = (alias: string) => (companyId ? sql`and ${sql.raw(alias)}.company_id = ${companyId}` : sql``);

  const orderRows = await run(sql`
    select pi.id, pi.company_id, coalesce(comp.name, '-') as company, pi.document_number, pi.document_date, pi.status,
           pi.buyer_po_ref, coalesce(cust.name, nullif(pi.buyer_id_text, ''), '-') as buyer,
           coalesce(pi.total_quantity_mt, 0)::text as mt, coalesce(pi.grand_total, 0)::text as value_fc,
           coalesce(cur.code, '') as currency, round(coalesce(pi.grand_total, 0) * coalesce(${fx('pi', ccy)}, 0), 2)::text as value_rpt
      from proforma_invoices pi
      left join companies comp on comp.id = pi.company_id
      left join customers cust on cust.id = pi.buyer_id
      left join currencies cur on cur.id = pi.currency_id
     where pi.deleted_at is null ${onlyCo('pi')}
     order by pi.document_date desc nulls last, pi.document_number desc`);
  const lotRows = await run(sql`
    select s.id, s.company_id, s.proforma_invoice_id, s.lot_no, s.status, s.market, coalesce(s.quantity_mt, 0)::text as mt,
           coalesce(s.container_count, 0) as containers, s.target_ship_date, s.commercial_invoice_id
      from shipments s
     where s.deleted_at is null and s.status <> 'CANCELLED' ${onlyCo('s')}
     order by s.lot_no`);
  const invoiceRows = await run(sql`
    select ci.id, ci.company_id, coalesce(comp.name, '-') as company, ci.document_number, ci.document_date,
           coalesce(ci.total_quantity_mt, 0)::text as mt, coalesce(ci.no_of_containers, 0) as containers,
           coalesce(ci.invoice_total, 0)::text as value_fc, coalesce(cur.code, '') as currency,
           round(coalesce(ci.invoice_total, 0) * coalesce(${fx('ci', ccy)}, 0), 2)::text as value_rpt,
           coalesce(cust.name, nullif(ci.buyer_id_text, ''), '-') as buyer, ci.buyer_po_ref, pi.id as order_id
      from commercial_invoices ci
      left join companies comp on comp.id = ci.company_id
      left join currencies cur on cur.id = ci.currency_id
      left join customers cust on cust.id = ci.buyer_id
      left join lateral ${orderOfInvoiceSql('ci')} pi on true
     where ci.deleted_at is null and ci.status <> 'CANCELLED' ${onlyCo('ci')}
     order by ci.document_date desc nulls last, ci.document_number desc`);
  const charges = await queryCharges(run, ccy, companyId ? sql`c.company_id = ${companyId}` : sql`true`);
  const sortCharges = (list: ChargeView[]) => list.sort((a, b) => chargeCategoryOrder(a.category) - chargeCategoryOrder(b.category));

  // ---- invoices
  const invRef = (r: Row): InvoiceRef => ({
    id: s(r.id),
    number: s(r.document_number),
    date: dateOf(r.document_date),
    currency: s(r.currency),
    valueFc: round(n0(r.value_fc), 2),
    value: round(n0(r.value_rpt), 2),
    mt: round(n0(r.mt), 3),
    containers: Number(r.containers ?? 0),
  });
  const invById = new Map(invoiceRows.map((r) => [s(r.id), r]));
  const lotsByInvoice = new Map<string, Row[]>();
  for (const l of lotRows) if (l.commercial_invoice_id) lotsByInvoice.set(s(l.commercial_invoice_id), [...(lotsByInvoice.get(s(l.commercial_invoice_id)) ?? []), l]);

  const used = new Set<string>();
  const take = (pred: (c: ChargeView) => boolean) => {
    const out = charges.filter((c) => !used.has(c.id) && pred(c));
    for (const c of out) used.add(c.id);
    return sortCharges(out);
  };

  const invoiceNode = (r: Row): InvoiceNode => {
    const id = s(r.id);
    const list = take((c) => c.shipmentId == null && c.invoiceId === id);
    const totals = totalsOf(list);
    const ref = invRef(r);
    return {
      kind: 'invoice',
      ...ref,
      ...measures(totals, ref.mt, ref.containers, ref.value),
      companyId: s(r.company_id),
      company: s(r.company),
      buyer: s(r.buyer),
      buyerPoRef: (r.buyer_po_ref as string) ?? null,
      orderId: (r.order_id as string) ?? null,
      charges: list,
      totals,
    };
  };

  // ---- orders → lots → invoices
  const placedInvoices = new Set<string>();
  const orders: OrderNode[] = [];
  for (const o of orderRows) {
    const oid = s(o.id);
    const lots: LotNode[] = lotRows
      .filter((l) => s(l.proforma_invoice_id) === oid)
      .map((l) => {
        const lid = s(l.id);
        const invId = l.commercial_invoice_id ? s(l.commercial_invoice_id) : null;
        const inv = invId ? invById.get(invId) : undefined;
        // a lot's charges + charges booked straight on the invoice made for it (when that invoice is this
        // lot's alone — an invoice covering several lots is listed under the order on its own)
        const solo = invId != null && (lotsByInvoice.get(invId)?.length ?? 0) === 1;
        if (inv && solo) placedInvoices.add(invId as string);
        const list = take((c) => c.shipmentId === lid || (solo && c.shipmentId == null && c.invoiceId === invId));
        const totals = totalsOf(list);
        const ref = inv ? invRef(inv) : null;
        const mt = ref && cmp(ref.mt, 0) > 0 ? ref.mt : round(n0(l.mt), 3);
        const containers = ref && ref.containers > 0 ? ref.containers : Number(l.containers ?? 0);
        return {
          kind: 'lot' as const,
          id: lid,
          companyId: s(l.company_id),
          orderId: oid,
          lotNo: Number(l.lot_no),
          status: s(l.status),
          market: (l.market as string) ?? null,
          targetShipDate: dateOf(l.target_ship_date),
          invoice: ref,
          ...measures(totals, mt, containers, ref?.value ?? '0'),
          charges: list,
          totals,
        };
      });
    // invoices of this order with no lot of their own (an invoice shared by several lots also lands here)
    const invoices = invoiceRows
      .filter((r) => s(r.order_id) === oid && !placedInvoices.has(s(r.id)) && (lotsByInvoice.get(s(r.id))?.length ?? 0) !== 1)
      .map((r) => {
        placedInvoices.add(s(r.id));
        return invoiceNode(r);
      });
    const own = take((c) => c.shipmentId == null && c.commercialInvoiceId == null && c.orderId === oid);
    const all = [...own, ...lots.flatMap((l) => l.charges), ...invoices.flatMap((i) => i.charges)];
    const totals = totalsOf(all);
    const ownTotals = totalsOf(own);
    const invoiced = [...lots.flatMap((l) => (l.invoice ? [l.invoice] : [])), ...invoices];
    const invoicedValue = add(invoiced.map((i) => i.value), 2);
    const invoicedMt = add(invoiced.map((i) => i.mt), 3);
    const hasInvoices = invoiced.length > 0;
    const orderValue = round(n0(o.value_rpt), 2);
    const node: OrderNode = {
      kind: 'order',
      id: oid,
      companyId: s(o.company_id),
      company: s(o.company),
      number: s(o.document_number),
      date: dateOf(o.document_date),
      status: s(o.status),
      buyer: s(o.buyer),
      buyerPoRef: (o.buyer_po_ref as string) ?? null,
      currency: s(o.currency),
      orderMt: round(n0(o.mt), 3),
      orderValueFc: round(n0(o.value_fc), 2),
      orderValue,
      ...measures(
        totals,
        hasInvoices ? invoicedMt : n0(o.mt),
        lots.reduce((t, l) => t + l.containers, 0) + invoices.reduce((t, i) => t + i.containers, 0),
        hasInvoices ? invoicedValue : orderValue,
      ),
      charges: own,
      ownTotals,
      lots,
      invoices,
      totals,
    };
    // a cancelled order is shown only while something still hangs off it
    if (node.status === 'CANCELLED' && totals.count === 0 && lots.length === 0 && invoices.length === 0) continue;
    orders.push(node);
  }
  const looseInvoices = invoiceRows.filter((r) => !placedInvoices.has(s(r.id))).map(invoiceNode);
  // anything still unplaced (e.g. a charge on a lot whose order was deleted) is kept visible on its invoice-less bucket
  const stray = charges.filter((c) => !used.has(c.id));
  if (stray.length) {
    const totals = totalsOf(stray);
    looseInvoices.push({
      kind: 'invoice',
      id: 'unassigned',
      number: 'Not linked',
      date: null,
      currency: '',
      valueFc: '0',
      ...measures(totals, '0', 0, '0'),
      companyId: stray[0].companyId,
      company: '',
      buyer: '',
      buyerPoRef: null,
      orderId: null,
      charges: sortCharges(stray),
      totals,
    });
  }

  // ---- grand totals & breakdowns
  const totals = totalsOf(charges);
  const allInvoices = invoiceRows.map(invRef);
  const value = add(allInvoices.map((i) => i.value), 2);
  const mt = add(allInvoices.map((i) => i.mt), 3);
  const grand = measures(totals, mt, 0, value);
  const cat = new Map<string, { cost: string; count: number }>();
  const head = new Map<string, { label: string; category: string; cost: string; count: number }>();
  for (const c of charges) {
    const a = cat.get(c.category) ?? { cost: '0', count: 0 };
    cat.set(c.category, { cost: add([a.cost, c.amount], 2), count: a.count + 1 });
    const key = `${c.category}|${(c.chargeHeadId ?? c.label).toLowerCase()}`;
    const h = head.get(key) ?? { label: c.label, category: c.category, cost: '0', count: 0 };
    head.set(key, { ...h, cost: add([h.cost, c.amount], 2), count: h.count + 1 });
  }
  return {
    currency: ccy,
    orders,
    looseInvoices,
    totals: { ...totals, mt: grand.mt, value: grand.value, costPerMt: grand.costPerMt, costPct: grand.costPct, margin: grand.margin },
    byCategory: [...cat.entries()].map(([category, v]) => ({ category, ...v })).sort((a, b) => cmp(b.cost, a.cost)),
    byHead: [...head.values()].sort((a, b) => cmp(b.cost, a.cost)).slice(0, 15),
  };
}
