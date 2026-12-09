/**
 * Lot planning of a buyer PO — the export head's "Planning" sheet, worked out by the ERP:
 * every PO line → whole 20' containers at the plan % → lots of at most N containers, filled in PO order.
 * Everything recalculates as you type; "Save plan" creates the lots.
 */
import { DEFAULT_PLAN_OPTIONS, getEntity, lotChecks, planContainers, planLots, type LcRules, type PlanLineInput, type PlannedLot } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Download, Minus, Plus, RotateCcw, Sparkles, Upload, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Badge, Button, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { toast } from 'sonner';
import { showError } from '../../lib/notify';
import { RefSelect } from '../../components/RefSelect';
import { mt, num, portName, r3, saveOrderLines, type Row } from './common';
import { draftAsPlanned, kgLabel, LotEditor, plannedAsDraft, savedAsDraft, savedAsPlanned, type DraftLot, type SavedLot } from './LotEditor';

interface Packing {
  id: string;
  name: string;
  netWeightKg: string | null;
  bagsPerContainer: number | null;
  containerCapacityMt: string | null;
  tareWeightKg: string | null;
  /** Bag size on the packing master: rice per outer bag is then worked out there (bag size × bags per master). */
  bagKg: string | null;
  version: number;
}
interface PlanData {
  order: Row & { buyerPoRef?: string; number?: string; status?: string };
  input: PlanLineInput[];
  packings: Packing[];
  options: typeof DEFAULT_PLAN_OPTIONS;
  suggestedMarket: 'GULF' | 'EU';
  lots: SavedLot[];
  lc: { number: string | null; latestShipmentDate: string | null; expiryDate: string | null; tolerancePct: number | null; rules: LcRules; sizes: { min: number; target: number; max: number; hardMax: number } };
}

type LotSpec = { lines: { lineId: string; containers: number }[] }[];

/** Lots given line by line (an adjusted Excel) as planned lots: containers × each line's load. */
function specLots(lines: PlanLineInput[], spec: LotSpec): PlannedLot[] {
  return spec.map((s, n) => {
    const lot: PlannedLot = { lotNo: n + 1, period: 'No date', targetShipDate: null, lines: [], quantityMt: 0, bags: 0, containers: 0 };
    for (const x of s.lines) {
      const l = lines.find((i) => i.lineId === x.lineId);
      if (!l) continue;
      const qty = r3(x.containers * (l.containerLoadMt || 23));
      const bags = l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
      lot.lines.push({ ...l, quantityMt: qty, bags, containers: x.containers });
      lot.quantityMt = r3(lot.quantityMt + qty);
      lot.bags += bags;
      lot.containers += x.containers;
    }
    return lot;
  });
}

const input = 'w-20 rounded-md border border-slate-300 px-2 py-1 text-right text-[13px] tabular-nums focus:border-emerald-500 focus:outline-none';

export function BuyerPoPlanPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['planning', id], queryFn: () => api.get<PlanData>(`/planning/${id}`) });
  const [pct, setPct] = useState(102);
  const [tol, setTol] = useState(2);
  const [fitLots, setFitLots] = useState(true);
  const [minLot, setMinLot] = useState(22);
  const [aimLot, setAimLot] = useState(23);
  const [maxLot, setMaxLot] = useState(24);
  const [hardMax, setHardMax] = useState(25);
  const [sequence, setSequence] = useState<'size' | 'port' | 'order' | 'dispatch'>('size');
  const [custom, setCustom] = useState<{ spec: LotSpec; file: string; problems: string[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [pack, setPack] = useState<Record<string, { kg: string; bags: string }>>({});
  const [saving, setSaving] = useState(false);
  // the lots on screen: the saved ones to edit, or a worked-out plan (follows the settings until edited by hand)
  const [source, setSource] = useState<'saved' | 'worked'>('worked');
  const [draft, setDraft] = useState<DraftLot[]>([]);
  const [handEdited, setHandEdited] = useState(false);
  // set up from the server once (and again after a save), so a background refresh never wipes edits
  const needInit = useRef(true);

  useEffect(() => {
    if (!q.data || !needInit.current) return;
    needInit.current = false;
    const o = q.data.options;
    setPct(num(o.planPct ?? 102) || 102);
    setTol(num(o.tolerancePct ?? 2));
    setMinLot(o.minContainersPerLot ?? 22);
    setAimLot(o.targetContainersPerLot ?? 23);
    setMaxLot(o.maxContainersPerLot);
    setHardMax(o.hardMaxContainersPerLot ?? o.maxContainersPerLot);
    setPack(Object.fromEntries(q.data.packings.map((p) => [p.id, { kg: String(num(p.netWeightKg) || ''), bags: p.bagsPerContainer ? String(p.bagsPerContainer) : '' }])));
    const open = q.data.lots.filter((l) => l.status !== 'CANCELLED' && !l.locked);
    setDraft(open.length ? savedAsDraft(open, q.data.input) : []);
    setSource(open.length ? 'saved' : 'worked');
    setHandEdited(false);
    setCustom(null);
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
  const savedLots = useMemo(() => (q.data?.lots ?? []).filter((l) => l.status !== 'CANCELLED'), [q.data]);
  const lockedLots = savedLots.filter((l) => l.locked);
  const openLots = savedLots.filter((l) => !l.locked);
  // what is left to plan: the order minus what the locked (invoiced) lots already ship
  const planLines = useMemo<PlanLineInput[]>(() => {
    const done = new Map<string, number>();
    for (const s of lockedLots) for (const l of s.lines) if (l.orderLineId) done.set(String(l.orderLineId), (done.get(String(l.orderLineId)) ?? 0) + num(l.quantityMt));
    return lines.map((l) => (l.lineId && done.has(l.lineId) ? { ...l, quantityMt: Math.max(0, r3(l.quantityMt - (done.get(l.lineId) ?? 0))) } : l));
  }, [lines, lockedLots]); // eslint-disable-line react-hooks/exhaustive-deps
  const opts = { ...DEFAULT_PLAN_OPTIONS, planPct: pct, tolerancePct: tol, fitLots, minContainersPerLot: Math.min(minLot, maxLot), targetContainersPerLot: aimLot, maxContainersPerLot: maxLot, hardMaxContainersPerLot: Math.max(hardMax, maxLot), sequence, overrides };
  const counts = useMemo(() => planContainers(planLines, opts), [planLines, pct, tol, fitLots, overrides]); // eslint-disable-line react-hooks/exhaustive-deps
  // the plan worked out — or the one uploaded from an adjusted Excel
  const workedLots: PlannedLot[] = useMemo(() => (custom ? specLots(planLines, custom.spec) : planLines.some((l) => l.quantityMt > 0) ? planLots(planLines, opts) : []), [planLines, pct, tol, fitLots, minLot, aimLot, maxLot, hardMax, sequence, overrides, custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const following = source === 'worked' && !handEdited;
  const firstNo = Math.max(0, ...lockedLots.map((l) => l.lotNo)) + 1;
  const shown: DraftLot[] = useMemo(
    () => (following ? plannedAsDraft(workedLots, openLots, q.data?.suggestedMarket ?? 'GULF', firstNo) : draft),
    [following, workedLots, draft, openLots, firstNo], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const edit = (next: DraftLot[]) => {
    setDraft(next);
    setHandEdited(true);
  };

  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <div className="p-6"><Spinner /></div>;
  const d = q.data;
  const saved = savedLots;
  // everything that will ship: the locked lots and the lots on screen
  const lots: PlannedLot[] = [...savedAsPlanned(lockedLots), ...draftAsPlanned(shown, lines)];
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

  const spec = shown.map((x) => ({ lines: x.lines.filter((l) => l.containers > 0).map((l) => ({ lineId: l.lineId, containers: l.containers })) })).filter((x) => x.lines.length);
  const save = async () => {
    const empty = shown.find((x) => !x.lines.some((l) => l.containers > 0 || (l.quantityMt ?? 0) > 0));
    if (empty) return showError(new Error(`Lot ${empty.lotNo} has nothing in it — add a line or remove the lot`));
    const gone = openLots.filter((o) => !shown.some((x) => x.id === o.id));
    if (gone.length && !window.confirm(`Lot ${gone.map((g) => g.lotNo).join(', ')} will be removed (its uploaded documents move to the order folder). Save?`)) return;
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
      await api.put(`/planning/${id}/lots`, {
        planPct: pct,
        lots: shown.map((x) => ({
          id: x.id,
          lotNo: x.lotNo,
          market: x.market,
          targetShipDate: x.targetShipDate || null,
          period: x.period.trim() || null,
          notes: x.notes.trim() || null,
          lines: x.lines.map((l) => ({ lineId: l.lineId, containers: l.containers, quantityMt: l.quantityMt })),
        })),
      });
      toast.success(`Plan saved: ${lots.length} lots, ${containers} containers`);
      needInit.current = true;
      void qc.invalidateQueries({ queryKey: ['planning', id] });
      void qc.invalidateQueries({ queryKey: ['order-file', id] });
      void qc.invalidateQueries({ queryKey: ['order-files'] });
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  // the plan on screen as Excel, to adjust it there
  const downloadExcel = async () => {
    setBusy('Making the Excel…');
    try {
      const res = await fetch(`/api/planning/${id}/excel`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...opts, ...(spec.length ? { lots: spec } : {}) }),
      });
      if (!res.ok) throw new Error('Could not make the Excel — try again');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Planning ${String(q.data?.order.buyerPoRef ?? q.data?.order.number ?? '')}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };
  // an adjusted Excel back: shown here to check, saved with Save plan
  const uploadExcel = async (file: File | undefined) => {
    if (!file) return;
    setBusy('Reading the Excel…');
    try {
      const r = await api.upload<{ lots: LotSpec; problems: string[] }>(`/planning/${id}/excel/read`, file);
      if (!r.lots.length) throw new Error('No lots found in that file');
      setCustom({ spec: r.lots, file: file.name, problems: r.problems });
      setSource('worked');
      setHandEdited(false);
      toast.success(`${r.lots.length} lots read from ${file.name}`, { description: 'Check them below, then Save plan.' });
    } catch (e) {
      showError(e);
    } finally {
      setBusy(null);
    }
  };

  // what the lots ship of each order line (locked and on-screen lots together)
  const shipped = new Map<string, { mt: number; containers: number; bags: number }>();
  for (const lot of lots)
    for (const l of lot.lines) {
      if (!l.lineId) continue;
      const cur = shipped.get(l.lineId) ?? { mt: 0, containers: 0, bags: 0 };
      shipped.set(l.lineId, { mt: r3(cur.mt + l.quantityMt), containers: cur.containers + l.containers, bags: cur.bags + l.bags });
    }
  // pack × port rows, in PO order
  const rows = lines
    .map((l, i) => ({ l, c: counts[planLines.indexOf(planLines.find((p) => p.lineId === l.lineId) ?? planLines[i])] ?? counts[i], s: shipped.get(l.lineId ?? '') ?? { mt: 0, containers: 0, bags: 0 } }))
    .filter((x) => x.l.quantityMt > 0);
  // per packing: ordered, planned, and whether it stays within the LC tolerance
  const byPacking = [...new Set(rows.map((r) => r.l.packingName ?? '—'))].map((name) => {
    const rs = rows.filter((r) => (r.l.packingName ?? '—') === name);
    const ordered = r3(rs.reduce((s, r) => s + r.l.quantityMt, 0));
    const planned = r3(rs.reduce((s, r) => s + r.s.mt, 0));
    const share = ordered ? (planned / ordered) * 100 : 0;
    return { name, ordered, planned, share, ok: Math.abs(share - 100) <= tol + 1e-9, adjusted: following ? rs.reduce((s, r) => s + (r.c?.adjusted ?? 0), 0) : 0 };
  });
  const sharePct = orderMt ? (planMt / orderMt) * 100 : 0;
  // the plan against the LC (or the usual rules)
  const checks = lotChecks(lots, d.lc.rules, { max: maxLot, hardMax: Math.max(hardMax, maxLot) });
  const grossLimit = d.lc.rules.maxGrossPerContainerMt;
  const grossOver = grossLimit
    ? d.packings
        .filter((p) => {
          const v = pack[p.id];
          const bags = num(v?.bags) || num(p.bagsPerContainer);
          const kg = num(v?.kg) || num(p.netWeightKg);
          return bags > 0 && (bags * (kg + num(p.tareWeightKg))) / 1000 > grossLimit;
        })
        .map((p) => p.name)
    : [];

  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
      <div className="flex flex-wrap items-start gap-3">
        <button type="button" onClick={() => navigate(`/buyer-pos/${id}`)} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to the Buyer PO">
          <ArrowLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[12px] font-medium text-slate-500 uppercase">Step 3 · Planning</div>
          <h1 className="text-xl font-semibold text-slate-900">PO {String(d.order.buyerPoRef ?? d.order.number ?? '')}</h1>
          <div className="text-[13px] text-slate-500">
            As per order {mt(orderMt)} MT → as per plan <b className="text-slate-800">{mt(planMt)} MT</b> ({sharePct.toFixed(2)}%) in <b className="text-slate-800">{containers} containers</b>, {lots.length} lots
            {lots.length ? ` of ${Math.min(...lots.map((l) => l.containers))}–${Math.max(...lots.map((l) => l.containers))} containers` : ''}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void downloadExcel()} disabled={!!busy || !lots.length}>
            <Download className="size-4" /> Excel
          </Button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:bg-slate-50">
            <Upload className="size-4" /> Upload adjusted Excel
            <input
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              disabled={!!busy}
              onChange={(e) => {
                void uploadExcel(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {(source === 'saved' || handEdited) && (
            <Button
              onClick={() => {
                setCustom(null);
                setSource('worked');
                setHandEdited(false);
              }}
              title="Work the lots out again from the settings below (the saved lots are replaced only when you save)"
            >
              <Sparkles className="size-4" /> Work out a new plan
            </Button>
          )}
          {handEdited && openLots.length > 0 && (
            <Button
              variant="ghost"
              onClick={() => {
                setDraft(savedAsDraft(openLots, d.input));
                setSource('saved');
                setHandEdited(false);
              }}
            >
              <RotateCcw className="size-4" /> Undo my changes
            </Button>
          )}
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save plan'}
          </Button>
          {saved.length > 0 && (
            <Button variant="primary" onClick={() => navigate(`/buyer-pos/${id}/packaging`)}>
              Next: Packaging <ArrowRight className="size-4" />
            </Button>
          )}
        </div>
      </div>
      {busy && <Spinner label={busy} />}

      {custom && (
        <div className="flex flex-wrap items-start gap-3 rounded-md bg-violet-50 px-3 py-2 text-[13px] text-violet-900">
          <div className="min-w-0 flex-1">
            Showing the plan from <b>{custom.file}</b> ({custom.spec.length} lots). Check it below and <b>Save plan</b> to use it.
            {custom.problems.length > 0 && (
              <ul className="mt-1 list-disc pl-5 text-amber-800">
                {custom.problems.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={() => setCustom(null)} className="inline-flex items-center gap-1 font-medium hover:underline">
            <X className="size-3.5" /> Back to the worked-out plan
          </button>
        </div>
      )}

      {saved.length > 0 && (
        <p className="rounded-md bg-sky-50 px-3 py-2 text-[13px] text-sky-800">
          {source === 'saved' && !handEdited
            ? `Showing the ${openLots.length} saved lot(s) — change anything in “Lots” below and Save plan. Their booking, checkpoints and documents stay with them.`
            : handEdited
              ? 'You changed the lots by hand — Save plan to keep the changes.'
              : 'Showing a newly worked-out plan; it follows the settings below. Save plan to replace the saved lots (the first ones are reused, so their booking and documents stay).'}
          {lockedLots.length > 0 && ` Lot ${lockedLots.map((l) => l.lotNo).join(', ')} ${lockedLots.length > 1 ? 'have' : 'has'} an invoice or BL and stay${lockedLots.length > 1 ? '' : 's'} locked; the plan covers the rest of the order.`}
        </p>
      )}
      {noPacking.length > 0 && (
        <p className="flex items-start gap-2 rounded-md bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {noPacking.length} PO line(s) have no packing from the master ({typedPackings.join(', ')}). Choose it below in “Container load per packing”, so bags and containers are right.
        </p>
      )}

      {/* the LC: its conditions, and the plan checked against them */}
      <Card className="space-y-2 p-4">
        <div className="text-[13px] font-semibold text-slate-800">
          {d.lc.number ? `LC ${d.lc.number} — conditions the plan follows` : 'No LC yet — the usual rules are used (lots of 22–24 containers, 25 at most, up to 2% extra)'}
        </div>
        {d.lc.number && (
          <ul className="grid gap-x-6 gap-y-1 text-[12.5px] text-slate-700 md:grid-cols-2">
            <li>Tolerance: ±{d.lc.tolerancePct ?? '—'}%</li>
            <li>Containers a lot: {d.lc.rules.maxContainersPerLot ? `${d.lc.rules.maxContainersPerLot} (up to ${d.lc.rules.maxContainersPerLot + 2} as an exception)` : 'not limited — 22–24, 25 at most'}</li>
            {d.lc.rules.maxMtPerShipment && <li>At most {d.lc.rules.maxMtPerShipment} MT a shipment (bill of lading)</li>}
            {d.lc.rules.minMtPerShipment && <li>At least {d.lc.rules.minMtPerShipment} MT a shipment</li>}
            {d.lc.rules.maxGrossPerContainerMt && <li>Gross of a 20&apos; container at most {d.lc.rules.maxGrossPerContainerMt} MT</li>}
            {d.lc.rules.singlePackingPerContainer && <li>One packing style per container</li>}
            <li>Partial shipments: {d.lc.rules.partialShipments === false ? 'NOT allowed' : d.lc.rules.partialShipments ? 'allowed' : '—'}</li>
            {d.lc.latestShipmentDate && (
              <li>
                Latest shipment {d.lc.latestShipmentDate} · LC expires {d.lc.expiryDate ?? '—'}
              </li>
            )}
          </ul>
        )}
        {checks.length ? (
          <ul className="space-y-0.5 text-[12.5px]">
            {checks.map((c, i) => (
              <li key={i} className={c.level === 'error' ? 'text-red-700' : 'text-amber-700'}>
                <AlertTriangle className="mr-1 inline size-3.5" />
                {c.lotNo ? `Lot ${c.lotNo}: ` : ''}
                {c.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12.5px] text-emerald-700">
            <CheckCircle2 className="mr-1 inline size-3.5" /> Every lot meets {d.lc.number ? 'the LC' : 'the usual rules'}.
          </p>
        )}
        {grossOver.length > 0 && <p className="text-[12.5px] text-red-700">Container gross over the LC limit: {grossOver.join(', ')}</p>}
      </Card>

      {/* settings */}
      <Card className="flex flex-wrap items-end gap-5 p-4">
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Ship up to (% of PO)</span>
          <input type="number" step="0.5" className={input} value={pct} onChange={(e) => setPct(num(e.target.value) || 0)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Each packing ± %</span>
          <input type="number" step="0.5" className={input} value={tol} onChange={(e) => setTol(Math.max(0, num(e.target.value)))} />
        </label>
        <div className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Containers a lot: least · aim · most · exception</span>
          <div className="flex gap-1">
            <input type="number" className={`${input} w-14`} title="Least, normally" value={minLot} onChange={(e) => setMinLot(Math.max(1, Math.round(num(e.target.value))))} />
            <input type="number" className={`${input} w-14`} title="Aim (average)" value={aimLot} onChange={(e) => setAimLot(Math.max(1, Math.round(num(e.target.value))))} />
            <input type="number" className={`${input} w-14`} title="Most, normally" value={maxLot} onChange={(e) => setMaxLot(Math.max(1, Math.round(num(e.target.value))))} />
            <input type="number" className={`${input} w-14`} title="Most as an exception" value={hardMax} onChange={(e) => setHardMax(Math.max(1, Math.round(num(e.target.value))))} />
          </div>
        </div>
        <label className="block">
          <span className="mb-1 block text-[12px] font-medium text-slate-600">Fill lots</span>
          <select className="rounded-md border border-slate-300 px-2 py-1 text-[13px]" value={sequence} onChange={(e) => setSequence(e.target.value as 'size' | 'port' | 'order' | 'dispatch')}>
            <option value="size">biggest packing first (40 KG, then 10, 5 …), port by port</option>
            <option value="port">port by port (all packings of a port together)</option>
            <option value="order">in the order of the PO</option>
            <option value="dispatch">dispatch month first</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-1 text-[13px] text-slate-700">
          <input type="checkbox" checked={fitLots} onChange={(e) => setFitLots(e.target.checked)} className="size-4 accent-emerald-600" />
          Fill up to {pct}% with whole containers (each packing ±{tol}%)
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
                    <input
                      className={input}
                      value={v.kg}
                      disabled={num(p.bagKg) > 0}
                      title={num(p.bagKg) > 0 ? 'From the packing master: bag size × bags per master' : undefined}
                      onChange={(e) => setPack((x) => ({ ...x, [p.id]: { ...v, kg: e.target.value } }))}
                    />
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
                <td className="px-4 py-1.5">{kgLabel(b.name)}{b.adjusted ? <span className="ml-2 text-[12px] text-sky-700">({b.adjusted > 0 ? '+' : ''}{b.adjusted} container{Math.abs(b.adjusted) === 1 ? '' : 's'} to reach up to {pct}%)</span> : null}</td>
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
          Containers per packing and port{' '}
          <span className="font-normal text-slate-500">
            {following ? '· whole containers, blue = changed by hand — use − / + to change the worked-out plan' : '· what the lots below ship of each order line (locked lots included)'}
          </span>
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
            {rows.map(({ l, c, s }, i) => (
              <tr key={l.lineId ?? i} className="border-t border-slate-100">
                <td className="px-4 py-1.5">{kgLabel(l.packingName)}</td>
                <td className="px-3 py-1.5">{portName(l.portName ?? '')}</td>
                <td className="px-3 py-1.5 text-right tabular-nums">{mt(l.quantityMt)}</td>
                <td className="px-3 py-1.5 text-right text-slate-500 tabular-nums">{mt(r3((l.quantityMt * pct) / 100))}</td>
                <td className="px-3 py-1">
                  {following && c ? (
                    <div className="flex items-center justify-center gap-1">
                      <button type="button" className="rounded border border-slate-300 p-0.5 hover:bg-slate-100" onClick={() => bump(l.lineId, c.containers, -1)} aria-label="One container less">
                        <Minus className="size-3.5" />
                      </button>
                      <span className={`w-8 text-center font-semibold tabular-nums ${c.byHand ? 'text-sky-700' : ''}`}>{s.containers}</span>
                      {c.adjusted !== 0 && <span className="text-[11px] text-sky-700" title={`Added or dropped to reach up to ${pct}% of the PO, within ±${tol}%`}>{c.adjusted > 0 ? '+' : ''}{c.adjusted}</span>}
                      <button type="button" className="rounded border border-slate-300 p-0.5 hover:bg-slate-100" onClick={() => bump(l.lineId, c.containers, 1)} aria-label="One container more">
                        <Plus className="size-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="text-center font-semibold tabular-nums">{s.containers}</div>
                  )}
                </td>
                <td className={`px-3 py-1.5 text-right font-medium tabular-nums ${s.mt + 0.001 < l.quantityMt * (1 - tol / 100) ? 'text-amber-700' : ''}`} title={s.mt + 0.001 < l.quantityMt * (1 - tol / 100) ? `${mt(r3(l.quantityMt - s.mt))} MT of this line is not in any lot yet` : undefined}>
                  {mt(s.mt)}
                </td>
                <td className="px-4 py-1.5 text-right tabular-nums">{s.bags.toLocaleString('en-IN')}</td>
              </tr>
            ))}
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

      {/* the lots: edit anything, locked (invoiced) lots shown above */}
      <LotEditor draft={shown} onChange={edit} lines={lines} locked={lockedLots} />
      <div className="flex justify-end gap-2">
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save plan'}
        </Button>
      </div>
    </div>
    </div>
  );
}
