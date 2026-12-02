/**
 * One buyer PO: its details, the original PDF, the LC (read from the MT700 and checked against the PO)
 * and the steps that follow — planning, packaging, lots.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Circle, ExternalLink, FileText, Pencil, UploadCloud } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge, Button, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import type { OrderFile } from '../flow/orderTypes';
import { FlowTree } from './FlowTree';
import { fileUrl, lineLabel, money, mt, num, orderGrid, r3, uploadDocument, waitForReading, type IntakeItem, type Row } from './common';

/** Size of the retail pack in kg: "4X10 KGS …" → 10, "1*40 KGS …" → 40, "Walimah 5 Kg" → 5. */
const packSize = (s: string) => {
  const multi = /(\d{1,3})\s*[x×*]\s*(\d{1,3}(?:\.\d+)?)\s*kg/i.exec(s);
  if (multi) return Number(multi[2]);
  const one = /(\d{1,3}(?:\.\d+)?)\s*kgs?\b/i.exec(s);
  return one ? Number(one[1]) : 0;
};

const fmtDate = (d: unknown) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '—';
};

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-medium tracking-wide text-slate-500 uppercase">{label}</div>
      <div className="truncate text-[13.5px] text-slate-900" title={typeof value === 'string' ? value : undefined}>
        {value || '—'}
      </div>
    </div>
  );
}

export function BuyerPoPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const doc = useQuery({ queryKey: ['documents', 'proformaInvoices', id], queryFn: () => api.get<Row & { lines: Row[] }>(`/documents/proformaInvoices/${id}`) });
  const file = useQuery({ queryKey: ['order-file', id], queryFn: () => api.get<OrderFile>(`/order-files/${id}`) });
  const papers = file.data?.folders.orderPapers ?? [];
  const poFile = papers.find((p) => p.kind === 'buyer_po');
  const lcFiles = papers.filter((p) => p.kind === 'lc');
  const lcFile = lcFiles[lcFiles.length - 1];
  const lcItem = useQuery({ queryKey: ['intake', lcFile?.id], queryFn: () => api.get<IntakeItem>(`/intake/${lcFile!.id}`), enabled: !!lcFile });

  if (doc.error || file.error) return <div className="p-6"><ErrorBox error={doc.error ?? file.error} /></div>;
  if (!doc.data || !file.data) return <div className="p-6"><Spinner /></div>;
  const d = doc.data;
  const lines = d.lines ?? [];
  const grid = orderGrid(lines);
  const totalAmt = lines.reduce((s, l) => s + num(l.quantityMt) * num(l.ratePerMt), 0);
  const cur = String(d.currencyIdLabel ?? '');
  const p = file.data.progress;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['documents', 'proformaInvoices', id] });
    void qc.invalidateQueries({ queryKey: ['order-file', id] });
    void qc.invalidateQueries({ queryKey: ['order-files'] });
  };

  const steps = [
    { key: 'po', label: 'Buyer PO', done: true, hint: 'Saved' },
    { key: 'lc', label: 'LC', done: !!d.lcNumber, hint: d.lcNumber ? String(d.lcNumber) : 'Upload the LC' },
    { key: 'plan', label: 'Planning', done: p.lots > 0, hint: p.lots ? `${p.lots} lots · ${p.containers} containers` : 'Make the lot plan', to: `/buyer-pos/${id}/plan` },
    { key: 'pack', label: 'Packaging', done: p.packagingLines > 0 && p.packagingToOrder === 0, hint: p.packagingLines ? `${p.packagingLines - p.packagingToOrder}/${p.packagingLines} ordered` : 'Bags, tags, seals', to: `/buyer-pos/${id}/packaging` },
    { key: 'lots', label: 'Lots & shipping', done: p.lots > 0 && p.shipped === p.lots, hint: p.lots ? `${p.shipped}/${p.lots} shipped` : 'After planning', to: `/buyer-pos/${id}/lots` },
  ];

  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
      {/* header */}
      <div className="flex flex-wrap items-start gap-3">
        <button type="button" onClick={() => navigate('/buyer-pos')} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to Buyer POs">
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500 uppercase">Buyer PO</div>
          <h1 className="text-xl font-semibold text-slate-900">
            {String(d.buyerPoRef ?? d.documentNumber ?? '')} <span className="font-normal text-slate-500">· {String(d.buyerIdLabel ?? d.buyerIdText ?? '')}</span>
          </h1>
          <div className="text-[13px] text-slate-500">
            {mt(grid.total)} MT · {cur} {money(totalAmt)} · PO date {fmtDate(d.poDate)} · delivery {fmtDate(d.deliveryDate)}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {poFile ? (
            <a href={fileUrl(poFile.fileId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-[13px] font-medium text-white hover:bg-emerald-700">
              <FileText className="size-4" /> See original PO
            </a>
          ) : (
            <Badge tone="amber">Original PO not attached</Badge>
          )}
          <Button variant="secondary" onClick={() => navigate(`/d/proformaInvoices/${id}`)}>
            <Pencil className="size-3.5" /> Edit details
          </Button>
        </div>
      </div>

      {/* steps */}
      <Card className="p-3">
        <ol className="grid grid-cols-2 gap-2 md:grid-cols-5">
          {steps.map((s, i) => {
            const body = (
              <div className={`flex h-full items-start gap-2 rounded-md px-2.5 py-2 ${s.done ? 'bg-emerald-50' : 'bg-slate-50'} ${s.to ? 'hover:ring-1 hover:ring-emerald-300' : ''}`}>
                {s.done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <Circle className="mt-0.5 size-4 shrink-0 text-slate-400" />}
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-slate-800">
                    {i + 1}. {s.label}
                  </div>
                  <div className="truncate text-[12px] text-slate-500">{s.hint}</div>
                </div>
              </div>
            );
            return <li key={s.key}>{s.to ? <Link to={s.to}>{body}</Link> : body}</li>;
          })}
        </ol>
        {(() => {
          // the one thing to do next, as a button
          const next =
            p.lots === 0
              ? { text: `plan the lots — whole 20' containers, the PO quantity within the LC tolerance (±${num(d.lcTolerancePct ?? 2)}%), lots of at most 25, port by port.`, label: 'Make the plan', to: `/buyer-pos/${id}/plan` }
              : p.packagingLines === 0
                ? { text: 'work out the packaging — bags, inner bags, tags, strips, seals and master bags, with the 2% spare.', label: 'Work out packaging', to: `/buyer-pos/${id}/packaging` }
                : p.packagingToOrder > 0
                  ? { text: `order the packaging — ${p.packagingToOrder} item(s) still to order. Choose the suppliers and make the purchase orders.`, label: 'Order packaging', to: `/buyer-pos/${id}/packaging` }
                  : { text: `ship the lots — ${p.shipped}/${p.lots} shipped. Make each lot's invoice, then add booking, shipping bill, BL and documents.`, label: 'Lots & shipping', to: `/buyer-pos/${id}/lots` };
          return next ? (
            <div className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-emerald-50 px-3 py-2.5">
              <span className="flex-1 text-[13px] text-emerald-900">
                <b>Next:</b> {next.text}
              </span>
              <Button variant="primary" onClick={() => navigate(next.to)}>{next.label}</Button>
            </div>
          ) : null;
        })()}
      </Card>

      {/* key facts */}
      <Card className="grid grid-cols-2 gap-x-6 gap-y-3 p-4 md:grid-cols-4">
        <Fact label="PO no." value={String(d.buyerPoRef ?? '')} />
        <Fact label="PO date" value={fmtDate(d.poDate)} />
        <Fact label="Delivery date" value={fmtDate(d.deliveryDate)} />
        <Fact label="Our PI (quoted)" value={String(d.ourPiRef ?? '')} />
        <Fact label="Terms" value={[d.incoterm, d.portOfLoadingIdLabel ?? d.portOfLoadingIdText].filter(Boolean).join(' ')} />
        <Fact label="Payment" value={String(d.paymentTerms ?? '')} />
        <Fact label="Blend · crop" value={[d.blend, d.specCropYear ? `Crop ${String(d.specCropYear)}` : ''].filter(Boolean).join(' · ')} />
        <Fact label="Plan" value={`${num(d.planPct ?? 100)}% of the PO, ±${num(d.lcTolerancePct ?? 2)}%`} />
        <div className="col-span-2 md:col-span-4">
          <Fact label="Packaging suppliers named by the buyer" value={String(d.packagingSuppliersNote ?? '')} />
        </div>
      </Card>

      {/* the order, as the export head reads it */}
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">As per order (MT)</div>
        <table className="w-full text-[13px]">
          <thead className="bg-slate-50 text-[12px] text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left">Packing</th>
              {grid.ports.map((p) => (
                <th key={p} className="px-3 py-2 text-right">{p}</th>
              ))}
              <th className="px-3 py-2 text-right">Total</th>
              <th className="px-4 py-2 text-right">Rate ({cur}/MT)</th>
            </tr>
          </thead>
          <tbody>
            {grid.rows.map((r) => (
              <tr key={r.packing} className="border-t border-slate-100">
                <td className="px-4 py-2 font-medium">{r.packing}</td>
                {grid.ports.map((p) => (
                  <td key={p} className="px-3 py-2 text-right tabular-nums">{r.cells.get(p) ? mt(r.cells.get(p)!) : '—'}</td>
                ))}
                <td className="px-3 py-2 text-right font-semibold tabular-nums">{mt(r.total)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{money(r.rate)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-200 font-semibold">
              <td className="px-4 py-2">Total</td>
              {grid.colTotals.map((t, i) => (
                <td key={grid.ports[i]} className="px-3 py-2 text-right tabular-nums">{mt(t)}</td>
              ))}
              <td className="px-3 py-2 text-right tabular-nums">{mt(grid.total)}</td>
              <td className="px-4 py-2 text-right tabular-nums">
                {cur} {money(totalAmt)}
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>

      <LcCard order={d} orderId={id} lcFileId={lcFile?.fileId ?? null} lcItem={lcItem.data ?? null} onSaved={refresh} />

      <FlowTree file={file.data} orderId={id} poFileId={poFile?.fileId ?? null} lcFileId={lcFile?.fileId ?? null} lcNumber={d.lcNumber ? String(d.lcNumber) : null} />
    </div>
    </div>
  );
}

/** The LC of this PO: upload it, check what was read, and see how it compares with the PO. */
function LcCard({ order, orderId, lcFileId, lcItem, onSaved }: { order: Row & { lines: Row[] }; orderId: string; lcFileId: string | null; lcItem: IntakeItem | null; onSaved: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<IntakeItem | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [openText, setOpenText] = useState<string | null>(null);
  const hasLc = !!order.lcNumber;

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setBusy('Uploading and reading the LC…');
    try {
      const itemId = await uploadDocument(file, { orderId });
      let item = await waitForReading(itemId);
      if (item.kind !== 'lc') {
        await api.post(`/intake/${itemId}/reread`, { kind: 'lc' });
        item = await waitForReading(itemId);
      }
      setPending(item);
      setValues(Object.fromEntries(Object.entries(item.fields ?? {}).map(([k, v]) => [k, v.value])));
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (!pending) return;
    if (!values.lcNumber) return showError(new Error('Enter the LC number'));
    setBusy('Saving the LC…');
    try {
      await api.post(`/intake/${pending.id}/confirm`, { kind: 'lc', fields: values, orderId });
      setPending(null);
      onSaved();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };

  // what the LC says against what the PO says, per pack size
  const poBySize = new Map<number, number>();
  for (const l of order.lines ?? []) {
    const s = packSize(lineLabel(l, 'packingTypeId') || lineLabel(l, 'productId'));
    poBySize.set(s, r3((poBySize.get(s) ?? 0) + num(l.quantityMt)));
  }
  const lcBySize = new Map<number, number>();
  for (const l of (pending ?? lcItem)?.lines ?? []) {
    const s = packSize(l.packing ?? l.description);
    lcBySize.set(s, r3((lcBySize.get(s) ?? 0) + num(l.quantityMt)));
  }
  const sizes = [...new Set([...poBySize.keys(), ...lcBySize.keys()])].sort((a, b) => b - a);
  const poAmount = (order.lines ?? []).reduce((s, l) => s + num(l.quantityMt) * num(l.ratePerMt), 0);
  const lcAmount = num(pending ? values.amount : order.lcAmount);
  const amountOff = lcAmount > 0 && Math.abs(lcAmount - poAmount) > 1;

  const shown = pending
    ? {
        no: values.lcNumber,
        date: values.lcDate,
        amount: values.amount,
        tol: values.tolerancePct,
        expiry: values.expiryDate,
        latest: values.latestShipment,
        bank: values.issuingBank,
        partial: values.partialShipments,
        pol: values.portOfLoading,
        pod: values.portOfDischarge,
        goods: values.goodsDescription,
        docs: values.documentsRequired,
        cond: values.conditions,
      }
    : {
        no: order.lcNumber,
        date: order.lcDate,
        amount: order.lcAmount,
        tol: order.lcTolerancePct,
        expiry: order.lcExpiryDate,
        latest: order.lcLatestShipmentDate,
        bank: order.lcIssuingBank,
        partial: order.lcPartialShipments,
        pol: order.lcPortOfLoading,
        pod: order.lcPortOfDischarge,
        goods: order.lcGoodsDescription,
        docs: order.lcDocumentsRequired,
        cond: order.lcConditions,
      };
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));

  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5">
        <div className="flex-1 text-[13px] font-semibold text-slate-800">
          Letter of credit {hasLc && !pending ? <Badge tone="green">{s(order.lcNumber)}</Badge> : pending ? <Badge tone="amber">Check and save</Badge> : <Badge tone="amber">Awaited</Badge>}
        </div>
        {lcFileId && !pending && (
          <a href={fileUrl(lcFileId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-700 hover:underline">
            See original LC <ExternalLink className="size-3.5" />
          </a>
        )}
        {pending && (
          <>
            <a href={fileUrl(pending.fileId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-700 hover:underline">
              Open the LC <ExternalLink className="size-3.5" />
            </a>
            <Button variant="secondary" onClick={() => setPending(null)}>Cancel</Button>
            <Button variant="primary" onClick={() => void save()} disabled={!!busy}>Save LC to this PO</Button>
          </>
        )}
        {!pending && (
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50">
            <UploadCloud className="size-4" /> {hasLc ? 'Upload amended LC' : 'Upload LC'}
            <input type="file" accept="application/pdf,.pdf,image/*" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} disabled={!!busy} />
          </label>
        )}
      </div>
      {busy && <div className="px-4 py-3"><Spinner label={busy} /></div>}
      {!hasLc && !pending && !busy && <p className="px-4 py-4 text-[13px] text-slate-500">Upload the LC (MT700) when it comes. The ERP reads it and checks it against this PO.</p>}
      {(hasLc || pending) && !busy && (
        <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(
              [
                ['LC no.', 'lcNumber', shown.no],
                ['LC date', 'lcDate', shown.date],
                ['Amount', 'amount', shown.amount],
                ['Tolerance ± %', 'tolerancePct', shown.tol],
                ['Expiry', 'expiryDate', shown.expiry],
                ['Latest shipment', 'latestShipment', shown.latest],
                ['Partial shipments', 'partialShipments', shown.partial],
                ['Issuing bank', 'issuingBank', shown.bank],
              ] as const
            ).map(([label, key, v]) =>
              pending ? (
                <label key={key} className="block">
                  <span className="mb-1 block text-[11px] font-medium text-slate-500 uppercase">{label}</span>
                  <input
                    type={/date|expiry|latest/i.test(key) ? 'date' : 'text'}
                    value={values[key] ?? ''}
                    onChange={(e) => setValues((x) => ({ ...x, [key]: e.target.value }))}
                    className="w-full rounded-md border border-slate-300 px-2 py-1 text-[13px]"
                  />
                </label>
              ) : (
                <Fact key={key} label={label} value={/date|expiry|latest/i.test(key) ? fmtDate(v) : key === 'amount' && v ? money(num(v)) : s(v)} />
              ),
            )}
            <div className="col-span-2">
              <Fact label="Port of loading" value={s(shown.pol)} />
            </div>
            <div className="col-span-2">
              <Fact label="Port of discharge" value={s(shown.pod)} />
            </div>
          </div>

          {/* LC against PO */}
          {sizes.length > 0 && lcBySize.size > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full text-[12.5px]">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th className="px-3 py-1.5 text-left">Pack</th>
                    <th className="px-3 py-1.5 text-right">PO (MT)</th>
                    <th className="px-3 py-1.5 text-right">LC (MT)</th>
                    <th className="px-3 py-1.5 text-left">Check</th>
                  </tr>
                </thead>
                <tbody>
                  {sizes.map((z) => {
                    const a = poBySize.get(z) ?? 0;
                    const b = lcBySize.get(z) ?? 0;
                    const ok = Math.abs(a - b) < 0.001;
                    return (
                      <tr key={z} className="border-t border-slate-100">
                        <td className="px-3 py-1.5">{z ? `${z} KG` : 'Other'}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{mt(a)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{mt(b)}</td>
                        <td className="px-3 py-1.5">{ok ? <span className="text-emerald-700">Same</span> : <span className="text-amber-700">Differs by {mt(r3(b - a))} MT</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {amountOff && (
            <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> LC amount {money(lcAmount)} is not the PO value {money(poAmount)}.
            </p>
          )}
          {!amountOff && lcAmount > 0 && (
            <p className="flex items-center gap-2 text-[12.5px] text-emerald-700">
              <CheckCircle2 className="size-4" /> LC amount matches the PO value ({money(poAmount)}).
            </p>
          )}

          {(
            [
              ['goods', 'Description of goods (45A)', shown.goods],
              ['docs', 'Documents required (46A)', shown.docs],
              ['cond', 'Additional conditions (47A)', shown.cond],
            ] as const
          ).map(([key, label, v]) =>
            v ? (
              <div key={key} className="rounded-md border border-slate-200">
                <button type="button" onClick={() => setOpenText((o) => (o === key ? null : key))} className="flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] font-medium text-slate-700 hover:bg-slate-50">
                  {openText === key ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />} {label}
                </button>
                {openText === key && <pre className="max-h-96 overflow-auto border-t border-slate-200 bg-slate-50 px-3 py-2 font-sans text-[12.5px] whitespace-pre-wrap text-slate-700">{s(v)}</pre>}
              </div>
            ) : null,
          )}
        </div>
      )}
    </Card>
  );
}
