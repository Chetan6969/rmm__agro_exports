/**
 * The charge list: one folding table per cost category (13), one search box over all of them. Each row
 * shows how often the charge was used and what it has cost so far, with "Add" to book it straight away.
 */
import { formatAmount } from '@rmm/shared';
import { ChevronDown, ChevronRight, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { HeadsResponse } from './types';

export function ChargeListTab({ heads, onAdd }: { heads?: HeadsResponse; onAdd?: (headId: string) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const needle = q.trim().toLowerCase();
  const groups = useMemo(
    () =>
      (heads?.categories ?? []).map((g) => ({
        ...g,
        shown: g.heads.filter((h) => !needle || `${h.name} ${h.code ?? ''} ${g.category}`.toLowerCase().includes(needle)),
        spent: g.heads.reduce((t, h) => t + Number(h.spent), 0),
        used: g.heads.reduce((t, h) => t + h.used, 0),
      })),
    [heads, needle],
  );
  const total = groups.reduce((t, g) => t + g.heads.length, 0);
  const toggle = (c: string) => setOpen((s) => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const allOpen = groups.every((g) => open.has(g.category));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${total} charges…`} className="field-input w-72 pl-8" aria-label="Search the charge list" />
        </div>
        <button type="button" onClick={() => setOpen(allOpen ? new Set() : new Set(groups.map((g) => g.category)))} className="text-[12px] font-medium text-brand-700 hover:underline">
          {allOpen ? 'Fold all' : 'Open all'}
        </button>
        <Link to="/m/chargeHeads" className="ml-auto text-[12px] text-slate-500 hover:text-brand-700 hover:underline">
          Add / rename charges in Masters → Charge heads
        </Link>
      </div>
      {groups.map((g) => {
        if (needle && g.shown.length === 0) return null;
        const isOpen = !!needle || open.has(g.category);
        return (
          <section key={g.category} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <button type="button" onClick={() => toggle(g.category)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-slate-50" aria-expanded={isOpen}>
              {isOpen ? <ChevronDown className="size-4 text-slate-400" /> : <ChevronRight className="size-4 text-slate-400" />}
              <span className="text-[13px] font-semibold text-slate-800">{g.category}</span>
              <span className="text-[11.5px] text-slate-400">
                {needle ? `${g.shown.length} of ${g.heads.length}` : g.heads.length} charges
              </span>
              <span className="ml-auto text-[11.5px] text-slate-500 tabular-nums">
                {g.used ? `used ${g.used}× · ₹ ${formatAmount(String(Math.round(g.spent)), 0)}` : 'not used yet'}
              </span>
            </button>
            {isOpen && (
              <table className="w-full border-t border-slate-100 text-[12.5px]">
                <thead>
                  <tr className="bg-slate-50 text-left text-[10.5px] tracking-wide text-slate-400 uppercase">
                    <th className="py-1.5 pr-2 pl-4">Charge</th>
                    <th className="py-1.5 pr-2">Code</th>
                    <th className="py-1.5 pr-2">Basis</th>
                    <th className="py-1.5 pr-2 text-right">Default rate</th>
                    <th className="py-1.5 pr-2 text-right">Used</th>
                    <th className="py-1.5 pr-2 text-right">Spent</th>
                    <th className="w-16 py-1.5" />
                  </tr>
                </thead>
                <tbody>
                  {g.shown.map((h) => (
                    <tr key={h.id} className="border-t border-slate-100 hover:bg-slate-50/70">
                      <td className="py-1.5 pr-2 pl-4 text-slate-800">{h.name}</td>
                      <td className="py-1.5 pr-2 text-[11.5px] text-slate-400">{h.code ?? ''}</td>
                      <td className="py-1.5 pr-2 text-slate-500">{h.unit}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums text-slate-500">{Number(h.defaultAmount) ? `₹ ${formatAmount(h.defaultAmount)}` : '—'}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{h.used || '—'}</td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{Number(h.spent) ? `₹ ${formatAmount(h.spent, 0)}` : '—'}</td>
                      <td className="py-1.5 pr-2 text-right">
                        {onAdd && (
                          <button type="button" onClick={() => onAdd(h.id)} className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-brand-700 hover:bg-brand-50">
                            <Plus className="size-3" /> Add
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        );
      })}
    </div>
  );
}
