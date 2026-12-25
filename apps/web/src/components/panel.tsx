/**
 * Slide-over panel, labelled form rows and small stat tiles — used by the Directors' treasury pages and
 * Sales → Expenses for their forms and detail views.
 */
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { popModal, pushModal } from '../lib/modalOpen';

// open panels, newest last — Esc closes only the top one
const openPanels: number[] = [];
let panelSeq = 0;

export function SidePanel({ title, subtitle, onClose, children, footer, wide }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // like Modal: page shortcuts pause while the panel is open (so Esc on a document page does not leave
    // it), and Esc closes the panel. A dropdown inside that handles Esc itself stops it first.
    const me = ++panelSeq;
    openPanels.push(me);
    pushModal();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || openPanels[openPanels.length - 1] !== me) return;
      e.preventDefault();
      close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      openPanels.splice(openPanels.indexOf(me), 1);
      popModal();
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px]" onClick={onClose} />
      <div className={`relative z-10 flex h-full w-full ${wide ? 'max-w-3xl' : 'max-w-xl'} flex-col bg-white shadow-2xl`}>
        <div className="flex items-start gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] font-semibold text-slate-800">{title}</div>
            {subtitle ? <div className="text-[11.5px] text-slate-400">{subtitle}</div> : null}
          </div>
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="size-4.5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">{children}</div>
        {footer ? <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-4 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

export function FormRow({ label, help, children, span2 }: { label: string; help?: ReactNode; children: ReactNode; span2?: boolean }) {
  return (
    <label className={`block ${span2 ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block text-[11.5px] font-medium text-slate-600">{label}</span>
      {children}
      {help ? <span className="mt-0.5 block text-[11px] text-slate-400">{help}</span> : null}
    </label>
  );
}

export function Stat({ label, value, tone = 'text-slate-800' }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
      <div className="text-[10.5px] font-medium tracking-wide text-slate-400 uppercase">{label}</div>
      <div className={`mt-0.5 text-[13.5px] font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
  );
}
