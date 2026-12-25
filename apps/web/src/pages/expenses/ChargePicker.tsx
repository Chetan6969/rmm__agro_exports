/**
 * Searchable charge dropdown, grouped by the 13 cost categories. Type to filter by name, code or
 * category; ↑ / ↓ to move, Enter to pick, Esc to close.
 */
import { ChevronDown, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { HeadItem, HeadsResponse } from './types';

export interface PickedHead extends HeadItem { category: string }

export function ChargePicker({ heads, value, onPick, disabled, autoFocus }: { heads?: HeadsResponse; value: { id: string | null; label: string }; onPick: (h: PickedHead) => void; disabled?: boolean; autoFocus?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (heads?.categories ?? [])
      .map((g) => ({
        category: g.category,
        heads: g.heads.filter((h) => !needle || `${h.name} ${h.code ?? ''} ${g.category}`.toLowerCase().includes(needle)),
      }))
      .filter((g) => g.heads.length > 0);
  }, [heads, q]);
  const flat = useMemo(() => groups.flatMap((g) => g.heads.map((h) => ({ ...h, category: g.category }))), [groups]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  useEffect(() => {
    if (open) setTimeout(() => input.current?.focus(), 0);
  }, [open]);
  useEffect(() => {
    if (autoFocus && !value.id && !value.label) setOpen(true);
    // only on mount
  }, []);
  useEffect(() => setActive(0), [q]);

  const pick = (h: PickedHead) => {
    onPick(h);
    setOpen(false);
    setQ('');
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (flat[active]) pick(flat[active]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
    }
  };

  let i = -1;
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className="field-input flex w-full items-center justify-between gap-2 text-left disabled:cursor-not-allowed"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <span className={value.label ? 'truncate text-slate-800' : 'text-slate-400'}>{value.label || 'Pick a charge…'}</span>
        <ChevronDown className="size-3.5 shrink-0 text-slate-400" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full min-w-[320px] rounded-lg border border-slate-200 bg-white shadow-xl">
          <div className="relative border-b border-slate-100 p-2">
            <Search className="pointer-events-none absolute top-1/2 left-4 size-3.5 -translate-y-1/2 text-slate-400" />
            <input
              ref={input}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={onKey}
              placeholder="Search charges… (e.g. THC, CHA, phyto, bag)"
              className="field-input pl-7 text-[12.5px]"
              aria-label="Search charges"
            />
          </div>
          <div className="max-h-80 overflow-y-auto py-1" role="listbox">
            {!heads && <div className="px-3 py-4 text-center text-[12px] text-slate-400">Loading charges…</div>}
            {heads && groups.length === 0 && <div className="px-3 py-4 text-center text-[12px] text-slate-400">No charge matches “{q}”. Add it in Masters → Charge heads.</div>}
            {groups.map((g) => (
              <div key={g.category}>
                <div className="sticky top-0 bg-slate-50 px-3 py-1 text-[10.5px] font-semibold tracking-wide text-slate-500 uppercase">{g.category}</div>
                {g.heads.map((h) => {
                  i += 1;
                  const idx = i;
                  const on = idx === active;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      onMouseEnter={() => setActive(idx)}
                      onClick={() => pick({ ...h, category: g.category })}
                      className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-[12.5px] ${on ? 'bg-brand-50 text-brand-800' : 'text-slate-700'} ${value.id === h.id ? 'font-semibold' : ''}`}
                    >
                      <span className="truncate">{h.name}</span>
                      <span className="shrink-0 text-[10.5px] text-slate-400">{h.unit}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
