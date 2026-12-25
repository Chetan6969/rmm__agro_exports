/**
 * Slide-over detail drawer for the Directors board. Everything on the board is clickable: a KPI, a
 * chart slice/bar, or any table row opens this drawer with the full picture — a single export
 * invoice (journey + product lines + expected schedule + money received), a single order, or a
 * drill-down list (whose rows open their own invoice/order). The drawer keeps a back-stack so you
 * can go list → invoice → back without losing your place. It never leaves the board.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowLeft, X } from 'lucide-react';
import { api } from '../../lib/api';
import { num } from '../../components/mis';
import { ErrorBox, Spinner } from '../../components/ui';

export type Ccy = 'USD' | 'INR';
export type View =
  | { kind: 'invoice'; id: string; title: string }
  | { kind: 'order'; id: string; title: string }
  | { kind: 'list'; title: string; subtitle?: string; rowKind: 'invoices' | 'orders' | 'lots'; rows?: Record<string, unknown>[]; source?: { type: 'pipeline' | 'product'; key: string } };

const txt = (v: unknown) => { const s = v == null ? '' : String(v); return s.trim() === '' ? '—' : s; };
const date = (v: unknown) => (v ? new Date(`${String(v)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
const amt = (v: unknown, ccy?: unknown) => (v == null || String(v).trim() === '' ? '—' : `${ccy ? `${String(ccy)} ` : ''}${num(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const mt = (v: unknown) => `${num(v).toLocaleString('en-IN', { maximumFractionDigits: 3 })} MT`;

/** A labelled value in the header grid. */
function Field({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  return (
    <div>
      <div className="text-[10.5px] font-medium tracking-wide text-slate-400 uppercase">{label}</div>
      <div className={`mt-0.5 text-[13px] ${strong ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>{value}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-[12px] font-semibold tracking-wide text-slate-500 uppercase">{title}</h3>
      {children}
    </div>
  );
}

function MiniTable({ head, rows, empty }: { head: string[]; rows: (React.ReactNode[])[]; empty: string }) {
  if (!rows.length) return <p className="rounded border border-dashed border-slate-200 py-3 text-center text-[12px] text-slate-400">{empty}</p>;
  return (
    <div className="overflow-hidden rounded border border-slate-100">
      <table className="w-full text-[12px]">
        <thead className="bg-slate-50 text-left text-[11px] text-slate-500">
          <tr>{head.map((h, i) => <th key={i} className={`px-2.5 py-1.5 font-medium ${i > 0 ? 'text-right' : ''}`}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-slate-100">
              {r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${j > 0 ? 'text-right tabular-nums' : ''}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface InvoiceData {
  header: Record<string, unknown>;
  lines: Record<string, unknown>[];
  schedule: Record<string, unknown>[];
  payments: Record<string, unknown>[];
  costs: { lines: Record<string, unknown>[]; total_inr: string; value_inr: string };
}

function InvoiceDetail({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['directors', 'invoice', id], queryFn: () => api.get<InvoiceData>(`/directors/invoice/${id}`) });
  if (q.isLoading) return <Spinner label="Loading…" />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const h = d.header;
  const ccy = h.currency;
  const paid = d.payments.reduce((s, p) => s + num(p.amount), 0);
  const outstanding = num(h.invoice_amount) - paid;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Field label="Export invoice" value={txt(h.invoice_number)} strong />
        <Field label="Date" value={date(h.invoice_date)} />
        <Field label="Status" value={txt(h.status)} />
        <Field label="Company" value={txt(h.company)} />
        <Field label="Buyer" value={txt(h.buyer)} />
        <Field label="PO number" value={txt(h.buyer_po_ref)} />
        <Field label="Amount" value={amt(h.invoice_amount, ccy)} strong />
        <Field label="Received" value={<span className="text-emerald-600">{amt(paid, ccy)}</span>} />
        <Field label="Outstanding" value={<span className={outstanding > 0.005 ? 'text-rose-600' : 'text-slate-500'}>{amt(outstanding, ccy)}</span>} strong />
        <Field label="Quantity" value={mt(h.quantity_mt)} />
        <Field label="Containers" value={txt(h.container_count)} />
        <Field label="LC no." value={txt(h.lc_number)} />
      </div>

      <Section title="Shipment journey">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
          <Field label="From" value={txt(h.origin)} />
          <Field label="Destination" value={txt(h.destination)} />
          <Field label="Vessel" value={txt(h.vessel)} />
          <Field label="Shipping bill" value={h.sb_number ? `${txt(h.sb_number)} · ${date(h.sb_date)}` : date(h.sb_date)} />
          <Field label="EGM" value={txt(h.egm_no)} />
          <Field label="BL" value={h.bl_number ? `${txt(h.bl_number)} · ${date(h.bl_date)}` : date(h.bl_date)} />
          <Field label="Factory dispatch" value={date(h.factory_dispatch_date)} />
          <Field label="LEO" value={date(h.leo_date)} />
          <Field label="Doc dispatch" value={date(h.doc_dispatch_date)} />
          <Field label="Payment due" value={date(h.payment_due_date)} />
          <Field label="DHL / courier" value={txt(h.dhl_details)} />
        </div>
      </Section>

      <Section title={`Products (${d.lines.length})`}>
        <MiniTable
          head={['Product', 'Qty (MT)', `Rate (${txt(ccy)})`, `Amount (${txt(ccy)})`]}
          empty="No line items"
          rows={d.lines.map((l) => [<span>{txt(l.product)}{l.packing ? <span className="block text-[11px] text-slate-400">{txt(l.packing)}</span> : null}</span>, num(l.quantity_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 }), amt(l.rate_per_mt), amt(l.amount)])}
        />
      </Section>

      <div className="grid gap-5 sm:grid-cols-2">
        <Section title="Expected payment schedule">
          <MiniTable head={['Due', `Amount (${txt(ccy)})`]} empty="No schedule set" rows={d.schedule.map((s) => [date(s.due_date), amt(s.amount)])} />
        </Section>
        <Section title="Money received">
          <MiniTable
            head={['Date', 'Mode / ref', `Amount (${txt(ccy)})`]}
            empty="Nothing received yet"
            rows={d.payments.map((p) => [date(p.date), txt(p.mode || p.reference), amt(p.amount)])}
          />
        </Section>
      </div>

      <Section title="Charges & margin">
        <MiniTable
          head={['Charge', 'Vendor · bill', 'Estimate (₹)', 'Bill (₹)', 'Cost (₹)']}
          empty="No charges booked on this invoice or its lot yet"
          rows={d.costs.lines.map((c) => [
            <span>{txt(c.label)}{c.category ? <span className="ml-1 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-500">{txt(c.category)}</span> : null}</span>,
            <span className="text-slate-500">{[c.vendor_name, c.bill_no ? `#${String(c.bill_no)}` : null].filter(Boolean).map(String).join(' · ') || '—'}</span>,
            amt(c.planned),
            c.actual == null || String(c.actual).trim() === '' ? '—' : amt(c.actual),
            amt(c.amount),
          ])}
        />
        {(() => {
          const value = num(d.costs.value_inr);
          const cost = num(d.costs.total_inr);
          const margin = value - cost;
          return (
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              <div className="rounded border border-slate-100 p-2"><div className="text-[10.5px] text-slate-400 uppercase">Value (₹)</div><div className="text-[13px] font-semibold text-slate-800">{amt(value)}</div></div>
              <div className="rounded border border-slate-100 p-2"><div className="text-[10.5px] text-slate-400 uppercase">Cost (₹)</div><div className="text-[13px] font-semibold text-amber-700">{amt(cost)}</div></div>
              <div className="rounded border border-slate-100 p-2"><div className="text-[10.5px] text-slate-400 uppercase">Margin (₹)</div><div className={`text-[13px] font-semibold ${margin >= 0 ? 'text-emerald-700' : 'text-rose-600'}`}>{amt(margin)}</div></div>
            </div>
          );
        })()}
        <p className="mt-1 text-[11px] text-slate-400">
          Charges in ₹ as booked in Sales → Expenses (on this invoice or its lot); cost = the bill if in, else the estimate (+ GST when it can’t be claimed). Value is this invoice in ₹. Goods / procurement cost is not included.{' '}
          <Link to="/directors/costing" className="font-medium text-brand-700 hover:underline">Shipment costing →</Link>
        </p>
      </Section>
    </div>
  );
}

interface OrderData {
  header: Record<string, unknown>;
  lines: Record<string, unknown>[];
  costs?: { byCategory: Record<string, unknown>[]; total_inr: string; count: number; on_estimate: number };
}

function OrderDetail({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['directors', 'order', id], queryFn: () => api.get<OrderData>(`/directors/order/${id}`) });
  if (q.isLoading) return <Spinner label="Loading…" />;
  if (q.error) return <ErrorBox error={q.error} />;
  const d = q.data!;
  const h = d.header;
  const ccy = h.currency;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
        <Field label="Order / PI" value={txt(h.number)} strong />
        <Field label="Date" value={date(h.date)} />
        <Field label="Status" value={txt(h.status)} />
        <Field label="Company" value={txt(h.company)} />
        <Field label="Buyer" value={txt(h.buyer)} />
        <Field label="PO number" value={txt(h.buyer_po_ref)} />
        <Field label="Value" value={amt(h.value, ccy)} strong />
        <Field label="Quantity" value={mt(h.quantity_mt)} />
      </div>
      <Section title={`Products (${d.lines.length})`}>
        <MiniTable
          head={['Product', 'Qty (MT)', `Rate (${txt(ccy)})`, `Amount (${txt(ccy)})`]}
          empty="No line items"
          rows={d.lines.map((l) => [<span>{txt(l.product)}{l.packing ? <span className="block text-[11px] text-slate-400">{txt(l.packing)}</span> : null}</span>, num(l.quantity_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 }), amt(l.rate_per_mt), amt(l.amount)])}
        />
      </Section>
      {d.costs && (
        <Section title={`Charges (${d.costs.count})`}>
          <MiniTable
            head={['Category', 'Charges', 'Cost (₹)']}
            empty="No charges booked on this order, its lots or invoices yet"
            rows={d.costs.byCategory.map((c) => [txt(c.category), txt(c.n), amt(c.amount)])}
          />
          {d.costs.count > 0 && (
            <div className="mt-2 flex items-center justify-between text-[12px]">
              <span className="font-semibold text-slate-700">
                Total ₹ {amt(d.costs.total_inr)}
                {d.costs.on_estimate ? <span className="ml-1 font-normal text-amber-600">(tentative — {d.costs.on_estimate} on estimate)</span> : null}
              </span>
              <Link to="/directors/costing" className="font-medium text-brand-700 hover:underline">Per lot & invoice → Shipment costing</Link>
            </div>
          )}
        </Section>
      )}
    </div>
  );
}

function DrillList({ view, onOpen }: { view: Extract<View, { kind: 'list' }>; onOpen: (v: View) => void }) {
  const src = view.source;
  const q = useQuery({
    queryKey: ['directors', 'drill', src?.type, src?.key],
    queryFn: () => api.get<{ kind: 'invoices' | 'lots'; rows: Record<string, unknown>[] }>(`/directors/drill?type=${src!.type}&key=${encodeURIComponent(src!.key)}`),
    enabled: !!src,
  });
  if (src && q.isLoading) return <Spinner label="Loading…" />;
  if (src && q.error) return <ErrorBox error={q.error} />;
  const rowKind = view.rowKind;
  const rows = src ? (q.data?.rows ?? []) : (view.rows ?? []);
  if (!rows.length) return <p className="py-10 text-center text-[13px] text-slate-400">Nothing here.</p>;

  if (rowKind === 'lots') {
    return (
      <MiniTable
        head={['Lot', 'Company', 'Target ship', 'MT', 'Cntrs', 'Invoice']}
        empty="No lots"
        rows={rows.map((r) => [txt(r.lot_no), txt(r.company), date(r.target_ship_date), num(r.quantity_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 }), txt(r.container_count), txt(r.invoice_number)])}
      />
    );
  }

  const isOrders = rowKind === 'orders';
  return (
    <div className="overflow-hidden rounded border border-slate-100">
      <table className="w-full text-[12px]">
        <thead className="bg-slate-50 text-left text-[11px] text-slate-500">
          <tr>
            <th className="px-2.5 py-1.5 font-medium">{isOrders ? 'Order' : 'Invoice'}</th>
            <th className="px-2.5 py-1.5 font-medium">Company</th>
            <th className="px-2.5 py-1.5 font-medium">Buyer</th>
            <th className="px-2.5 py-1.5 text-right font-medium">Qty (MT)</th>
            <th className="px-2.5 py-1.5 text-right font-medium">Amount</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={String(r.id ?? i)}
              onClick={() => r.id && onOpen(isOrders ? { kind: 'order', id: String(r.id), title: txt(r.number ?? r.invoice_number) } : { kind: 'invoice', id: String(r.id), title: txt(r.invoice_number ?? r.number) })}
              className={`border-t border-slate-100 ${r.id ? 'cursor-pointer hover:bg-slate-50' : ''}`}
            >
              <td className="px-2.5 py-1.5 font-medium text-brand-700">{txt(r.invoice_number ?? r.number)}</td>
              <td className="px-2.5 py-1.5">{txt(r.company)}</td>
              <td className="px-2.5 py-1.5">{txt(r.buyer)}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{num(r.quantity_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
              <td className="px-2.5 py-1.5 text-right tabular-nums">{amt(r.amount ?? r.pending ?? r.value, r.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DetailDrawer({ stack, onClose, onBack, onOpen }: { stack: View[]; onClose: () => void; onBack: () => void; onOpen: (v: View) => void }) {
  if (!stack.length) return null;
  const top = stack[stack.length - 1];
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px]" onClick={onClose} />
      <div className="relative z-10 flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
          {stack.length > 1 && (
            <button onClick={onBack} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back"><ArrowLeft className="size-4" /></button>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold text-slate-800">{top.title}</div>
            <div className="text-[11px] text-slate-400">{top.kind === 'invoice' ? 'Export invoice' : top.kind === 'order' ? 'Order' : top.subtitle ?? 'Drill-down'}</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close"><X className="size-4.5" /></button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {top.kind === 'invoice' ? <InvoiceDetail id={top.id} /> : top.kind === 'order' ? <OrderDetail id={top.id} /> : <DrillList view={top} onOpen={onOpen} />}
        </div>
      </div>
    </div>
  );
}
