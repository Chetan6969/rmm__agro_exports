/**
 * The cost tree as one expandable table: order (PO) → lots (with the invoice made for each) → invoices
 * not yet tied to a lot → invoices without an order. Every row shows MT, containers, invoice value,
 * charges, cost, cost / MT and cost % (the tentative costing); expanding a row lists its charges grouped
 * by category. Used by Sales → Expenses (with "+ Add charge") and Directors → Shipment costing (read-only).
 */
import { chargeCategoryOrder, chargeStatusLabel, formatAmount } from '@rmm/shared';
import { ChevronDown, ChevronRight, FileWarning, Paperclip, Plus } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ChargeTarget, ChargeView, CostTree, InvoiceNode, LotNode, Measures, OrderNode, Totals } from './types';

type Ccy = 'INR' | 'USD';
const sym = (c: Ccy) => (c === 'USD' ? '$' : '₹');
export const fmtMoney = (v: string | null | undefined, c: Ccy) => (v == null || v === '' ? '—' : `${sym(c)} ${formatAmount(v, c === 'USD' ? 2 : 0)}`);
const fmtMt = (v: string) => (Number(v) ? formatAmount(v, 3).replace(/\.?0+$/, '') : '—');
const dmy = (v: string | null) => (v ? new Date(`${v}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '');

export function StatusBadge({ status }: { status: string }) {
  const tone = status === 'PAID' ? 'bg-emerald-50 text-emerald-700' : status === 'BILLED' ? 'bg-sky-50 text-sky-700' : 'bg-amber-50 text-amber-700';
  return <span className={`inline-block rounded px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap ${tone}`}>{chargeStatusLabel(status)}</span>;
}

const has = (s: string, needle: string) => s.toLowerCase().includes(needle);
const chargeHit = (c: ChargeView, n: string) => has(`${c.label} ${c.category} ${c.vendor ?? ''} ${c.billNo ?? ''} ${c.note ?? ''}`, n);

interface Props {
  tree: CostTree;
  search: string;
  showCompany?: boolean;
  onAdd?: (t: ChargeTarget) => void;
  onOpenCharge: (c: ChargeView) => void;
  /** Open this lot (and its order) and scroll to it — e.g. arriving from the Orders lot editor. */
  focusLotId?: string | null;
  /** Open this invoice (or the lot it was made for) and scroll to it — e.g. from the invoice page. */
  focusInvoiceId?: string | null;
}

export function CostTreeView({ tree, search, showCompany, onAdd, onOpenCharge, focusLotId, focusInvoiceId }: Props) {
  const ccy = tree.currency;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (k: string) => setOpen((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  useEffect(() => {
    if (!focusLotId) return;
    const o = tree.orders.find((x) => x.lots.some((l) => l.id === focusLotId));
    if (!o) return;
    setOpen((s) => new Set([...s, `o:${o.id}`, `l:${focusLotId}`]));
    setTimeout(() => document.getElementById(`lot-${focusLotId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
  }, [focusLotId, tree.orders]);
  useEffect(() => {
    if (!focusInvoiceId) return;
    const scroll = (el: string) => setTimeout(() => document.getElementById(el)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 150);
    for (const o of tree.orders) {
      const lot = o.lots.find((l) => l.invoice?.id === focusInvoiceId);
      if (lot) {
        setOpen((s) => new Set([...s, `o:${o.id}`, `l:${lot.id}`]));
        return void scroll(`lot-${lot.id}`);
      }
      if (o.invoices.some((i) => i.id === focusInvoiceId)) {
        setOpen((s) => new Set([...s, `o:${o.id}`, `i:${focusInvoiceId}`]));
        return void scroll(`inv-${focusInvoiceId}`);
      }
    }
    setOpen((s) => new Set([...s, `i:${focusInvoiceId}`]));
    scroll(`inv-${focusInvoiceId}`);
  }, [focusInvoiceId, tree.orders]);

  // ---- search: keep an order when it, or anything under it, matches; open what matched
  const needle = search.trim().toLowerCase();
  const { orders, loose, autoOpen } = useMemo(() => {
    const auto = new Set<string>();
    if (!needle) return { orders: tree.orders, loose: tree.looseInvoices, autoOpen: auto };
    const lotHit = (l: LotNode) => has(`lot ${l.lotNo} ${l.invoice?.number ?? ''}`, needle);
    const invHit = (i: InvoiceNode) => has(`${i.number} ${i.buyer} ${i.buyerPoRef ?? ''} ${i.company}`, needle);
    const orders = tree.orders.filter((o) => {
      const self = has(`${o.number} ${o.buyer} ${o.buyerPoRef ?? ''} ${o.company}`, needle);
      let any = self;
      if (o.charges.some((c) => chargeHit(c, needle))) { auto.add(`o:${o.id}`); auto.add(`oc:${o.id}`); any = true; }
      for (const l of o.lots) {
        const ch = l.charges.some((c) => chargeHit(c, needle));
        if (lotHit(l) || ch) { auto.add(`o:${o.id}`); any = true; }
        if (ch) auto.add(`l:${l.id}`);
      }
      for (const i of o.invoices) {
        const ch = i.charges.some((c) => chargeHit(c, needle));
        if (invHit(i) || ch) { auto.add(`o:${o.id}`); any = true; }
        if (ch) auto.add(`i:${i.id}`);
      }
      return any;
    });
    const loose = tree.looseInvoices.filter((i) => {
      const ch = i.charges.some((c) => chargeHit(c, needle));
      if (ch) auto.add(`i:${i.id}`);
      return ch || invHit(i);
    });
    return { orders, loose, autoOpen: auto };
  }, [tree, needle]);
  // a search opens what matched; a click flips a row relative to that
  const isOpen = (k: string) => open.has(k) !== autoOpen.has(k);

  const cols = showCompany ? 11 : 10;
  const nameCell = (depth: number, k: string | null, expandable: boolean, body: ReactNode) => (
    <td className="py-2 pr-2">
      <div className="flex items-center gap-1.5" style={{ paddingLeft: depth * 18 }}>
        {expandable && k ? (
          <button type="button" onClick={() => toggle(k)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={isOpen(k) ? 'Collapse' : 'Expand'} aria-expanded={isOpen(k)}>
            {isOpen(k) ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          </button>
        ) : (
          <span className="inline-block w-[18px]" />
        )}
        <div className="min-w-0">{body}</div>
      </div>
    </td>
  );
  const numbers = (m: Measures, t: Totals, company?: string) => (
    <>
      {showCompany && <td className="py-2 pr-2 text-[11.5px] text-slate-500">{company ?? ''}</td>}
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{fmtMt(m.mt)}</td>
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{m.containers || '—'}</td>
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{Number(m.value) ? fmtMoney(m.value, ccy) : '—'}</td>
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{t.count || '—'}</td>
      <td className="py-2 pr-2 text-right font-semibold whitespace-nowrap tabular-nums">
        {t.count ? fmtMoney(t.cost, ccy) : '—'}
        {m.tentative && <span className="ml-1 rounded bg-amber-50 px-1 text-[10px] font-medium text-amber-700" title={`${t.estimateOnly} line(s) still on an estimate`}>tentative</span>}
      </td>
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{t.count && m.costPerMt ? fmtMoney(m.costPerMt, ccy) : '—'}</td>
      <td className="py-2 pr-2 text-right whitespace-nowrap tabular-nums">{t.count && m.costPct ? `${m.costPct}%` : '—'}</td>
    </>
  );
  const addBtn = (t: ChargeTarget, label = 'Add charge') =>
    onAdd ? (
      <button type="button" onClick={() => onAdd(t)} className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-brand-700 hover:bg-brand-50" title={label}>
        <Plus className="size-3" /> Add
      </button>
    ) : null;

  const chargesRow = (list: ChargeView[], depth: number) => (
    <tr>
      <td colSpan={cols} className="bg-slate-50/60 px-2 pt-1 pb-2">
        <div style={{ paddingLeft: depth * 18 + 22 }}>
          <ChargeTable list={list} ccy={ccy} onOpen={onOpenCharge} highlight={needle} />
        </div>
      </td>
    </tr>
  );

  const lotRow = (o: OrderNode, l: LotNode) => {
    const k = `l:${l.id}`;
    return (
      <Fragment key={l.id}>
        <tr id={`lot-${l.id}`} className="border-t border-slate-100 hover:bg-slate-50/70">
          {nameCell(1, k, l.charges.length > 0, (
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-slate-700">Lot {l.lotNo}</span>
              {l.invoice ? <span className="text-[12px] text-slate-600">{l.invoice.number}</span> : <span className="text-[11.5px] text-slate-400">no invoice yet</span>}
              {l.market && <span className="text-[10.5px] text-slate-400">{l.market === 'EU' ? 'EU' : 'Gulf'}</span>}
              {l.targetShipDate && <span className="text-[10.5px] text-slate-400">ship {dmy(l.targetShipDate)}</span>}
            </div>
          ))}
          {numbers(l, l.totals)}
          <td className="py-2 text-right">{addBtn({ orderId: o.id, shipmentId: l.id, invoiceId: l.invoice?.id ?? null }, `Add a charge to Lot ${l.lotNo}`)}</td>
        </tr>
        {isOpen(k) && l.charges.length > 0 && chargesRow(l.charges, 1)}
      </Fragment>
    );
  };
  const invoiceRow = (i: InvoiceNode, depth: number, orderId: string | null, note?: string) => {
    const k = `i:${i.id}`;
    return (
      <Fragment key={i.id}>
        <tr id={`inv-${i.id}`} className="border-t border-slate-100 hover:bg-slate-50/70">
          {nameCell(depth, k, i.charges.length > 0, (
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-slate-700">{i.number}</span>
              {i.date && <span className="text-[11px] text-slate-400">{dmy(i.date)}</span>}
              {depth === 0 && <span className="text-[11.5px] text-slate-500">{i.buyer}</span>}
              {note && <span className="text-[10.5px] text-slate-400">{note}</span>}
            </div>
          ))}
          {numbers(i, i.totals, depth === 0 ? i.company : undefined)}
          <td className="py-2 text-right">{i.id !== 'unassigned' && addBtn({ orderId, invoiceId: i.id }, `Add a charge to ${i.number}`)}</td>
        </tr>
        {isOpen(k) && i.charges.length > 0 && chargesRow(i.charges, depth)}
      </Fragment>
    );
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
      <table className="w-full min-w-[920px] text-[12.5px]">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50 text-left text-[10.5px] font-semibold tracking-wide text-slate-500 uppercase">
            <th className="py-2 pr-2 pl-3">Order → lot → invoice</th>
            {showCompany && <th className="py-2 pr-2">Company</th>}
            <th className="py-2 pr-2 text-right">MT</th>
            <th className="py-2 pr-2 text-right">Cntrs</th>
            <th className="py-2 pr-2 text-right">Invoice value</th>
            <th className="py-2 pr-2 text-right">Charges</th>
            <th className="py-2 pr-2 text-right">Cost</th>
            <th className="py-2 pr-2 text-right">Cost / MT</th>
            <th className="py-2 pr-2 text-right">Cost %</th>
            <th className="w-16 py-2" />
          </tr>
        </thead>
        <tbody>
          {orders.length === 0 && loose.length === 0 && (
            <tr>
              <td colSpan={cols} className="py-10 text-center text-[12.5px] text-slate-400">
                {needle ? `Nothing matches “${search}”.` : 'No orders or invoices yet.'}
              </td>
            </tr>
          )}
          {orders.map((o) => {
            const k = `o:${o.id}`;
            const kc = `oc:${o.id}`;
            return (
              <Fragment key={o.id}>
                <tr className="border-t border-slate-200 bg-white hover:bg-slate-50/70">
                  {nameCell(0, k, o.lots.length + o.invoices.length + o.charges.length > 0, (
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-semibold text-slate-800">{o.number}</span>
                      <span className="text-[12px] text-slate-600">{o.buyer}</span>
                      {o.buyerPoRef && <span className="text-[11px] text-slate-400">PO {o.buyerPoRef}</span>}
                      <span className="text-[10.5px] text-slate-400">
                        {fmtMt(o.orderMt)} MT ordered · {o.lots.length} lot{o.lots.length === 1 ? '' : 's'}
                      </span>
                      {o.status !== 'CONFIRMED' && <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-500">{o.status.toLowerCase()}</span>}
                    </div>
                  ))}
                  {numbers(o, o.totals, o.company)}
                  <td className="py-2 text-right">{addBtn({ orderId: o.id }, `Add a charge to the whole order ${o.number}`)}</td>
                </tr>
                {isOpen(k) && (
                  <>
                    {o.charges.length > 0 && (
                      <>
                        <tr className="border-t border-slate-100 hover:bg-slate-50/70">
                          {nameCell(1, kc, true, <span className="font-medium text-slate-600">Whole-order charges</span>)}
                          {numbers({ ...o, mt: '0', containers: 0, value: '0', costPerMt: null, costPct: null, tentative: o.ownTotals.estimateOnly > 0 }, o.ownTotals)}
                          <td />
                        </tr>
                        {isOpen(kc) && chargesRow(o.charges, 1)}
                      </>
                    )}
                    {o.lots.map((l) => lotRow(o, l))}
                    {o.invoices.map((i) => invoiceRow(i, 1, o.id, 'not tied to a lot'))}
                  </>
                )}
              </Fragment>
            );
          })}
          {loose.length > 0 && (
            <>
              <tr className="border-t-2 border-slate-200 bg-slate-50">
                <td colSpan={cols} className="py-1.5 pl-3 text-[10.5px] font-semibold tracking-wide text-slate-500 uppercase">
                  Invoices without an order ({loose.length})
                </td>
              </tr>
              {loose.map((i) => invoiceRow(i, 0, null))}
            </>
          )}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold text-slate-800">
            <td className="py-2 pr-2 pl-3">Total</td>
            {numbers({ ...tree.totals, containers: 0, costPerContainer: null, tentative: tree.totals.estimateOnly > 0 }, tree.totals)}
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Charges of one node, grouped by category (each group folds), newest structure first. */
export function ChargeTable({ list, ccy, onOpen, highlight }: { list: ChargeView[]; ccy: Ccy; onOpen: (c: ChargeView) => void; highlight?: string }) {
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const groups = useMemo(() => {
    const m = new Map<string, ChargeView[]>();
    for (const c of list) m.set(c.category, [...(m.get(c.category) ?? []), c]);
    return [...m.entries()].sort((a, b) => chargeCategoryOrder(a[0]) - chargeCategoryOrder(b[0]));
  }, [list]);
  return (
    <table className="w-full text-[12px]">
      <thead>
        <tr className="text-left text-[10px] tracking-wide text-slate-400 uppercase">
          <th className="py-1 pr-2">Charge</th>
          <th className="py-1 pr-2">Vendor · bill</th>
          <th className="py-1 pr-2">Status</th>
          <th className="py-1 pr-2 text-right">Estimate</th>
          <th className="py-1 pr-2 text-right">Bill</th>
          <th className="py-1 pr-2 text-right">GST</th>
          <th className="py-1 pr-2 text-right">Cost</th>
          <th className="w-8 py-1" />
        </tr>
      </thead>
      <tbody>
        {groups.map(([cat, rows]) => {
          const shut = closed.has(cat);
          const sub = rows.reduce((t, c) => t + Number(c.amount), 0);
          return (
            <Fragment key={cat}>
              <tr className="border-t border-slate-200">
                <td colSpan={8} className="py-1">
                  <button
                    type="button"
                    onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(cat)) n.delete(cat); else n.add(cat); return n; })}
                    className="flex w-full items-center gap-1 text-left text-[11px] font-semibold text-slate-600"
                  >
                    {shut ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
                    {cat}
                    <span className="ml-auto font-medium text-slate-500 tabular-nums">
                      {rows.length} · {fmtMoney(String(Math.round(sub * 100) / 100), ccy)}
                    </span>
                  </button>
                </td>
              </tr>
              {!shut &&
                rows.map((c) => {
                  const hit = !!highlight && chargeHit(c, highlight);
                  return (
                    <tr key={c.id} onClick={() => onOpen(c)} className={`cursor-pointer border-t border-slate-100 hover:bg-white ${hit ? 'bg-yellow-50' : ''}`}>
                      <td className="py-1 pr-2 pl-4 text-slate-700">{c.label}</td>
                      <td className="py-1 pr-2 text-slate-500">
                        {[c.vendor, c.billNo ? `#${c.billNo}` : null, c.billDate ? dmy(c.billDate) : null].filter(Boolean).join(' · ') || '—'}
                      </td>
                      <td className="py-1 pr-2"><StatusBadge status={c.status} /></td>
                      <td className="py-1 pr-2 text-right tabular-nums text-slate-500">{Number(c.planned) ? fmtMoney(c.planned, ccy) : '—'}</td>
                      <td className="py-1 pr-2 text-right tabular-nums">{c.actual != null ? fmtMoney(c.actual, ccy) : '—'}</td>
                      <td className="py-1 pr-2 text-right tabular-nums text-slate-500" title={c.gstClaimable ? 'GST claimable (not in cost)' : 'GST added to cost'}>
                        {Number(c.gst) ? `${fmtMoney(c.gst, ccy)}${c.gstClaimable ? '' : ' +'}` : '—'}
                      </td>
                      <td className="py-1 pr-2 text-right font-medium tabular-nums">{fmtMoney(c.amount, ccy)}</td>
                      <td className="py-1 text-right">
                        {c.files.length ? (
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-slate-500" title={`${c.files.length} bill(s)`}>
                            <Paperclip className="size-3" />
                            {c.files.length}
                          </span>
                        ) : c.status !== 'ESTIMATE' ? (
                          <span title="Bill not uploaded"><FileWarning className="size-3.5 text-amber-500" /></span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
