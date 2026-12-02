/**
 * Lot planning of a buyer PO — the export head's "Planning" sheet, worked out by the ERP:
 * every PO line → whole 20' containers at the plan % → lots of at most N containers, filled in PO order.
 * Everything recalculates as you type; "Save plan" creates the lots.
 */
import { DEFAULT_PLAN_OPTIONS, getEntity, planContainers, planLots, type PlanLineInput, type PlannedLot } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Download, Minus, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Badge, Button, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { toast } from 'sonner';
import { showError } from '../../lib/notify';
import { RefSelect } from '../../components/RefSelect';
import { mt, num, portName, r3, saveOrderLines, type Row } from './common';

interface Packing {
  id: string;
  name: string;
  netWeightKg: string | null;
  bagsPerContainer: number | null;
  containerCapacityMt: string | null;
  version: number;
}
interface PlanData {
  order: Row & { buyerPoRef?: string; number?: string; status?: string };
  input: PlanLineInput[];
  packings: Packing[];
  options: typeof DEFAULT_PLAN_OPTIONS;
  suggestedMarket: 'GULF' | 'EU';
  lots: (Row & { lotNo: number; status: string; lines: Row[] })[];
}

/** "4*10 KGS JUTE BAG…" → "10 KG", "1*40 KGS…" → "40 KG". */
const kgLabel = (name: string | null) => {
  const s = (name ?? '').replace(/^\s*\d+\s*[x×*]\s*/i, '');
  const m = /(\d{1,3}(?:\.\d+)?)\s*kgs?\b/i.exec(s);
  return m ? `${Number(m[1])} KG` : (name ?? '—');
};

const input = 'w-20 rounded-md border border-slate-300 px-2 py-1 text-right text-[13px] tabular-nums focus:border-emerald-500 focus:outline-none';

export function BuyerPoPlanPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['planning', id], queryFn: () => api.get<PlanData>(`/planning/${id}`) });
  const [pct, setPct] = useState(100);
  const [tol, setTol] = useState(2);
  const [fitLots, setFitLots] = useState(true);
  const [maxLot, setMaxLot] = useState(25);
  const [sequence, setSequence] = useState<'port' | 'order' | 'dispatch'>('port');
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [pack, setPack] = useState<Record<string, { kg: string; bags: string }>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!q.data) return;
    setPct(num(q.data.options.planPct ?? 100) || 100);
    setTol(num(q.data.options.tolerancePct ?? 2));
    setPack(Object.fromEntries(q.data.packings.map((p) => [p.id, { kg: String(num(p.netWeightKg) || ''), bags: p.bagsPerContainer ? String(p.bagsPerContainer) : '' }])));
  }, [q.data]);

  // the order lines with the container load the packing setup on this screen gives
  const lines = useMemo<PlanLineInput[]>(() => {
    if (!q.data) return [];
    return q.data.input.map((l) => {
      const p = l.packingTypeId ? pack[l.packingTypeId] : undefined;
      const kg = num(p?.kg);
      const bags = num(p?.bags);
      return p && kg > 0 && bags > 0 ? { ...l, packKg: kg, containerLoadMt: r3((kg * bags) / 1000) } : l;
    });
  }, [q.data, pack]);
  const opts = { ...DEFAULT_PLAN_OPTIONS, planPct: pct, tolerancePct: tol, fitLots, maxContainersPerLot: maxLot, sequence, overrides };
  const counts = useMemo(() => planContainers(lines, opts), [lines, pct, tol, fitLots, maxLot, overrides]); // eslint-disable-line react-hooks/exhaustive-deps
  const lots: PlannedLot[] = useMemo(() => planLots(lines, opts), [lines, pct, tol, fitLots, maxLot, sequence, overrides]); // eslint-disable-line react-hooks/exhaustive-deps

  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <div className="p-6"><Spinner /></div>;
  const d = q.data;
  const saved = d.lots.filter((l) => l.status !== 'CANCELLED');
  const started = saved.filter((l) => l.status !== 'PLANNED');
  const orderMt = r3(lines.reduce((s, l) => s + l.quantityMt, 0));
  const planMt = r3(lots.reduce((s, l) => s + l.quantityMt, 0));
  const containers = lots.reduce((s, l) => s + l.containers, 0);
  const noPacking = lines.filter((l) => !l.packingTypeId);
  const typedPackings = [...new Set(noPacking.map((l) => l.packingName ?? '').filter(Boolean))];
  const choosePacking = async (typed: string, packingId: string | null) => {
    if (!packingId) return;
    try {
      await saveOrderLines(id, (ls) => ls.map((l) => (!l.packingTypeId && String(l.packingTypeIdText ?? l.packingText ?? '').trim() === typed ? { ...l, packingTypeId: packingId, packingTypeIdText: null } : l)));
      toast.success(`Packing set on the ${typed} lines`);
      void qc.invalidateQueries({ queryKey: ['planning', id] });
      void qc.invalidateQueries({ queryKey: ['documents', 'proformaInvoices', id] });
    } catch (e) {
      showError(e);
    }
  };
  const noLoad = d.packings.filter((p) => !(num(pack[p.id]?.kg) > 0 && num(pack[p.id]?.bags) > 0) && !num(p.containerCapacityMt));
  const changedPackings = d.packings.filter((p) => pack[p.id] && (num(pack[p.id].kg) !== num(p.netWeightKg) || num(pack[p.id].bags) !== num(p.bagsPerContainer)));

  const bump = (lineId: string | null, current: number, by: number) => {
    if (!lineId) return;
    setOverrides((o) => ({ ...o, [lineId]: Math.max(0, current + by) }));
  };

  const save = async () => {
    if (started.length) return showError(new Error(`Lot ${started.map((l) => l.lotNo).join(', ')} has already started — the plan can no longer be replaced here`));
    if (!lots.length) return showError(new Error('Nothing to plan: check the quantities and packings'));
    setSaving(true);
    try {
      // the packing setup used here goes to the packing master first, so the saved plan is the one on screen
      for (const p of changedPackings) {
        const rec = await api.get<Row>(`/masters/packingTypes/${p.id}`);
        const kg = num(pack[p.id].kg);
        const bags = Math.round(num(pack[p.id].bags));
        const payload: Row = {};
        for (const f of getEntity('packingTypes')?.fields ?? []) payload[f.name] = rec[f.name];
        await api.put(`/masters/packingTypes/${p.id}`, { ...payload, netWeightKg: String(kg), bagsPerContainer: bags, containerCapacityMt: String(r3((kg * bags) / 1000)), version: rec.version });
      }
      await api.post(`/planning/${id}/apply`, { ...opts, market: d.suggestedMarket ?? 'GULF', replace: saved.length > 0 });
      toast.success(`Plan saved: ${lots.length} lots, ${containers} containers`);
      void qc.invalidateQueries({ queryKey: ['planning', id] });
      void qc.invalidateQueries({ queryKey: ['order-file', id] });
      void qc.invalidateQueries({ queryKey: ['order-files'] });
      navigate(`/buyer-pos/${id}`);
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  // pack × port rows, in PO order
  const rows = lines.map((l, i) => ({ l, c: counts[i] })).filter((x) => x.l.quantityMt > 0);
  // per packing: ordered, planned, and whether it stays within the LC tolerance
  const byPacking = [...new Set(rows.map((r) => r.l.packingName ?? '—'))].map((name) => {
    const rs = rows.filter((r) => (r.l.packingName ?? '—') === name);
    const ordered = r3(rs.reduce((s, r) => s + r.l.quantityMt, 0));
    const planned = r3(rs.reduce((s, r) => s + r.c.containers * r.c.load, 0));
    const share = ordered ? (planned / ordered) * 100 : 0;
    return { name, ordered, planned, share, ok: Math.abs(share - 100) <= tol + 1e-9, adjusted: rs.reduce((s, r) => s + r.c.adjusted, 0) };
  });
  const sharePct = orderMt ? (planMt / orderMt) * 100 : 0;

  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-start gap-3">
        <button type="button" onClick={() => navigate(`/buyer-pos/${id}`)} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to the Buyer PO">
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500 uppercase">Planning</div>
          <h1 className="text-xl font-semibold text-slate-900">PO {String(d.order.buyerPoRef ?? d.order.number ?? '')}</h1>
          <div className="text-[13px] text-slate-500">
            As per order {mt(orderMt)} MT → as per plan <b className="text-slate-800">{mt(planMt)} MT</b> ({sharePct.toFixed(2)}%) in <b className="text-slate-800">{containers} containers</b>, {lots.length} lots
            {lots.length > 0 && lots.every((l) => l.containers === maxLot) ? ' — every lot full' : ''}
          </div>
        </div>
        <div className="flex gap-2">
          {saved.length > 0 && (
            <a href={`/api/planning/${id}/excel`} className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50">
              <Download className="size-4" /> Excel (saved plan)
            </a>
          )}
          <Button variant="primary" onClick={() => void save()} disabled={saving || !!started.length}>
            {saving ? 'Saving…' : saved.length ? 'Save plan (replace)' : 'Save plan'}
          </Button>
        </div>
      </div>

      {saved.length > 0 && (
        <p className="rounded-md bg-sky-50 px-3 py-2 text-[13px] text-sky-800">
          {saved.length} lots are saved for this PO. Changing anything below and saving replaces them{started.length ? ` — not possible now: lot ${started.map((l) => l.lotNo).join(', ')} has started` : ''}.
        </p>
      )}
      {noPacking.length > 0 && (
        <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {noPacking.length} PO line(s) have no packing from the master ({typedPackings.join(', ')}). Choose it below in “Container load per packing”, so bags and containers are right.
        </p>
      )}

      {/* settings */}
      <Card className="flex flex-wrap items-end gap-5 p-4">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Target % of the PO</span>
          <input type="number" step="0.5" className={input} value={pct} onChange={(e) => setPct(num(e.target.value) || 0)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">LC tolerance ± %</span>
          <input type="number" step="0.5" className={input} value={tol} onChange={(e) => setTol(Math.max(0, num(e.target.value)))} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Max containers in a lot</span>
          <input type="number" className={input} value={maxLot} onChange={(e) => setMaxLot(Math.max(1, Math.round(num(e.target.value))))} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Fill lots</span>
          <select className="rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={sequence} onChange={(e) => setSequence(e.target.value as 'port' | 'order' | 'dispatch')}>
            <option value="port">port by port (all packings of a port together)</option>
            <option value="order">in the order of the PO (packing by packing)</option>
            <option value="dispatch">dispatch month first</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-1 text-[13px] text-slate-700">
          <input type="checkbox" checked={fitLots} onChange={(e) => setFitLots(e.target.checked)} className="size-4 accent-emerald-600" />
          Add / drop containers within ±{tol}% so the lots are full
        </label>
        {Object.keys(overrides).length > 0 && (
          <Button variant="ghost" onClick={() => setOverrides({})}>
            <RotateCcw className="size-3.5" /> Undo container changes
          </Button>
        )}
      </Card>

      {/* packing setup */}
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">
          Container load per packing <span className="font-normal text-slate-500">· saved to the packing master with the plan</span>
        </div>
        <table className="w-full text-[13px]">
          <thead className="bg-slate-50 text-[12px] text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left">Packing</th>
              <th className="px-3 py-2 text-right">Rice per outer bag (kg)</th>
              <th className="px-3 py-2 text-right">Bags per 20ft container</th>
              <th className="px-4 py-2 text-right">MT per container</th>
            </tr>
          </thead>
          <tbody>
            {d.packings.map((p) => {
              const v = pack[p.id] ?? { kg: '', bags: '' };
              const load = num(v.kg) * num(v.bags) > 0 ? r3((num(v.kg) * num(v.bags)) / 1000) : num(p.containerCapacityMt);
              return (
                <tr key={p.id} className="border-t border-slate-100">
                  <td className="px-4 py-2 font-medium">{p.name}</td>
                  <td className="px-3 py-1.5 text-right">
                    <input className={input} value={v.kg} onChange={(e) => setPack((x) => ({ ...x, [p.id]: { ...v, kg: e.target.value } }))} />
                  </td>
                  <td className="px-3 py-1.5 text-right">
                    <input className={input} value={v.bags} onChange={(e) => setPack((x) => ({ ...x, [p.id]: { ...v, bags: e.target.value } }))} />
                  </td>
                  <td className="px-4 py-2 text-right font-semibold tabular-nums">{load ? mt(load) : <Badge tone="amber">enter bags</Badge>}</td>
                </tr>
              );
            })}
            {typedPackings.map((t) => (
              <tr key={t} className="border-t border-slate-100 bg-amber-50/50">
                <td className="px-4 py-2">
                  <span className="font-medium">{t}</span> <span className="text-[12px] text-amber-700">— not in the packing master</span>
                </td>
                <td className="px-3 py-1.5" colSpan={3}>
                  <div className="ml-auto max-w-sm">
                    <RefSelect entity="packingTypes" value={null} allowCreate placeholder={`Choose or create the packing for ${t}…`} onChange={(pid) => void choosePacking(t, pid)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {noLoad.length > 0 && <p className="px-4 py-2 text-[12.5px] text-amber-700">Enter the rice per bag and bags per container for {noLoad.map((p) => p.name).join(', ')} (e.g. 40 kg × 580 bags = 23.2 MT). Until then {DEFAULT_PLAN_OPTIONS.defaultContainerLoadMt} MT a container is assumed.</p>}
      </Card>

      {/* each packing against its order and the LC tolerance */}
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">
          Per packing <span className="font-normal text-slate-500">· the plan may be ±{tol}% of the order (LC tolerance)</span>
        </div>
        <table className="w-full text-[13px]">
          <thead className="bg-slate-50 text-[12px] text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left">Packing</th>
              <th className="px-3 py-2 text-right">As per order (MT)</th>
              <th className="px-3 py-2 text-right">Allowed (MT)</th>
              <th className="px-3 py-2 text-right">As per plan (MT)</th>
              <th className="px-4 py-2 text-right">% of order</th>
            </tr>
          </thead>
          <tbody>
            {byPacking.map((b) => (
              <tr key={b.name} className="border-t border-slate-100">
                <td className="px-4 py-1.5">{kgLabel(b.name)}{b.adjusted ? <span className="ml-2 text-[12px] text-sky-700">({b.adjusted > 0 ? '+' : ''}{b.adjusted} container{Math.abs(b.adjusted) === 1 ? '' : 's'} to fill the lots)</span> : null}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{mt(b.ordered)}</td>
                <td className="px-3 py-1.5 text-right text-slate-500 tabular-nums">{mt(r3(b.ordered * (1 - tol / 100)))} – {mt(r3(b.ordered * (1 + tol / 100)))}</td>
                <td className="px-3 py-1.5 text-right font-medium tabular-nums">{mt(b.planned)}</td>
                <td className={`px-4 py-1.5 text-right font-semibold tabular-nums ${b.ok ? 'text-emerald-700' : 'text-red-600'}`}>{b.share.toFixed(2)}%{b.ok ? '' : ' — outside'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      {/* containers per packing and port */}
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">
          Containers per packing and port <span className="font-normal text-slate-500">· whole containers, blue = changed by hand — use − / + to change</span>
        </div>
        <table className="w-full text-[13px]">
          <thead className="bg-slate-50 text-[12px] text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left">Packing</th>
              <th className="px-3 py-2 text-left">Port</th>
              <th className="px-3 py-2 text-right">As per order (MT)</th>
              <th className="px-3 py-2 text-right">× {pct}% (MT)</th>
              <th className="px-3 py-2 text-center">Containers</th>
              <th className="px-3 py-2 text-right">As per plan (MT)</th>
              <th className="px-4 py-2 text-right">Bags</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ l, c }, i) => {
              const plan = r3(c.containers * c.load);
              return (
                <tr key={l.lineId ?? i} className="border-t border-slate-100">
                  <td className="px-4 py-1.5">{kgLabel(l.packingName)}</td>
                  <td className="px-3 py-1.5">{portName(l.portName ?? '')}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{mt(l.quantityMt)}</td>
                  <td className="px-3 py-1.5 text-right text-slate-500 tabular-nums">{mt(r3((l.quantityMt * pct) / 100))}</td>
                  <td className="px-3 py-1">
                    <div className="flex items-center justify-center gap-1">
                      <button type="button" className="rounded border border-slate-300 p-0.5 hover:bg-slate-100" onClick={() => bump(l.lineId, c.containers, -1)} aria-label="One container less">
                        <Minus className="size-3.5" />
                      </button>
                      <span className={`w-8 text-center font-semibold tabular-nums ${c.byHand ? 'text-sky-700' : ''}`}>{c.containers}</span>
                      {c.adjusted !== 0 && <span className="text-[11px] text-sky-700" title="Changed within the LC tolerance so the lots are full">{c.adjusted > 0 ? '+' : ''}{c.adjusted}</span>}
                      <button type="button" className="rounded border border-slate-300 p-0.5 hover:bg-slate-100" onClick={() => bump(l.lineId, c.containers, 1)} aria-label="One container more">
                        <Plus className="size-3.5" />
                      </button>
                    </div>
                  </td>
                  <td className="px-3 py-1.5 text-right font-medium tabular-nums">{mt(plan)}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums">{l.packKg ? Math.round((plan * 1000) / l.packKg).toLocaleString('en-IN') : '—'}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-200 font-semibold">
              <td className="px-4 py-2" colSpan={2}>Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{mt(orderMt)}</td>
              <td className="px-3 py-2 text-right text-slate-500 tabular-nums">{mt(r3((orderMt * pct) / 100))}</td>
              <td className="px-3 py-2 text-center tabular-nums">{containers}</td>
              <td className="px-3 py-2 text-right tabular-nums">{mt(planMt)}</td>
              <td className="px-4 py-2 text-right tabular-nums">{lots.reduce((s, l) => s + l.bags, 0).toLocaleString('en-IN')}</td>
            </tr>
          </tfoot>
        </table>
      </Card>

      {/* the lots, as in the planning sheet */}
      <Card className="overflow-x-auto p-0">
        <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">
          Lots <span className="font-normal text-slate-500">· at most {maxLot} containers each</span>
        </div>
        <table className="w-full text-[13px]">
          <thead className="bg-slate-50 text-[12px] text-slate-500">
            <tr>
              <th className="px-4 py-2 text-left">Lot</th>
              <th className="px-3 py-2 text-left">Port</th>
              <th className="px-3 py-2 text-right">MT</th>
              <th className="px-3 py-2 text-left">KG</th>
              <th className="px-3 py-2 text-right">No. of bags</th>
              <th className="px-4 py-2 text-right">Containers</th>
            </tr>
          </thead>
          <tbody>
            {lots.map((lot) =>
              lot.lines.map((l, i) => (
                <tr key={`${lot.lotNo}-${i}`} className={i === 0 ? 'border-t-2 border-slate-200' : 'border-t border-slate-100'}>
                  <td className="px-4 py-1.5 font-semibold whitespace-nowrap">
                    {i === 0 ? (
                      <>
                        Lot - {lot.lotNo} <span className="font-normal text-slate-500">({lot.containers} cont · {mt(lot.quantityMt)} MT)</span>
                      </>
                    ) : null}
                  </td>
                  <td className="px-3 py-1.5">{portName(l.portName ?? '')}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{mt(l.quantityMt)}</td>
                  <td className="px-3 py-1.5">{kgLabel(l.packingName)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{l.bags.toLocaleString('en-IN')}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums">{l.containers}</td>
                </tr>
              )),
            )}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-300 font-semibold">
              <td className="px-4 py-2" colSpan={2}>Total</td>
              <td className="px-3 py-2 text-right tabular-nums">{mt(planMt)}</td>
              <td />
              <td className="px-3 py-2 text-right tabular-nums">{lots.reduce((s, l) => s + l.bags, 0).toLocaleString('en-IN')}</td>
              <td className="px-4 py-2 text-right tabular-nums">{containers}</td>
            </tr>
          </tfoot>
        </table>
      </Card>
    </div>
    </div>
  );
}
