/**
 * A board section that stays folded until asked for: header (title + one-line summary) and a
 * "View …" button; the body renders only when open. Each section remembers whether it was left open
 * (localStorage, per browser), so the board opens the way the director last left it.
 */
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';

const storageKey = (id: string) => `directors.section.${id}`;

function initialOpen(id: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(storageKey(id));
    return v == null ? fallback : v === '1';
  } catch {
    return fallback;
  }
}

export function Collapsible({
  id,
  title,
  summary,
  openLabel = 'View',
  right,
  defaultOpen = false,
  children,
}: {
  /** Stable key for remembering the open state. */
  id: string;
  title: string;
  summary?: ReactNode;
  /** Button text while folded, e.g. "View invoice lifecycle". */
  openLabel?: string;
  /** Extra header controls (search, export…) — shown only while open. */
  right?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => initialOpen(id, defaultOpen));
  const toggle = () =>
    setOpen((o) => {
      const next = !o;
      try {
        localStorage.setItem(storageKey(id), next ? '1' : '0');
      } catch {
        /* private mode — the toggle still works for this visit */
      }
      return next;
    });

  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold text-slate-800">{title}</h2>
          {summary ? <p className="text-[11.5px] text-slate-400">{summary}</p> : null}
        </div>
        {open ? right : null}
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[12px] font-medium transition ${open ? 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50' : 'border-brand-200 bg-brand-50 text-brand-700 hover:bg-brand-100'}`}
        >
          {open ? (
            <>
              Hide <ChevronUp className="size-3.5" />
            </>
          ) : (
            <>
              {openLabel} <ChevronDown className="size-3.5" />
            </>
          )}
        </button>
      </div>
      {open ? <div className="border-t border-slate-100 p-4">{children}</div> : null}
    </section>
  );
}
