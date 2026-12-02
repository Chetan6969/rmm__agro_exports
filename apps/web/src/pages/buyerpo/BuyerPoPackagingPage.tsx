/**
 * Packaging of a buyer PO: what to buy for the plan (bags, inner bags, tags, strips, seals, master bags),
 * with the 2% spare the LC asks to ship free, then one purchase order per supplier.
 */
import { formatAmount } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Calculator, FileText, PackageCheck } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { RefSelect } from '../../components/RefSelect';
import { Badge, Button, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { num, type Row } from './common';

interface Item {
  id: string;
  component: string;
  label: string;
  packingName: string;
  bags: number;
  perBag: string;
  freePct: string;
  quantity: number;
  supplierId: string | null;
  supplierName: string | null;
  rate: string | null;
  status: 'TO_ORDER' | 'ORDERED';
  vendorPoId: string | null;
}
interface Data {
  order: Row & { buyerPoRef?: string; number?: string };
  lots: Row[];
  packaging: Item[];
  vendorPos: (Row & { id: string; number: string; poDate: string; status: string; totalAmount: string; supplierName: string | null })[];
  supplierHints: { item: string; written: string; supplierName: string | null }[];
}

const cell = 'w-24 rounded-md border border-slate-300 px-2 py-1 text-right text-[13px] tabular-nums focus:border-emerald-500 focus:outline-none';

export function BuyerPoPackagingPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['planning', id], queryFn: () => api.get<Data>(`/planning/${id}`) });
  const [freePct, setFreePct] = useState(2);
  const [basis, setBasis] = useState<'po' | 'plan'>('plan');
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['planning', id] });
    void qc.invalidateQueries({ queryKey: ['order-file', id] });
  };

  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <div className="p-6"><Spinner /></div>;
  const d = q.data;
  const items = d.packaging;
  const toOrder = items.filter((i) => i.status === 'TO_ORDER');
  const ready = toOrder.filter((i) => i.supplierId);
  const planned = d.lots.filter((l) => l.status !== 'CANCELLED').length;

  const work = async () => {
    setBusy('Working out the packaging…');
    try {
      await api.post(`/planning/${id}/packaging`, { freePct, basis });
      toast.success('Packaging worked out');
      refresh();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };
  const update = async (it: Item, patch: { supplierId?: string | null; rate?: string; quantity?: number }) => {
    try {
      await api.put(`/packaging-items/${it.id}`, patch);
      refresh();
    } catch (e) {
      showError(e);
    }
  };
  const makePos = async () => {
    setBusy('Creating the purchase orders…');
    try {
      const r = await api.post<{ created: string[] }>(`/planning/${id}/vendor-pos`, {});
      toast.success(`${r.created.length} purchase order(s) created`, { description: 'Open each one to print it and send it to the supplier.' });
      refresh();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };

  // one block per packing, in the order the items came
  const packs = [...new Set(items.map((i) => i.packingName))];
  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-start gap-3">
        <button type="button" onClick={() => navigate(`/buyer-pos/${id}`)} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to the Buyer PO">
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500 uppercase">Packaging</div>
          <h1 className="text-xl font-semibold text-slate-900">PO {String(d.order.buyerPoRef ?? d.order.number ?? '')}</h1>
          <div className="text-[13px] text-slate-500">
            {items.length ? `${items.length} items · ${items.length - toOrder.length} ordered · ${toOrder.length} to order` : 'Work out what to buy for the plan'}
          </div>
        </div>
        {ready.length > 0 && (
          <Button variant="primary" onClick={() => void makePos()} disabled={!!busy}>
            <PackageCheck className="size-4" /> Create purchase orders ({new Set(ready.map((i) => i.supplierId)).size} supplier{new Set(ready.map((i) => i.supplierId)).size === 1 ? '' : 's'})
          </Button>
        )}
      </div>

      {!planned && (
        <Card className="p-4 text-[13px] text-amber-800">
          Plan the lots first —{' '}
          <button type="button" className="font-medium underline" onClick={() => navigate(`/buyer-pos/${id}/plan`)}>
            open Planning
          </button>
          .
        </Card>
      )}

      {d.supplierHints.length > 0 && (
        <Card className="p-3 text-[13px]">
          <span className="font-medium text-slate-700">The buyer asks to buy: </span>
          {d.supplierHints.map((h) => `${h.item} from ${h.supplierName ?? h.written}${h.supplierName ? '' : ' (not in Suppliers yet)'}`).join(' · ')}
        </Card>
      )}

      <Card className="flex flex-wrap items-end gap-5 p-4">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Spare % (shipped free)</span>
          <input type="number" step="0.5" className={cell} value={freePct} onChange={(e) => setFreePct(num(e.target.value))} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Work out on</span>
          <select className="rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={basis} onChange={(e) => setBasis(e.target.value as 'po' | 'plan')}>
            <option value="plan">the planned lots (what will ship)</option>
            <option value="po">the PO quantity × target %</option>
          </select>
        </label>
        <Button onClick={() => void work()} disabled={!!busy || !planned}>
          <Calculator className="size-4" /> {items.length ? 'Work out again' : 'Work out packaging'}
        </Button>
        {busy && <Spinner label={busy} />}
      </Card>

      {packs.map((p) => (
        <Card key={p} className="overflow-x-auto p-0">
          <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">{p}</div>
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50 text-[12px] text-slate-500">
              <tr>
                <th className="px-4 py-2 text-left">Item</th>
                <th className="px-3 py-2 text-right">Needed</th>
                <th className="px-3 py-2 text-right">To order (+{num(items[0]?.freePct)}%)</th>
                <th className="px-3 py-2 text-left">Supplier</th>
                <th className="px-3 py-2 text-right">Rate (₹)</th>
                <th className="px-3 py-2 text-right">Amount (₹)</th>
                <th className="px-4 py-2 text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {items
                .filter((i) => i.packingName === p)
                .map((i) => {
                  const needed = Math.round(i.quantity / (1 + num(i.freePct) / 100));
                  const open = i.status === 'TO_ORDER';
                  return (
                    <tr key={i.id} className="border-t border-slate-100">
                      <td className="px-4 py-1.5 font-medium">{i.label}</td>
                      <td className="px-3 py-1.5 text-right text-slate-500 tabular-nums">{needed.toLocaleString('en-IN')}</td>
                      <td className="px-3 py-1.5 text-right">
                        {open ? (
                          <input className={cell} defaultValue={i.quantity} onBlur={(e) => num(e.target.value) !== i.quantity && void update(i, { quantity: Math.round(num(e.target.value)) })} />
                        ) : (
                          <span className="font-semibold tabular-nums">{i.quantity.toLocaleString('en-IN')}</span>
                        )}
                      </td>
                      <td className="min-w-56 px-3 py-1.5">
                        {open ? (
                          <RefSelect entity="suppliers" value={i.supplierId} label={i.supplierName} allowCreate onChange={(sid) => void update(i, { supplierId: sid })} placeholder="Choose supplier…" />
                        ) : (
                          i.supplierName
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {open ? <input className={cell} defaultValue={i.rate ?? ''} onBlur={(e) => e.target.value !== (i.rate ?? '') && void update(i, { rate: e.target.value })} /> : (i.rate ?? '—')}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{i.rate ? formatAmount(String(i.quantity * num(i.rate)), 2) : '—'}</td>
                      <td className="px-4 py-1.5">{open ? <Badge tone="amber">To order</Badge> : <Badge tone="green">Ordered</Badge>}</td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </Card>
      ))}

      {d.vendorPos.length > 0 && (
        <Card className="overflow-x-auto p-0">
          <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">Purchase orders for this PO</div>
          <table className="w-full text-[13px]">
            <tbody>
              {d.vendorPos.map((v) => (
                <tr key={v.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-medium">{v.number}</td>
                  <td className="px-3 py-2">{v.supplierName}</td>
                  <td className="px-3 py-2">{v.poDate}</td>
                  <td className="px-3 py-2 text-right tabular-nums">₹ {formatAmount(v.totalAmount, 2)}</td>
                  <td className="px-3 py-2">
                    <Badge tone={v.status === 'DRAFT' ? 'amber' : 'blue'}>{v.status}</Badge>
                  </td>
                  <td className="px-4 py-2 text-right">
                    <a href={`/api/vendor-pos/${v.id}/pdf`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline">
                      <FileText className="size-3.5" /> PDF
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
    </div>
  );
}
