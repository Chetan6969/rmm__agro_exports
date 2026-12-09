/**
 * Packaging of a buyer PO: what to buy for the plan (bags, inner bags, tags, strips, seals, master bags),
 * with the 2% spare the LC asks to ship free, then one purchase order per supplier — editable, as PDF.
 */
import { formatAmount } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Calculator, Download, FileText, PackageCheck, Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Modal } from '../../components/Modal';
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
interface PoLine {
  description: string;
  quantity: number;
  unit: string;
  rate: string;
  amount?: string;
}
interface VendorPo {
  id: string;
  number: string;
  poDate: string;
  status: string;
  totalAmount: string;
  supplierName: string | null;
  deliveryBy: string | null;
  notes: string | null;
  lines: PoLine[];
}
interface Data {
  order: Row & { buyerPoRef?: string; number?: string };
  lots: Row[];
  packaging: Item[];
  vendorPos: VendorPo[];
  supplierHints: { item: string; written: string; supplierName: string | null }[];
}
type Edit = { supplierId?: string | null; supplierName?: string | null; rate?: string; quantity?: number; label?: string; bags?: number; perBag?: string; freePct?: string };
/** Pieces to buy: bags × pieces per bag, plus the spare %. */
const packQty = (bags: number, perBag: string | number, freePct: string | number) => Math.round(bags * num(perBag) * (1 + num(freePct) / 100) - 1e-9);

const box = 'rounded-md border border-slate-300 px-2 py-1 text-right text-[13px] tabular-nums focus:border-emerald-500 focus:outline-none';
const cell = `w-24 ${box}`;

export function BuyerPoPackagingPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['planning', id], queryFn: () => api.get<Data>(`/planning/${id}`) });
  const [freePct, setFreePct] = useState(2);
  const [basis, setBasis] = useState<'po' | 'plan'>('plan');
  const [busy, setBusy] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [editing, setEditing] = useState<VendorPo | null>(null);
  const [adding, setAdding] = useState<{ packingName: string; label: string; bags: string; perBag: string; freePct: string; quantity: string } | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['planning', id] });
    void qc.invalidateQueries({ queryKey: ['order-file', id] });
  };

  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <div className="p-6"><Spinner /></div>;
  const d = q.data;
  const items = d.packaging.map((i) => ({ ...i, ...edits[i.id] }));
  const dirty = Object.keys(edits).length;
  const toOrder = items.filter((i) => i.status === 'TO_ORDER');
  const ready = toOrder.filter((i) => i.supplierId);
  const suppliers = new Set(ready.map((i) => i.supplierId)).size;
  const planned = d.lots.filter((l) => l.status !== 'CANCELLED').length;
  const edit = (i: Item, patch: Edit) =>
    setEdits((e) => {
      const next = { ...e[i.id], ...patch };
      if (patch.quantity === undefined && (patch.bags !== undefined || patch.perBag !== undefined || patch.freePct !== undefined)) {
        const cur = { ...i, ...next };
        next.quantity = packQty(cur.bags, cur.perBag, cur.freePct);
      }
      return { ...e, [i.id]: next };
    });
  const addItem = async () => {
    if (!adding) return;
    setBusy('Adding…');
    try {
      const bags = Math.round(num(adding.bags));
      await api.post(`/planning/${id}/packaging-items`, { label: adding.label, packingName: adding.packingName, bags, perBag: adding.perBag || '1', freePct: adding.freePct || '0', ...(adding.quantity ? { quantity: Math.round(num(adding.quantity)) } : {}) });
      toast.success(`${adding.label} added`);
      setAdding(null);
      refresh();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };
  const removeItem = async (i: Item) => {
    if (!window.confirm(`Remove "${i.label}" from the packaging list?`)) return;
    try {
      await api.del(`/packaging-items/${i.id}`);
      setEdits((e) => {
        const n = { ...e };
        delete n[i.id];
        return n;
      });
      toast.success(`${i.label} removed`);
      refresh();
    } catch (e) {
      showError(e);
    }
  };
  const deletePo = async (v: VendorPo) => {
    if (!window.confirm(`Delete purchase order ${v.number}? Its lines come back here to change and order again.`)) return;
    try {
      await api.del(`/vendor-pos/${v.id}`, { reason: 'Deleted from packaging to change it' });
      toast.success(`Purchase order ${v.number} deleted`);
      refresh();
    } catch (e) {
      showError(e);
    }
  };

  const saveEdits = async () => {
    if (!dirty) return true;
    setBusy('Saving…');
    try {
      for (const [itemId, e] of Object.entries(edits)) {
        const { supplierName: _n, ...body } = e;
        void _n;
        await api.put(`/packaging-items/${itemId}`, body);
      }
      setEdits({});
      toast.success('Packaging saved');
      refresh();
      return true;
    } catch (e) {
      showError(e);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const work = async () => {
    if (dirty && !(await saveEdits())) return;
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
  const makePos = async () => {
    if (!(await saveEdits())) return;
    setBusy('Creating the purchase orders…');
    try {
      const r = await api.post<{ created: string[] }>(`/planning/${id}/vendor-pos`, {});
      toast.success(`${r.created.length} purchase order(s) created`, { description: 'Check each one, then open or save its PDF and send it to the supplier.' });
      refresh();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };

  const packs = [...new Set(items.map((i) => i.packingName))];
  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-7xl space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <button type="button" onClick={() => navigate(`/buyer-pos/${id}`)} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to the Buyer PO">
            <ArrowLeft className="size-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-slate-500 uppercase">Step 4 · Packaging</div>
            <h1 className="text-xl font-semibold text-slate-900">PO {String(d.order.buyerPoRef ?? d.order.number ?? '')}</h1>
            <div className="text-[13px] text-slate-500">
              {items.length ? `${items.length} items · ${items.length - toOrder.length} ordered · ${toOrder.length} to order` : 'Work out what to buy for the plan'}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void saveEdits()} disabled={!dirty || !!busy}>
              <Save className="size-4" /> Save changes{dirty ? ` (${dirty})` : ''}
            </Button>
            <Button variant="primary" onClick={() => navigate(`/buyer-pos/${id}/lots`)}>
              Next: Lots &amp; shipping <ArrowRight className="size-4" />
            </Button>
          </div>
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
            {d.supplierHints.map((h) => `${h.item} from ${h.supplierName ?? h.written}${h.supplierName ? '' : ' (not in Suppliers yet — add it from the supplier box)'}`).join(' · ')}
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
              <option value="po">the PO quantity × plan %</option>
            </select>
          </label>
          <Button onClick={() => void work()} disabled={!!busy || !planned}>
            <Calculator className="size-4" /> {items.length ? 'Work out again' : 'Work out packaging'}
          </Button>
          {busy && <Spinner label={busy} />}
        </Card>

        {packs.map((p) => (
          <Card key={p} className="overflow-x-auto p-0">
            <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">
              {p}
              <span className="ml-auto">
                <Button onClick={() => setAdding({ packingName: p, label: '', bags: String(items.find((x) => x.packingName === p)?.bags ?? ''), perBag: '1', freePct: String(freePct), quantity: '' })}>
                  <Plus className="size-3.5" /> Add item
                </Button>
              </span>
            </div>
            <table className="w-full text-[13px]">
              <thead className="bg-slate-50 text-[12px] text-slate-500">
                <tr>
                  <th className="px-4 py-2 text-left">Item</th>
                  <th className="px-2 py-2 text-right">Bags</th>
                  <th className="px-2 py-2 text-right">Per bag</th>
                  <th className="px-2 py-2 text-right">Spare %</th>
                  <th className="px-3 py-2 text-right">To order</th>
                  <th className="px-3 py-2 text-left">Supplier</th>
                  <th className="px-3 py-2 text-right">Rate (Rs.)</th>
                  <th className="px-3 py-2 text-right">Amount (Rs.)</th>
                  <th className="px-4 py-2 text-left">Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items
                  .filter((i) => i.packingName === p)
                  .map((i) => {
                    const open = i.status === 'TO_ORDER';
                    const po = d.vendorPos.find((v) => v.id === i.vendorPoId);
                    const changed = !!edits[i.id];
                    return (
                      <tr key={i.id} className={`border-t border-slate-100 ${changed ? 'bg-amber-50/60' : ''}`}>
                        <td className="px-4 py-1.5 font-medium">
                          {open ? <input className="w-44 rounded-md border border-slate-300 px-2 py-1 text-[13px] focus:border-emerald-500 focus:outline-none" value={i.label} onChange={(e) => edit(i, { label: e.target.value })} aria-label="Item" /> : i.label}
                        </td>
                        <td className="px-2 py-1.5 text-right">{open ? <input className={`${box} w-20`} value={i.bags} onChange={(e) => edit(i, { bags: Math.round(num(e.target.value)) })} aria-label="Bags" /> : <span className="tabular-nums text-slate-500">{i.bags.toLocaleString('en-IN')}</span>}</td>
                        <td className="px-2 py-1.5 text-right">{open ? <input className={`${box} w-16`} value={i.perBag} onChange={(e) => edit(i, { perBag: e.target.value })} aria-label="Per bag" /> : <span className="tabular-nums text-slate-500">{num(i.perBag)}</span>}</td>
                        <td className="px-2 py-1.5 text-right">{open ? <input className={`${box} w-14`} value={i.freePct} onChange={(e) => edit(i, { freePct: e.target.value })} aria-label="Spare %" /> : <span className="tabular-nums text-slate-500">{num(i.freePct)}%</span>}</td>
                        <td className="px-3 py-1.5 text-right">
                          {open ? <input className={`${box} w-20`} value={i.quantity} onChange={(e) => edit(i, { quantity: Math.round(num(e.target.value)) })} /> : <span className="font-semibold tabular-nums">{i.quantity.toLocaleString('en-IN')}</span>}
                        </td>
                        <td className="min-w-44 px-3 py-1.5">
                          {open ? <RefSelect entity="suppliers" value={i.supplierId} label={i.supplierName} allowCreate onChange={(sid, label) => edit(i, { supplierId: sid, supplierName: label })} placeholder="Choose supplier…" /> : i.supplierName}
                        </td>
                        <td className="px-3 py-1.5 text-right">{open ? <input className={`${box} w-20`} value={i.rate ?? ''} onChange={(e) => edit(i, { rate: e.target.value })} /> : (i.rate ?? '—')}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{i.rate ? formatAmount(String(i.quantity * num(i.rate)), 2) : '—'}</td>
                        <td className="px-4 py-1.5 whitespace-nowrap">
                          {open ? (
                            <Badge tone="amber">To order</Badge>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              <Badge tone="green">On {po?.number ?? 'PO'}</Badge>
                              {po && (
                                <button type="button" className="text-[12px] font-medium text-slate-600 hover:underline" onClick={() => setEditing(po)}>
                                  change
                                </button>
                              )}
                            </span>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {open && (
                            <button type="button" onClick={() => void removeItem(i)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove ${i.label}`}>
                              <Trash2 className="size-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </Card>
        ))}

        {planned > 0 && (
          <div className="flex justify-end">
            <Button onClick={() => setAdding({ packingName: packs[0] ?? '', label: '', bags: '', perBag: '1', freePct: String(freePct), quantity: '' })}>
              <Plus className="size-3.5" /> Add an item by hand
            </Button>
          </div>
        )}
        {adding && (
          <Card className="space-y-3 p-4">
            <div className="text-[13px] font-semibold text-slate-800">Add a packaging item</div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="block text-[12px] font-medium text-slate-600">
                Item
                <input autoFocus className="mt-1 block w-56 rounded-md border border-slate-300 px-2 py-1 text-[13px]" placeholder="e.g. Pallet, stitching thread" value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} />
              </label>
              <label className="block text-[12px] font-medium text-slate-600">
                For packing
                <input list="pack-names" className="mt-1 block w-64 rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={adding.packingName} onChange={(e) => setAdding({ ...adding, packingName: e.target.value })} />
                <datalist id="pack-names">
                  {packs.map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>
              </label>
              <label className="block text-[12px] font-medium text-slate-600">
                Bags
                <input className={`mt-1 block ${cell}`} value={adding.bags} onChange={(e) => setAdding({ ...adding, bags: e.target.value })} />
              </label>
              <label className="block text-[12px] font-medium text-slate-600">
                Per bag
                <input className={`mt-1 block ${box} w-16`} value={adding.perBag} onChange={(e) => setAdding({ ...adding, perBag: e.target.value })} />
              </label>
              <label className="block text-[12px] font-medium text-slate-600">
                Spare %
                <input className={`mt-1 block ${box} w-16`} value={adding.freePct} onChange={(e) => setAdding({ ...adding, freePct: e.target.value })} />
              </label>
              <label className="block text-[12px] font-medium text-slate-600">
                To order
                <input className={`mt-1 block ${cell}`} placeholder={String(packQty(Math.round(num(adding.bags)), adding.perBag || 1, adding.freePct || 0))} value={adding.quantity} onChange={(e) => setAdding({ ...adding, quantity: e.target.value })} />
              </label>
              <Button variant="primary" onClick={() => void addItem()} disabled={!adding.label.trim() || !adding.packingName.trim() || !!busy}>
                Add
              </Button>
              <Button variant="ghost" onClick={() => setAdding(null)}>
                Cancel
              </Button>
            </div>
            <p className="text-[12px] text-slate-500">Items added by hand stay when the packaging is worked out again.</p>
          </Card>
        )}

        {items.length > 0 && (
          <Card className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1 text-[13px] text-slate-600">
              {toOrder.length === 0
                ? 'Everything is on a purchase order.'
                : ready.length
                  ? `${ready.length} of ${toOrder.length} items have a supplier — one purchase order per supplier will be made.`
                  : 'Choose a supplier (and rate) for the items to order, then make the purchase orders.'}
            </div>
            <Button variant="primary" onClick={() => void makePos()} disabled={!!busy || !ready.length}>
              <PackageCheck className="size-4" /> Create purchase orders{suppliers ? ` (${suppliers})` : ''}
            </Button>
          </Card>
        )}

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
                    <td className="px-3 py-2 text-right tabular-nums">Rs. {formatAmount(v.totalAmount, 2)}</td>
                    <td className="px-3 py-2">
                      <Badge tone={v.status === 'DRAFT' ? 'amber' : v.status === 'CANCELLED' ? 'red' : 'blue'}>{v.status}</Badge>
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex flex-wrap justify-end gap-3">
                        <button type="button" onClick={() => setEditing(v)} className="inline-flex items-center gap-1 font-medium text-slate-700 hover:underline">
                          <Pencil className="size-3.5" /> Edit
                        </button>
                        {(v.status === 'DRAFT' || v.status === 'CANCELLED') && (
                          <button type="button" onClick={() => void deletePo(v)} className="inline-flex items-center gap-1 font-medium text-red-600 hover:underline">
                            <Trash2 className="size-3.5" /> Delete
                          </button>
                        )}
                        <a href={`/api/vendor-pos/${v.id}/pdf`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline">
                          <FileText className="size-3.5" /> Open PDF
                        </a>
                        <a href={`/api/vendor-pos/${v.id}/pdf?download=1`} className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline">
                          <Download className="size-3.5" /> Save PDF
                        </a>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}

        {items.length > 0 && (
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => navigate(`/buyer-pos/${id}/lots`)}>
              Next: Lots &amp; shipping <ArrowRight className="size-4" />
            </Button>
          </div>
        )}
      </div>
      {editing && (
        <VendorPoEdit
          po={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

/** Change a supplier purchase order before (or after) sending it: lines, quantities, rates, delivery, status. */
function VendorPoEdit({ po, onClose, onSaved }: { po: VendorPo; onClose: () => void; onSaved: () => void }) {
  const [lines, setLines] = useState<PoLine[]>(po.lines.map((l) => ({ ...l, rate: l.rate ?? '' })));
  const [status, setStatus] = useState(po.status);
  const [deliveryBy, setDeliveryBy] = useState(po.deliveryBy ?? '');
  const [notes, setNotes] = useState(po.notes ?? '');
  const [saving, setSaving] = useState(false);
  const set = (i: number, patch: Partial<PoLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + l.quantity * num(l.rate), 0);
  const save = async () => {
    setSaving(true);
    try {
      await api.put(`/vendor-pos/${po.id}`, { status, deliveryBy: deliveryBy || null, notes: notes || null, lines: lines.map((l) => ({ description: l.description, quantity: Math.round(num(l.quantity)), unit: l.unit || 'Nos', rate: String(l.rate ?? '') })) });
      toast.success(`Purchase order ${po.number} saved`);
      onSaved();
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      title={`Purchase order ${po.number} · ${po.supplierName ?? ''}`}
      onClose={onClose}
      width="max-w-4xl"
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save purchase order'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-4">
          <label className="block text-[12px] font-medium text-slate-600">
            Status
            <select className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={status} onChange={(e) => setStatus(e.target.value)}>
              {['DRAFT', 'SENT', 'RECEIVED', 'CANCELLED'].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="block text-[12px] font-medium text-slate-600">
            Delivery by
            <input type="date" className="mt-1 block rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={deliveryBy} onChange={(e) => setDeliveryBy(e.target.value)} />
          </label>
        </div>
        <table className="w-full text-[13px]">
          <thead className="text-left text-[11px] text-slate-500 uppercase">
            <tr>
              <th className="py-1">Description</th>
              <th className="py-1 text-right">Quantity</th>
              <th className="py-1">Unit</th>
              <th className="py-1 text-right">Rate (Rs.)</th>
              <th className="py-1 text-right">Amount</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-t border-slate-100">
                <td className="py-1 pr-2">
                  <input className="w-full rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
                </td>
                <td className="py-1 pr-2 text-right">
                  <input className={cell} value={l.quantity} onChange={(e) => set(i, { quantity: Math.round(num(e.target.value)) })} />
                </td>
                <td className="py-1 pr-2">
                  <input className="w-16 rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={l.unit} onChange={(e) => set(i, { unit: e.target.value })} />
                </td>
                <td className="py-1 pr-2 text-right">
                  <input className={cell} value={l.rate} onChange={(e) => set(i, { rate: e.target.value })} />
                </td>
                <td className="py-1 pr-2 text-right tabular-nums">{formatAmount(String(l.quantity * num(l.rate)), 2)}</td>
                <td className="py-1">
                  <button type="button" className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} disabled={lines.length === 1} aria-label="Remove line">
                    <Trash2 className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={6} className="py-1">
                <button type="button" className="inline-flex items-center gap-1 text-[12.5px] font-medium text-emerald-700 hover:underline" onClick={() => setLines((ls) => [...ls, { description: '', quantity: 0, unit: 'Nos', rate: '' }])}>
                  <Plus className="size-3.5" /> Add a line
                </button>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-200 font-semibold">
              <td className="py-2" colSpan={4}>Total</td>
              <td className="py-2 pr-2 text-right tabular-nums">Rs. {formatAmount(String(total), 2)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
        <label className="block text-[12px] font-medium text-slate-600">
          Notes printed on the PO
          <textarea className="mt-1 block w-full rounded-md border border-slate-300 px-2 py-1 text-[13px]" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
      </div>
    </Modal>
  );
}
