/**
 * Check a buyer PO once after upload: the original on the left, what the ERP read on the right.
 * Saving makes the Buyer PO (and files the PDF with it as "the original PO").
 */
import { INCOTERMS } from '@rmm/shared';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, CheckCircle2, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { RefSelect } from '../../components/RefSelect';
import { Button, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { fileUrl, lineLabel, money, mt, num, r3, waitForReading, type IntakeItem, type Row } from './common';

const input = 'w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-[13px] focus:border-emerald-500 focus:outline-none';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[12px] font-medium text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-[11px] text-slate-400">{hint}</span>}
    </label>
  );
}

export function BuyerPoReviewPage() {
  const { intakeId = '' } = useParams();
  const navigate = useNavigate();
  const item = useQuery({ queryKey: ['intake', intakeId, 'read'], queryFn: () => waitForReading(intakeId), retry: false });
  const draftQ = useQuery({
    queryKey: ['intake', intakeId, 'order-draft'],
    queryFn: () => api.get<Row & { lines: Row[] }>(`/intake/${intakeId}/order-draft`),
    enabled: !!item.data && item.data.status === 'TO_REVIEW' && item.data.kind === 'buyer_po',
    retry: false,
  });
  const [h, setH] = useState<Row | null>(null);
  const [lines, setLines] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!draftQ.data || h) return;
    const { lines: ls, intake: _i, ...rest } = draftQ.data;
    setH(rest);
    setLines(ls ?? []);
  }, [draftQ.data, h]);

  const set = (patch: Row) => setH((x) => ({ ...(x ?? {}), ...patch }));
  const setLine = (i: number, patch: Row) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const ref = (name: string) => ({ value: (h?.[name] as string) ?? null, label: (h?.[`${name}Label`] as string) ?? null });
  const refChange = (name: string) => (id: string | null, label: string | null) => set({ [name]: id, [`${name}Label`]: label, [`${name}Text`]: null });

  // one product on every line (the usual buyer PO): pick it once above, the column is not needed
  const oneProduct = lines.length > 0 && lines.every((l) => l.productId && l.productId === lines[0].productId);
  const read = item.data?.fields ?? {};
  const readTotalMt = num(read.totalQuantityMt?.value);
  const readTotal = num(read.totalAmount?.value);
  const totalMt = r3(lines.reduce((s, l) => s + num(l.quantityMt), 0));
  const totalAmt = Math.round(lines.reduce((s, l) => s + num(l.quantityMt) * num(l.ratePerMt), 0) * 100) / 100;
  const problems = useMemo(() => {
    const p: string[] = [];
    if (!h?.buyerPoRef) p.push('Enter the PO number');
    if (!h?.buyerId && !h?.buyerIdText) p.push('Choose the buyer');
    if (!h?.currencyId) p.push('Choose the currency');
    if (!lines.length) p.push('The PO has no item lines');
    lines.forEach((l, i) => {
      if (!l.productId && !l.productIdText) p.push(`Line ${i + 1}: choose the product`);
      if (!num(l.quantityMt)) p.push(`Line ${i + 1}: enter the quantity`);
    });
    return p;
  }, [h, lines]);

  const save = async () => {
    if (!h) return;
    if (problems.length) return showError(new Error(problems[0]));
    setSaving(true);
    try {
      // the record keeps ids (and typed text); the "…Label" values are only for showing
      const plain = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.endsWith('Label')));
      let exchangeRate = h.exchangeRate ? String(h.exchangeRate) : null;
      const code = String(h.currencyIdLabel ?? '').toUpperCase();
      if (!exchangeRate && code === 'INR') exchangeRate = '1';
      if (!exchangeRate) {
        const live = await api.get<{ rates: { code: string; rateToInr: number }[] }>('/exchange-rates').catch(() => null);
        const r = live?.rates.find((x) => x.code === code);
        if (r) exchangeRate = String(Math.round(r.rateToInr * 10000) / 10000);
      }
      if (!exchangeRate && h.currencyId) {
        const cur = await api.get<Row>(`/masters/currencies/${h.currencyId as string}`).catch(() => null);
        if (cur?.exchangeRate) exchangeRate = String(cur.exchangeRate);
      }
      if (!exchangeRate) throw new Error(`No exchange rate for ${code || 'the currency'}: set it in Masters → Currencies first`);
      const doc = await api.post<{ id: string }>('/documents/proformaInvoices', {
        ...plain(h),
        exchangeRate,
        documentDate: h.poDate ?? h.documentDate,
        lines: lines.map(plain),
      });
      await api.post(`/intake/${intakeId}/order`, { orderId: doc.id });
      navigate(`/buyer-pos/${doc.id}`, { replace: true });
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  if (item.error) return <div className="p-6"><ErrorBox error={item.error} /></div>;
  if (item.isLoading || !item.data) return <div className="p-6"><Spinner label="Reading the PO…" /></div>;
  const it: IntakeItem = item.data;
  if (it.status === 'CONFIRMED' && it.orderId) {
    return (
      <div className="p-6">
        <Card className="space-y-3 p-6 text-center">
          <CheckCircle2 className="mx-auto size-8 text-emerald-600" />
          <p>This PO is already saved.</p>
          <Button variant="primary" onClick={() => navigate(`/buyer-pos/${it.orderId}`)}>Open the Buyer PO</Button>
        </Card>
      </div>
    );
  }
  if (it.kind !== 'buyer_po') {
    return (
      <div className="p-6">
        <Card className="space-y-3 p-6">
          <p className="flex items-center gap-2 font-medium text-amber-700">
            <AlertTriangle className="size-5" /> This file does not look like a buyer PO (read as: {it.kind ?? 'unknown'}).
          </p>
          <div className="flex gap-2">
            <Button
              onClick={async () => {
                try {
                  await api.post(`/intake/${intakeId}/reread`, { kind: 'buyer_po' });
                  window.location.reload();
                } catch (e) {
                  showError(e);
                }
              }}
            >
              Read it as a buyer PO
            </Button>
            <Button variant="secondary" onClick={() => navigate('/buyer-pos')}>Back</Button>
          </div>
        </Card>
      </div>
    );
  }
  if (draftQ.error) return <div className="p-6"><ErrorBox error={draftQ.error} /></div>;
  if (!h) return <div className="p-6"><Spinner label="Preparing the PO…" /></div>;

  const mtOff = readTotalMt > 0 && Math.abs(readTotalMt - totalMt) > 0.001;
  const amtOff = readTotal > 0 && Math.abs(readTotal - totalAmt) > 0.5;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5">
        <button type="button" onClick={() => navigate('/buyer-pos')} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back">
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-slate-900">Check the buyer PO</div>
          <div className="truncate text-[12px] text-slate-500">{it.fileName} · correct anything read wrong, then save</div>
        </div>
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save buyer PO'}
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[2fr_3fr]">
        <div className="hidden min-h-0 border-r border-slate-200 bg-slate-100 lg:block">
          <iframe title="Original PO" src={`${fileUrl(it.fileId)}#view=FitH`} className="size-full bg-white" />
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4">
          <Card className="space-y-3 p-4">
            <div className="text-[13px] font-semibold text-slate-800">PO details</div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              <Field label="PO no.">
                <input className={input} value={(h.buyerPoRef as string) ?? ''} onChange={(e) => set({ buyerPoRef: e.target.value })} />
              </Field>
              <Field label="PO date">
                <input type="date" className={input} value={(h.poDate as string) ?? ''} onChange={(e) => set({ poDate: e.target.value || null })} />
              </Field>
              <Field label="Delivery date">
                <input type="date" className={input} value={(h.deliveryDate as string) ?? ''} onChange={(e) => set({ deliveryDate: e.target.value || null })} />
              </Field>
              <div className="col-span-2">
                <Field label="Buyer" hint={!h.buyerId && h.buyerIdText ? `Read as "${String(h.buyerIdText)}" — pick the customer from the list` : undefined}>
                  <RefSelect entity="customers" {...ref('buyerId')} onChange={refChange('buyerId')} invalid={!h.buyerId && !h.buyerIdText} />
                </Field>
              </div>
              <Field label="Currency">
                <RefSelect entity="currencies" {...ref('currencyId')} onChange={refChange('currencyId')} invalid={!h.currencyId} />
              </Field>
              <Field label="Incoterm">
                <select className={input} value={(h.incoterm as string) ?? 'FOB'} onChange={(e) => set({ incoterm: e.target.value })}>
                  {INCOTERMS.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </Field>
              <Field label="Port of loading">
                <RefSelect entity="ports" {...ref('portOfLoadingId')} onChange={refChange('portOfLoadingId')} />
              </Field>
              <Field label="Payment">
                <input className={input} value={(h.paymentTerms as string) ?? ''} onChange={(e) => set({ paymentTerms: e.target.value })} />
              </Field>
              <Field label="Blend">
                <input className={input} value={(h.blend as string) ?? ''} onChange={(e) => set({ blend: e.target.value })} />
              </Field>
              <Field label="Crop year">
                <input className={input} value={(h.specCropYear as string) ?? ''} onChange={(e) => set({ specCropYear: e.target.value })} />
              </Field>
              <Field label="Plan % of the order" hint="100 = the PO quantity; the plan moves within the LC tolerance">
                <input type="number" step="0.5" className={input} value={String(h.planPct ?? 100)} onChange={(e) => set({ planPct: e.target.value })} />
              </Field>
              <div className="col-span-2 md:col-span-3">
                <Field label="Our PI quoted in the PO">
                  <input className={input} value={(h.ourPiRef as string) ?? ''} onChange={(e) => set({ ourPiRef: e.target.value })} />
                </Field>
              </div>
              <div className="col-span-2 md:col-span-3">
                <Field label="Packaging suppliers named by the buyer">
                  <input className={input} value={(h.packagingSuppliersNote as string) ?? ''} onChange={(e) => set({ packagingSuppliersNote: e.target.value })} />
                </Field>
              </div>
            </div>
          </Card>

          <Card className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex-1 text-[13px] font-semibold text-slate-800">Items ({lines.length})</div>
              <span className="text-[12px] text-slate-500">Product for every line:</span>
              <div className="w-56">
                <RefSelect
                  entity="products"
                  value={oneProduct ? (lines[0].productId as string) : null}
                  label={oneProduct ? ((lines[0].productIdLabel as string) ?? null) : null}
                  placeholder="Choose once for all…"
                  onChange={(id, label) => id && setLines((ls) => ls.map((l) => ({ ...l, productId: id, productIdLabel: label, productIdText: null })))}
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[12.5px]">
                <thead className="text-left text-[11px] text-slate-500 uppercase">
                  <tr>
                    {!oneProduct && <th className="py-1 pr-2">Product</th>}
                    <th className="py-1 pr-2">Packing</th>
                    <th className="py-1 pr-2">Deliver to</th>
                    <th className="py-1 pr-2 text-right">MT</th>
                    <th className="py-1 pr-2 text-right">Rate</th>
                    <th className="py-1 pr-2 text-right">Amount</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l, i) => (
                    <tr key={i} className="border-t border-slate-100 align-top">
                      {!oneProduct && (<td className="min-w-40 py-1.5 pr-2">
                        <RefSelect
                          entity="products"
                          value={(l.productId as string) ?? null}
                          label={(l.productIdLabel as string) ?? null}
                          onChange={(id, label) => setLine(i, { productId: id, productIdLabel: label, productIdText: null })}
                          invalid={!l.productId && !l.productIdText}
                          placeholder={l.productIdText ? String(l.productIdText).slice(0, 40) : 'Choose…'}
                        />
                      </td>)}
                      <td className="min-w-40 py-1.5 pr-2">
                        <RefSelect
                          entity="packingTypes"
                          value={(l.packingTypeId as string) ?? null}
                          label={(l.packingTypeIdLabel as string) ?? null}
                          onChange={(id, label) => setLine(i, { packingTypeId: id, packingTypeIdLabel: label, packingTypeIdText: null })}
                          invalid={!l.packingTypeId}
                          placeholder={l.packingTypeIdText ? `Read: ${String(l.packingTypeIdText)}` : 'Choose…'}
                        />
                      </td>
                      <td className="min-w-32 py-1.5 pr-2">
                        <RefSelect
                          entity="ports"
                          value={(l.destinationPortId as string) ?? null}
                          label={(l.destinationPortIdLabel as string) ?? null}
                          onChange={(id, label) => setLine(i, { destinationPortId: id, destinationPortIdLabel: label, destinationPortIdText: null })}
                          placeholder={lineLabel(l, 'destinationPortId') || 'Choose…'}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input className={`${input} w-20 text-right`} value={String(l.quantityMt ?? '')} onChange={(e) => setLine(i, { quantityMt: e.target.value })} />
                      </td>
                      <td className="py-1.5 pr-2">
                        <input className={`${input} w-20 text-right`} value={String(l.ratePerMt ?? '')} onChange={(e) => setLine(i, { ratePerMt: e.target.value })} />
                      </td>
                      <td className="py-1.5 pr-2 pt-3 text-right tabular-nums">{money(num(l.quantityMt) * num(l.ratePerMt))}</td>
                      <td className="py-1.5">
                        <button type="button" className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove this line" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}>
                          <Trash2 className="size-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-200 font-semibold">
                    <td colSpan={oneProduct ? 2 : 3} className="py-2">Total</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{mt(totalMt)}</td>
                    <td />
                    <td className="py-2 pr-2 text-right tabular-nums">{money(totalAmt)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            {(mtOff || amtOff) && (
              <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  The PO total says {readTotalMt ? `${mt(readTotalMt)} MT` : ''} {readTotal ? `/ ${money(readTotal)}` : ''}, but the lines add up to {mt(totalMt)} MT / {money(totalAmt)}. Check the lines.
                </span>
              </p>
            )}
            {!mtOff && !amtOff && readTotal > 0 && (
              <p className="flex items-center gap-2 text-[12.5px] text-emerald-700">
                <CheckCircle2 className="size-4" /> Lines match the PO total ({mt(totalMt)} MT · {money(totalAmt)}).
              </p>
            )}
          </Card>

          {problems.length > 0 && (
            <Card className="border-amber-200 bg-amber-50 p-3 text-[12.5px] text-amber-800">
              <div className="mb-1 font-semibold">Before saving:</div>
              <ul className="list-disc pl-5">
                {problems.slice(0, 6).map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
