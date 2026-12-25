/**
 * Add / edit one charge: which charge (searchable, by category), where it belongs (order → lot → invoice,
 * each picker fills the others), vendor, bill no./date, estimate (qty × rate), bill amount (or a bill in
 * USD × rate), GST with the "claim milega (ITC)" tick, status, note and the bills themselves. The cost
 * preview uses the same shared rule as the server.
 */
import { CHARGE_STATUSES, chargeCost, formatAmount, isDecimal, isInterestCharge, mul, round } from '@rmm/shared';
import { FileText, Info, Paperclip, Trash2, UploadCloud } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { FormRow, SidePanel } from '../../components/panel';
import { RefSelect } from '../../components/RefSelect';
import { Button, ErrorBox } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { ChargePicker, type PickedHead } from './ChargePicker';
import type { ChargeFile, ChargeTarget, ChargeView, CostTree, HeadsResponse, InvoiceRef } from './types';

const FC = ['USD', 'EUR', 'GBP', 'AED', 'SAR'];
const dec = (v: string) => v.trim() === '' || isDecimal(v.trim());
const money = (v: string) => (v.trim() && isDecimal(v.trim()) ? formatAmount(round(v.trim(), 2)) : '—');

interface Form {
  chargeHeadId: string | null;
  label: string;
  category: string | null;
  orderId: string;
  shipmentId: string;
  invoiceId: string;
  qty: string;
  rate: string;
  actualAmount: string;
  fcOn: boolean;
  fcCurrency: string;
  fcAmount: string;
  fxRate: string;
  gstAmount: string;
  gstClaimable: boolean;
  vendorId: string | null;
  vendorName: string;
  billNo: string;
  billDate: string;
  status: string;
  paidDate: string;
  note: string;
}

const today = () => new Date().toISOString().slice(0, 10);

export function ChargeForm({ tree, heads, target, charge, onClose, onSaved }: { tree: CostTree; heads?: HeadsResponse; target?: ChargeTarget; charge?: ChargeView; onClose: () => void; onSaved: (c: ChargeView) => void }) {
  // ---- pickers from the tree
  const orders = tree.orders;
  const lotsAll = useMemo(() => orders.flatMap((o) => o.lots), [orders]);
  const invoicesAll = useMemo(() => {
    const list: (InvoiceRef & { orderId: string | null; lotId: string | null })[] = [];
    for (const o of orders) {
      for (const l of o.lots) if (l.invoice) list.push({ ...l.invoice, orderId: o.id, lotId: l.id });
      for (const i of o.invoices) list.push({ ...i, orderId: o.id, lotId: null });
    }
    for (const i of tree.looseInvoices) if (i.id !== 'unassigned') list.push({ ...i, orderId: null, lotId: null });
    return list;
  }, [orders, tree.looseInvoices]);

  const startLot = charge?.shipmentId ?? target?.shipmentId ?? '';
  const lot0 = lotsAll.find((l) => l.id === startLot);
  const startInvoice = charge ? (charge.commercialInvoiceId ?? charge.invoiceId ?? '') : (target?.invoiceId ?? lot0?.invoice?.id ?? '');
  const startOrder = charge?.orderId ?? target?.orderId ?? lot0?.orderId ?? invoicesAll.find((i) => i.id === startInvoice)?.orderId ?? '';
  const head0 = heads?.categories.flatMap((g) => g.heads.map((h) => ({ ...h, category: g.category }))).find((h) => h.id === target?.headId);

  const [f, setF] = useState<Form>(() => ({
    chargeHeadId: charge?.chargeHeadId ?? head0?.id ?? null,
    label: charge?.label ?? head0?.name ?? '',
    category: charge?.category ?? head0?.category ?? null,
    orderId: startOrder ?? '',
    shipmentId: startLot,
    invoiceId: startInvoice,
    qty: charge?.qty ?? '1',
    rate: charge ? round(charge.rate, 2) : head0 ? round(head0.defaultAmount, 2) : '',
    actualAmount: charge?.fcCurrency ? '' : (charge?.actual ?? ''),
    fcOn: !!charge?.fcCurrency,
    fcCurrency: charge?.fcCurrency ?? 'USD',
    fcAmount: charge?.fcAmount ?? '',
    fxRate: charge?.fxRate ?? '',
    gstAmount: charge && charge.gst !== '0.00' ? charge.gst : '',
    gstClaimable: charge?.gstClaimable ?? true,
    vendorId: charge?.vendorId ?? null,
    vendorName: charge?.vendorId ? '' : (charge?.vendorName ?? ''),
    billNo: charge?.billNo ?? '',
    billDate: charge?.billDate ?? '',
    status: charge?.status ?? 'ESTIMATE',
    paidDate: charge?.paidDate ?? '',
    note: charge?.note ?? '',
  }));
  const set = (patch: Partial<Form>) => setF((v) => ({ ...v, ...patch }));
  const [files, setFiles] = useState<ChargeFile[]>(charge?.files ?? []);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const picker = useRef<HTMLInputElement>(null);

  const lots = f.orderId ? lotsAll.filter((l) => l.orderId === f.orderId) : [];
  const invoices = f.orderId ? invoicesAll.filter((i) => i.orderId === f.orderId) : invoicesAll.filter((i) => i.orderId == null);
  const selLot = lotsAll.find((l) => l.id === f.shipmentId);

  const pickOrder = (id: string) => setF((v) => ({ ...v, orderId: id, shipmentId: lotsAll.find((l) => l.id === v.shipmentId)?.orderId === id ? v.shipmentId : '', invoiceId: invoicesAll.find((i) => i.id === v.invoiceId)?.orderId === id ? v.invoiceId : '' }));
  const pickLot = (id: string) => {
    const l = lotsAll.find((x) => x.id === id);
    setF((v) => ({ ...v, shipmentId: id, orderId: l?.orderId ?? v.orderId, invoiceId: l?.invoice?.id ?? (l ? '' : v.invoiceId) }));
  };
  const pickInvoice = (id: string) => {
    const i = invoicesAll.find((x) => x.id === id);
    setF((v) => ({ ...v, invoiceId: id, orderId: i?.orderId ?? v.orderId, shipmentId: i?.lotId ?? (selLot && !selLot.invoice ? v.shipmentId : '') }));
  };
  const pickHead = (h: PickedHead) => {
    // quantity from the basis: containers / MT of where the charge sits
    const where = selLot ?? invoicesAll.find((i) => i.id === f.invoiceId);
    const qty = h.unit === 'Per 20ft container' ? String(where?.containers || 1) : h.unit === 'Per MT' ? round(where?.mt || '1', 3) : '1';
    set({ chargeHeadId: h.id, label: h.name, category: h.category, qty, rate: f.rate && f.chargeHeadId ? f.rate : round(h.defaultAmount, 2) });
  };

  // ---- live preview (same rule as the server)
  const planned = dec(f.qty) && dec(f.rate) ? round(mul(f.qty.trim() || '0', f.rate.trim() || '0', 2), 2) : '0';
  const fcActual = f.fcOn && f.fcAmount.trim() && f.fxRate.trim() && dec(f.fcAmount) && dec(f.fxRate) ? round(mul(f.fcAmount.trim(), f.fxRate.trim(), 6), 2) : null;
  const actual = f.fcOn ? fcActual : f.actualAmount.trim() && dec(f.actualAmount) ? round(f.actualAmount.trim(), 2) : null;
  const gst = f.gstAmount.trim() && dec(f.gstAmount) ? round(f.gstAmount.trim(), 2) : '0';
  const cost = chargeCost({ planned, actual, gst, gstClaimable: f.gstClaimable });

  const addFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading(true);
    try {
      for (const file of Array.from(list)) {
        const up = await api.upload<{ id: string; originalName: string; mimeType: string; sizeBytes: number }>('/files', file);
        const meta: ChargeFile = { id: up.id, name: up.originalName, mime: up.mimeType, size: up.sizeBytes };
        if (charge) {
          const saved = await api.post<ChargeView>(`/expenses/${charge.id}/files`, { fileId: up.id });
          setFiles(saved.files);
          onSaved(saved);
        } else setFiles((x) => [...x, meta]);
      }
    } catch (e) {
      showError(e);
    } finally {
      setUploading(false);
      if (picker.current) picker.current.value = '';
    }
  };
  const removeFile = async (id: string) => {
    if (!charge) return setFiles((x) => x.filter((y) => y.id !== id));
    try {
      const saved = await api.del<ChargeView>(`/expenses/${charge.id}/files/${id}`);
      setFiles(saved.files);
      onSaved(saved);
    } catch (e) {
      showError(e);
    }
  };

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const body = {
        chargeHeadId: f.chargeHeadId,
        label: f.label,
        category: f.category,
        proformaInvoiceId: f.orderId || null,
        shipmentId: f.shipmentId || null,
        commercialInvoiceId: f.invoiceId || null,
        qty: f.qty,
        rate: f.rate,
        actualAmount: f.fcOn ? '' : f.actualAmount,
        fcCurrency: f.fcOn ? f.fcCurrency : '',
        fcAmount: f.fcOn ? f.fcAmount : '',
        fxRate: f.fcOn ? f.fxRate : '',
        gstAmount: f.gstAmount,
        gstClaimable: f.gstClaimable,
        vendorId: f.vendorId,
        vendorName: f.vendorId ? '' : f.vendorName,
        billNo: f.billNo,
        billDate: f.billDate,
        status: f.status,
        paidDate: f.status === 'PAID' ? f.paidDate || today() : '',
        note: f.note,
      };
      const saved = charge
        ? await api.put<ChargeView>(`/expenses/${charge.id}`, { ...body, version: charge.version })
        : await api.post<ChargeView>('/expenses', { ...body, fileIds: files.map((x) => x.id) });
      toast.success(charge ? 'Charge updated' : 'Charge added');
      onSaved(saved);
      onClose();
    } catch (e) {
      setErr(e);
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  const invLabel = (i: InvoiceRef) => `${i.number}${i.date ? ` · ${new Date(`${i.date}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}` : ''}`;
  return (
    <SidePanel
      wide
      title={charge ? `Edit charge · ${charge.label}` : 'Add charge'}
      subtitle="Amounts in ₹. The costing uses the bill amount once it is in, else the estimate."
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-[12px] text-slate-500">
            Cost counted: <span className="font-semibold text-slate-800 tabular-nums">₹ {formatAmount(cost)}</span>
            {actual == null && <span className="ml-1 text-amber-600">(estimate)</span>}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={uploading} onClick={save}>
            {charge ? 'Save changes' : 'Add charge'}
          </Button>
        </>
      }
    >
      <ErrorBox error={err} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormRow label="Charge" span2 help={f.category ? `Category: ${f.category}` : 'Search by name — e.g. THC, CHA, phyto, PP bag, SWIFT'}>
          <ChargePicker heads={heads} value={{ id: f.chargeHeadId, label: f.label }} onPick={pickHead} autoFocus={!charge && !head0} />
        </FormRow>
        {isInterestCharge(f.label) && (
          <div className="flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-1.5 text-[11.5px] text-amber-800 sm:col-span-2">
            <Info className="mt-0.5 size-3.5 shrink-0" /> Interest is also tracked on Directors → Export interest. Enter it in one place only, so it is not counted twice.
          </div>
        )}

        <div className="rounded-lg border border-slate-200 p-3 sm:col-span-2">
          <div className="mb-2 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Belongs to</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormRow label="Order (PO)">
              <select className="field-input" value={f.orderId} onChange={(e) => pickOrder(e.target.value)}>
                <option value="">— No order —</option>
                {orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.number} · {o.buyer}
                  </option>
                ))}
              </select>
            </FormRow>
            <FormRow label="Lot">
              <select className="field-input" value={f.shipmentId} disabled={!f.orderId} onChange={(e) => pickLot(e.target.value)}>
                <option value="">{f.orderId ? '— Whole order / invoice —' : 'Pick an order first'}</option>
                {lots.map((l) => (
                  <option key={l.id} value={l.id}>
                    Lot {l.lotNo}
                    {l.invoice ? ` · ${l.invoice.number}` : ''} · {formatAmount(l.mt, 3)} MT
                  </option>
                ))}
              </select>
            </FormRow>
            <FormRow label="Export invoice">
              <select className="field-input" value={f.invoiceId} onChange={(e) => pickInvoice(e.target.value)}>
                <option value="">— None —</option>
                {invoices.map((i) => (
                  <option key={i.id} value={i.id}>
                    {invLabel(i)}
                  </option>
                ))}
              </select>
            </FormRow>
          </div>
        </div>

        <FormRow label="Vendor (CHA / forwarder / transporter…)" help="Pick from the list, add a new one, or just type a name below">
          <RefSelect entity="serviceProviders" value={f.vendorId} allowCreate onChange={(id) => set({ vendorId: id })} placeholder="Pick a vendor…" />
        </FormRow>
        <FormRow label="…or vendor name">
          <input className="field-input" value={f.vendorName} disabled={!!f.vendorId} onChange={(e) => set({ vendorName: e.target.value })} placeholder="e.g. Shree Roadlines" />
        </FormRow>
        <FormRow label="Bill / invoice no.">
          <input className="field-input" value={f.billNo} onChange={(e) => set({ billNo: e.target.value })} />
        </FormRow>
        <FormRow label="Bill date">
          <input type="date" className="field-input" value={f.billDate} onChange={(e) => set({ billDate: e.target.value })} />
        </FormRow>

        <div className="rounded-lg border border-slate-200 p-3 sm:col-span-2">
          <div className="mb-2 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Amount</div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <FormRow label="Qty">
              <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.qty} onChange={(e) => set({ qty: e.target.value })} />
            </FormRow>
            <FormRow label="Rate ₹">
              <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: e.target.value })} />
            </FormRow>
            <FormRow label="Estimate ₹">
              <div className="field-input bg-slate-50 text-right font-medium tabular-nums">{formatAmount(planned)}</div>
            </FormRow>
            <FormRow label="Bill amount ₹ (before GST)" help={f.fcOn ? 'From the foreign-currency bill' : 'Blank until the bill comes'}>
              {f.fcOn ? (
                <div className="field-input bg-slate-50 text-right font-medium tabular-nums">{fcActual ? formatAmount(fcActual) : '—'}</div>
              ) : (
                <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.actualAmount} onChange={(e) => set({ actualAmount: e.target.value })} placeholder={formatAmount(planned)} />
              )}
            </FormRow>
          </div>
          <label className="mt-2 flex items-center gap-2 text-[12px] text-slate-600">
            <input type="checkbox" checked={f.fcOn} onChange={(e) => set({ fcOn: e.target.checked })} /> Bill is in a foreign currency (e.g. ocean freight in USD)
          </label>
          {f.fcOn && (
            <div className="mt-2 grid grid-cols-3 gap-3">
              <FormRow label="Currency">
                <select className="field-input" value={f.fcCurrency} onChange={(e) => set({ fcCurrency: e.target.value })}>
                  {FC.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </FormRow>
              <FormRow label={`Amount ${f.fcCurrency}`}>
                <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.fcAmount} onChange={(e) => set({ fcAmount: e.target.value })} />
              </FormRow>
              <FormRow label="Rate ₹ / unit">
                <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.fxRate} onChange={(e) => set({ fxRate: e.target.value })} placeholder="e.g. 86.25" />
              </FormRow>
            </div>
          )}
          <div className="mt-3 grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
            <FormRow label="GST on the bill ₹">
              <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.gstAmount} onChange={(e) => set({ gstAmount: e.target.value })} placeholder="0" />
            </FormRow>
            <label className="flex items-start gap-2 pb-1.5 text-[12px] text-slate-700">
              <input type="checkbox" className="mt-0.5" checked={f.gstClaimable} onChange={(e) => set({ gstClaimable: e.target.checked })} />
              <span>
                GST claim milega (ITC)
                <span className="block text-[11px] text-slate-400">{f.gstClaimable ? 'GST is not added to the cost' : `GST ₹ ${money(f.gstAmount)} is added to the cost`}</span>
              </span>
            </label>
          </div>
        </div>

        <FormRow label="Status">
          <div className="flex gap-1">
            {CHARGE_STATUSES.map((s) => (
              <button
                key={s.key}
                type="button"
                title={s.help}
                onClick={() => set({ status: s.key, paidDate: s.key === 'PAID' && !f.paidDate ? today() : f.paidDate })}
                className={`flex-1 rounded border px-2 py-1.5 text-[12px] font-medium ${f.status === s.key ? 'border-brand-600 bg-brand-50 text-brand-800' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </FormRow>
        {f.status === 'PAID' ? (
          <FormRow label="Paid on">
            <input type="date" className="field-input" value={f.paidDate} onChange={(e) => set({ paidDate: e.target.value })} />
          </FormRow>
        ) : (
          <div />
        )}
        <FormRow label="Note" span2>
          <textarea className="field-input min-h-[56px]" value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </FormRow>

        <div className="sm:col-span-2">
          <div className="mb-1 flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-slate-600">Bills ({files.length})</span>
            <span className="text-[11px] text-slate-400">PDF, JPG, PNG or WEBP</span>
          </div>
          <label
            className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-slate-200 px-3 py-4 text-[12px] text-slate-500 hover:border-brand-400 hover:bg-brand-50/30"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void addFiles(e.dataTransfer.files);
            }}
          >
            <UploadCloud className="size-5 text-slate-400" />
            {uploading ? 'Uploading…' : 'Drop bills here, or click to choose (several at once is fine)'}
            <input ref={picker} type="file" multiple accept="application/pdf,image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => void addFiles(e.target.files)} />
          </label>
          {files.length > 0 && (
            <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {files.map((x) => (
                <li key={x.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[12px]">
                  {x.mime === 'application/pdf' ? <FileText className="size-3.5 text-rose-500" /> : <Paperclip className="size-3.5 text-slate-400" />}
                  <a href={`/api/files/${x.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate text-brand-700 hover:underline">
                    {x.name}
                  </a>
                  <span className="text-[11px] text-slate-400">{Math.max(1, Math.round(x.size / 1024))} KB</span>
                  <button type="button" onClick={() => void removeFile(x.id)} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600" aria-label={`Remove ${x.name}`}>
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </SidePanel>
  );
}
