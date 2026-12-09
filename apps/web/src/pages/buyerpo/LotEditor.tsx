/**
 * The lots of a plan, editable by hand: lot number, market, ship date, period, notes; per line the
 * containers and (if needed) the MT; move a line to another lot, add or remove lines and lots.
 * Lots with a commercial invoice or BL are shown locked: they are changed on their invoice.
 */
import type { PlanLineInput, PlannedLot } from '@rmm/shared';
import { ArrowRightLeft, Lock, Plus, Trash2 } from 'lucide-react';
import { Link } from 'react-router';
import { Badge, Button, Card } from '../../components/ui';
import { mt, num, portName, r3, type Row } from './common';

export interface DraftLine {
  key: string;
  lineId: string;
  containers: number;
  /** MT typed by hand; null = containers × the line's container load. */
  quantityMt: number | null;
}
export interface DraftLot {
  key: string;
  /** The saved lot it edits (null = a new lot). */
  id: string | null;
  lotNo: number;
  market: 'GULF' | 'EU';
  targetShipDate: string;
  period: string;
  notes: string;
  lines: DraftLine[];
}
export type SavedLot = Row & { id: string; lotNo: number; status: string; locked?: boolean; lines: Row[] };

let seq = 0;
export const newKey = () => `k${++seq}`;

/** "4*10 KGS JUTE BAG…" → "10 KG", "1*40 KGS…" → "40 KG". */
export const kgLabel = (name: string | null) => {
  const s = (name ?? '').replace(/^\s*\d+\s*[x×*]\s*/i, '');
  const m = /(\d{1,3}(?:\.\d+)?)\s*kgs?\b/i.exec(s);
  return m ? `${Number(m[1])} KG` : (name ?? '—');
};

/** MT, bags and containers of one draft line, from the order line it belongs to. */
export function lineFigures(d: DraftLine, l: PlanLineInput | undefined) {
  const load = l?.containerLoadMt && l.containerLoadMt > 0 ? l.containerLoadMt : 23;
  const qty = d.quantityMt ?? r3(d.containers * load);
  const bags = l && l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
  return { qty, bags, load };
}

/** Draft lots as planned lots (for the LC checks and the totals). */
export function draftAsPlanned(draft: DraftLot[], lines: PlanLineInput[]): PlannedLot[] {
  return draft.map((d) => {
    const ls = d.lines.map((x) => {
      const l = lines.find((i) => i.lineId === x.lineId);
      const f = lineFigures(x, l);
      return { ...(l as PlanLineInput), lineId: x.lineId, quantityMt: f.qty, bags: f.bags, containers: x.containers };
    });
    return {
      lotNo: d.lotNo,
      period: d.period || 'No date',
      targetShipDate: d.targetShipDate || null,
      lines: ls,
      quantityMt: r3(ls.reduce((s, l) => s + l.quantityMt, 0)),
      bags: ls.reduce((s, l) => s + l.bags, 0),
      containers: ls.reduce((s, l) => s + l.containers, 0),
    };
  });
}

/** Saved lots as planned lots (the locked ones, for totals and checks). */
export function savedAsPlanned(saved: SavedLot[]): PlannedLot[] {
  return saved.map((s) => ({
    lotNo: s.lotNo,
    period: String(s.period ?? 'No date'),
    targetShipDate: (s.targetShipDate as string) ?? null,
    lines: s.lines.map((l) => ({
      lineId: (l.orderLineId as string) ?? null,
      label: String(l.label ?? ''),
      packingTypeId: (l.packingTypeId as string) ?? null,
      packingName: (l.packingName as string) ?? null,
      packKg: num(l.packKg),
      innerPacks: Number(l.innerPacks ?? 1),
      containerLoadMt: 0,
      portId: (l.portId as string) ?? null,
      portName: (l.portName as string) ?? null,
      dispatchBy: null,
      quantityMt: num(l.quantityMt),
      bags: Number(l.bags ?? 0),
      containers: Number(l.containers ?? 0),
    })),
    quantityMt: num(s.quantityMt),
    bags: s.lines.reduce((t, l) => t + Number(l.bags ?? 0), 0),
    containers: Number(s.containerCount ?? 0),
  }));
}

/** Saved (unlocked) lots as an editable draft. */
export const savedAsDraft = (saved: SavedLot[], input: PlanLineInput[]): DraftLot[] =>
  saved.map((s) => ({
    key: newKey(),
    id: s.id,
    lotNo: s.lotNo,
    market: s.market === 'EU' ? 'EU' : 'GULF',
    targetShipDate: String(s.targetShipDate ?? ''),
    period: String(s.period ?? ''),
    notes: String(s.notes ?? ''),
    lines: s.lines
      .filter((l) => l.orderLineId)
      .map((l) => {
        const containers = Number(l.containers ?? 0);
        const auto = lineFigures({ key: '', lineId: String(l.orderLineId), containers, quantityMt: null }, input.find((i) => i.lineId === l.orderLineId)).qty;
        // the saved MT counts as typed only when it is not containers × load
        return { key: newKey(), lineId: String(l.orderLineId), containers, quantityMt: Math.abs(num(l.quantityMt) - auto) > 0.0005 ? num(l.quantityMt) : null };
      }),
  }));

/** Worked-out lots as a draft; the first ones reuse the saved lots, so their booking and documents stay. */
export function plannedAsDraft(lots: PlannedLot[], reuse: SavedLot[], market: 'GULF' | 'EU', firstNo: number): DraftLot[] {
  return lots.map((lot, i) => ({
    key: newKey(),
    id: reuse[i]?.id ?? null,
    lotNo: firstNo + i,
    market: reuse[i]?.market === 'EU' ? 'EU' : reuse[i]?.market === 'GULF' ? 'GULF' : market,
    targetShipDate: lot.targetShipDate ?? '',
    period: lot.period === 'No date' ? '' : lot.period,
    notes: String(reuse[i]?.notes ?? ''),
    lines: lot.lines.filter((l) => l.lineId).map((l) => ({ key: newKey(), lineId: l.lineId as string, containers: l.containers, quantityMt: null })),
  }));
}

const cell = 'rounded-md border border-slate-300 px-2 py-1 text-[13px] focus:border-emerald-500 focus:outline-none';

export function LotEditor({
  draft,
  onChange,
  lines,
  locked,
  readOnly,
}: {
  draft: DraftLot[];
  onChange: (next: DraftLot[]) => void;
  lines: PlanLineInput[];
  locked: SavedLot[];
  readOnly?: boolean;
}) {
  const lineOf = (id: string) => lines.find((l) => l.lineId === id);
  const setLot = (key: string, patch: Partial<DraftLot>) => onChange(draft.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const setLine = (lotKey: string, lineKey: string, patch: Partial<DraftLine>) =>
    onChange(draft.map((d) => (d.key === lotKey ? { ...d, lines: d.lines.map((x) => (x.key === lineKey ? { ...x, ...patch } : x)) } : d)));
  const removeLine = (lotKey: string, lineKey: string) => onChange(draft.map((d) => (d.key === lotKey ? { ...d, lines: d.lines.filter((x) => x.key !== lineKey) } : d)));
  const nextNo = () => Math.max(0, ...locked.map((l) => l.lotNo), ...draft.map((d) => d.lotNo)) + 1;
  const addLot = (withLine?: DraftLine) => {
    const last = draft[draft.length - 1];
    onChange([...draft, { key: newKey(), id: null, lotNo: nextNo(), market: last?.market ?? 'GULF', targetShipDate: '', period: '', notes: '', lines: withLine ? [withLine] : [] }]);
  };
  const addLine = (lotKey: string, lineId: string) => {
    if (!lineId) return;
    onChange(draft.map((d) => (d.key === lotKey ? { ...d, lines: [...d.lines, { key: newKey(), lineId, containers: 1, quantityMt: null }] } : d)));
  };
  const move = (fromKey: string, line: DraftLine, to: string) => {
    if (to === '__new') {
      const rest = draft.map((d) => (d.key === fromKey ? { ...d, lines: d.lines.filter((x) => x.key !== line.key) } : d));
      const last = rest[rest.length - 1];
      onChange([...rest, { key: newKey(), id: null, lotNo: nextNo(), market: last?.market ?? 'GULF', targetShipDate: '', period: '', notes: '', lines: [line] }]);
      return;
    }
    onChange(
      draft.map((d) => {
        if (d.key === fromKey) return { ...d, lines: d.lines.filter((x) => x.key !== line.key) };
        if (d.key !== to) return d;
        // the same order line already in that lot: add up the containers
        const same = d.lines.find((x) => x.lineId === line.lineId);
        if (!same) return { ...d, lines: [...d.lines, line] };
        const qty = same.quantityMt !== null || line.quantityMt !== null ? r3((same.quantityMt ?? lineFigures(same, lineOf(same.lineId)).qty) + (line.quantityMt ?? lineFigures(line, lineOf(line.lineId)).qty)) : null;
        return { ...d, lines: d.lines.map((x) => (x.key === same.key ? { ...x, containers: x.containers + line.containers, quantityMt: qty } : x)) };
      }),
    );
  };

  const lineName = (l: PlanLineInput | undefined) => (l ? `${kgLabel(l.packingName)} · ${portName(l.portName ?? '') || 'no port'}` : 'Line not on the order');

  return (
    <Card className="overflow-x-auto p-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2.5">
        <span className="text-[13px] font-semibold text-slate-800">Lots</span>
        <span className="text-[12.5px] text-slate-500">
          {readOnly ? 'as worked out — change anything below to edit them by hand' : 'edit anything: lot no., market, ship date, containers, MT; move a line with ⇄'}
        </span>
        {!readOnly && (
          <span className="ml-auto">
            <Button onClick={() => addLot()}>
              <Plus className="size-3.5" /> Add lot
            </Button>
          </span>
        )}
      </div>
      <table className="w-full text-[13px]">
        <thead className="bg-slate-50 text-[12px] text-slate-500">
          <tr>
            <th className="px-3 py-2 text-left">Packing · port</th>
            <th className="px-2 py-2 text-right">Containers</th>
            <th className="px-2 py-2 text-right">MT</th>
            <th className="px-2 py-2 text-right">Bags</th>
            <th className="px-2 py-2 text-left">Move to</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        {locked.map((s) => (
          <tbody key={s.id} className="border-t-2 border-slate-200 bg-slate-50/70 text-slate-500">
            <tr>
              <td colSpan={6} className="px-3 py-2">
                <span className="inline-flex flex-wrap items-center gap-2">
                  <Lock className="size-3.5" />
                  <b className="text-slate-700">Lot {s.lotNo}</b>
                  <span>
                    {Number(s.containerCount)} cont · {mt(num(s.quantityMt))} MT · {String(s.market)}
                    {s.targetShipDate ? ` · ship ${String(s.targetShipDate)}` : ''}
                  </span>
                  <Badge tone="blue">{s.invoiceNumber ? `Invoice ${String(s.invoiceNumber)}` : s.blNumber ? `BL ${String(s.blNumber)}` : 'invoiced'}</Badge>
                  <span className="text-[12px]">locked — change it on</span>
                  {s.commercialInvoiceId ? (
                    <Link to={`/d/commercialInvoices/${String(s.commercialInvoiceId)}`} className="text-[12px] font-medium text-emerald-700 hover:underline">
                      its commercial invoice
                    </Link>
                  ) : (
                    <span className="text-[12px]">its invoice</span>
                  )}
                </span>
              </td>
            </tr>
            {s.lines.map((l) => (
              <tr key={String(l.id)}>
                <td className="px-3 py-1 pl-9">
                  {kgLabel((l.packingName as string) ?? null)} · {portName(String(l.portName ?? ''))}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">{Number(l.containers)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{mt(num(l.quantityMt))}</td>
                <td className="px-2 py-1 text-right tabular-nums">{Number(l.bags).toLocaleString('en-IN')}</td>
                <td colSpan={2} />
              </tr>
            ))}
          </tbody>
        ))}
        {draft.map((d) => {
          const figs = d.lines.map((x) => ({ x, l: lineOf(x.lineId), f: lineFigures(x, lineOf(x.lineId)) }));
          const qty = r3(figs.reduce((s, y) => s + y.f.qty, 0));
          const cont = d.lines.reduce((s, x) => s + x.containers, 0);
          const bags = figs.reduce((s, y) => s + y.f.bags, 0);
          return (
            <tbody key={d.key} className="border-t-2 border-slate-200">
              <tr className="bg-emerald-50/40">
                <td colSpan={6} className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1 font-semibold text-slate-800">
                      Lot
                      <input type="number" min={1} disabled={readOnly} className={`${cell} w-16 text-right`} value={d.lotNo} onChange={(e) => setLot(d.key, { lotNo: Math.max(1, Math.round(num(e.target.value))) })} aria-label="Lot number" />
                    </label>
                    <select disabled={readOnly} className={cell} value={d.market} onChange={(e) => setLot(d.key, { market: e.target.value as 'GULF' | 'EU' })} aria-label="Market">
                      <option value="GULF">Gulf</option>
                      <option value="EU">EU</option>
                    </select>
                    <label className="flex items-center gap-1 text-[12px] text-slate-600">
                      Ship by
                      <input type="date" disabled={readOnly} className={cell} value={d.targetShipDate} onChange={(e) => setLot(d.key, { targetShipDate: e.target.value })} />
                    </label>
                    <input disabled={readOnly} className={`${cell} w-36`} placeholder="Period (Dec 2026 · P1)" value={d.period} onChange={(e) => setLot(d.key, { period: e.target.value })} aria-label="Period" />
                    <input disabled={readOnly} className={`${cell} min-w-40 flex-1`} placeholder="Note on this lot" value={d.notes} onChange={(e) => setLot(d.key, { notes: e.target.value })} aria-label="Note" />
                    <span className="text-[12.5px] text-slate-600 tabular-nums">
                      <b>{cont}</b> cont · <b>{mt(qty)}</b> MT · {bags.toLocaleString('en-IN')} bags
                    </span>
                    {d.id ? <Badge tone="slate">saved</Badge> : <Badge tone="amber">new</Badge>}
                    {!readOnly && (
                      <button type="button" title="Remove this lot" onClick={() => onChange(draft.filter((x) => x.key !== d.key))} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label={`Remove lot ${d.lotNo}`}>
                        <Trash2 className="size-4" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
              {figs.map(({ x, l, f }) => (
                <tr key={x.key} className="border-t border-slate-100">
                  <td className="px-3 py-1 pl-9">{lineName(l)}</td>
                  <td className="px-2 py-1 text-right">
                    <input type="number" min={0} disabled={readOnly} className={`${cell} w-20 text-right tabular-nums`} value={x.containers} onChange={(e) => setLine(d.key, x.key, { containers: Math.max(0, Math.round(num(e.target.value))), quantityMt: null })} aria-label="Containers" />
                  </td>
                  <td className="px-2 py-1 text-right">
                    <input
                      disabled={readOnly}
                      className={`${cell} w-28 text-right tabular-nums ${x.quantityMt !== null ? 'border-sky-400 bg-sky-50' : ''}`}
                      title={x.quantityMt !== null ? 'Typed by hand' : `${x.containers} × ${f.load} MT`}
                      value={x.quantityMt ?? f.qty}
                      onChange={(e) => setLine(d.key, x.key, { quantityMt: e.target.value === '' ? null : num(e.target.value) })}
                      aria-label="MT"
                    />
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums text-slate-600">{f.bags.toLocaleString('en-IN')}</td>
                  <td className="px-2 py-1">
                    {!readOnly && (
                      <label className="inline-flex items-center gap-1 text-slate-500">
                        <ArrowRightLeft className="size-3.5" />
                        <select className={`${cell} py-0.5`} value="" onChange={(e) => e.target.value && move(d.key, x, e.target.value)} aria-label="Move this line to another lot">
                          <option value="">…</option>
                          {draft
                            .filter((o) => o.key !== d.key)
                            .map((o) => (
                              <option key={o.key} value={o.key}>
                                Lot {o.lotNo}
                              </option>
                            ))}
                          <option value="__new">a new lot</option>
                        </select>
                      </label>
                    )}
                  </td>
                  <td className="px-2 py-1 text-right">
                    {!readOnly && (
                      <button type="button" onClick={() => removeLine(d.key, x.key)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" aria-label="Remove this line from the lot">
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {!readOnly && (
                <tr className="border-t border-slate-100">
                  <td colSpan={6} className="px-3 py-1.5 pl-9">
                    <select className={`${cell} py-0.5 text-[12.5px] text-slate-600`} value="" onChange={(e) => addLine(d.key, e.target.value)} aria-label={`Add a line to lot ${d.lotNo}`}>
                      <option value="">+ Add a packing / port to this lot…</option>
                      {lines
                        .filter((l) => l.lineId && l.quantityMt > 0)
                        .map((l) => (
                          <option key={l.lineId} value={l.lineId!}>
                            {lineName(l)} — {mt(l.quantityMt)} MT ordered
                          </option>
                        ))}
                    </select>
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
      {!draft.length && !locked.length && <div className="px-4 py-6 text-center text-[13px] text-slate-500">No lots yet. Work out the plan above or add a lot by hand.</div>}
    </Card>
  );
}
