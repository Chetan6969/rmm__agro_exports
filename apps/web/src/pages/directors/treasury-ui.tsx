/**
 * Small building blocks shared by the Directors' treasury pages (Dollar hedging, Export interest):
 * a slide-over panel for forms/details, labelled form rows, the directors-only guard, the order /
 * invoice / company pickers' data, and number/date formatting.
 */
import { formatAmount } from '@rmm/shared';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';

export type Row = Record<string, unknown>;

export interface Lookups {
  orders: { id: string; number: string; company_id: string; company: string; buyer: string; currency: string; mt: string; value: string; status: string }[];
  invoices: { id: string; number: string; company_id: string; company: string; buyer: string; currency: string; amount: string; mt: string; order_id: string | null; order_number: string | null; bl_date: string | null }[];
  companies: { id: string; name: string }[];
}

/** Orders, invoices and companies for the pickers (directors-only endpoint, all companies). */
export function useLookups(enabled = true) {
  return useQuery({ queryKey: ['directors', 'lookups'], queryFn: () => api.get<Lookups>('/directors/lookups'), enabled, staleTime: 60_000 });
}

/** The page is for directors only — everyone else sees the same "not found" as an unknown address. */
export function useDirectorGate() {
  const { session } = useSession();
  return { session, isDirector: !!session?.user && !!session?.isDirector };
}

export function NotForYou() {
  return (
    <div className="flex flex-1 items-center justify-center bg-slate-50 p-6 text-slate-400">
      <div className="text-center">
        <div className="text-sm font-medium text-slate-500">Page not found</div>
        <div className="mt-1 text-[12px]">Reload the page. If it was just updated, a hard refresh (Ctrl+F5) loads the new version.</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ formatting

export const txt = (v: unknown) => {
  const s = v == null ? '' : String(v);
  return s.trim() === '' ? '—' : s;
};
export const dmy = (v: unknown) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
/** "USD 1,25,000.00"-style amount in a currency, 2 decimals. */
export const amt = (v: unknown, ccy?: unknown, scale = 2) => (v == null || String(v).trim() === '' ? '—' : `${ccy ? `${String(ccy)} ` : ''}${formatAmount(String(v), scale)}`);
/** ₹ amount, 0 decimals, with a sign colour helper for gains/losses. */
export const inr = (v: unknown) => (v == null || String(v).trim() === '' ? '—' : `₹ ${formatAmount(String(v), 0)}`);
export const signTone = (v: unknown) => (Number(v ?? 0) > 0 ? 'text-emerald-700' : Number(v ?? 0) < 0 ? 'text-rose-600' : 'text-slate-600');
export const todayIso = () => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------ layout

/** Right-hand slide-over panel (forms and record details), closed by the backdrop or ✕. */
export function SidePanel({ title, subtitle, onClose, children, footer, wide }: { title: ReactNode; subtitle?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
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

/** A labelled form control with optional help text. */
export function FormRow({ label, help, children, span2 }: { label: string; help?: ReactNode; children: ReactNode; span2?: boolean }) {
  return (
    <label className={`block ${span2 ? 'sm:col-span-2' : ''}`}>
      <span className="mb-1 block text-[11.5px] font-medium text-slate-600">{label}</span>
      {children}
      {help ? <span className="mt-0.5 block text-[11px] text-slate-400">{help}</span> : null}
    </label>
  );
}

/** A labelled read-only value. */
export function Stat({ label, value, tone = 'text-slate-800' }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
      <div className="text-[10.5px] font-medium tracking-wide text-slate-400 uppercase">{label}</div>
      <div className={`mt-0.5 text-[13.5px] font-semibold tabular-nums ${tone}`}>{value}</div>
    </div>
  );
}

/** Pick an order (grouped label "number · buyer · company"). */
export function OrderSelect({ value, onChange, lookups, currency, disabled }: { value: string; onChange: (v: string) => void; lookups?: Lookups; currency?: string; disabled?: boolean }) {
  const orders = (lookups?.orders ?? []).filter((o) => !currency || !o.currency || o.currency === currency);
  return (
    <select className="field-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">— not linked —</option>
      {orders.map((o) => (
        <option key={o.id} value={o.id}>
          {o.number} · {o.buyer} · {o.company} · {formatAmount(o.mt || '0', 0)} MT
        </option>
      ))}
    </select>
  );
}

/** Pick an export invoice. */
export function InvoiceSelect({ value, onChange, lookups, orderId, disabled }: { value: string; onChange: (v: string) => void; lookups?: Lookups; orderId?: string; disabled?: boolean }) {
  const invoices = (lookups?.invoices ?? []).filter((i) => !orderId || i.order_id === orderId);
  return (
    <select className="field-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">— not linked —</option>
      {invoices.map((i) => (
        <option key={i.id} value={i.id}>
          {i.number} · {i.buyer} · {i.currency} {formatAmount(i.amount || '0', 0)}
        </option>
      ))}
    </select>
  );
}

export function CompanySelect({ value, onChange, lookups, disabled }: { value: string; onChange: (v: string) => void; lookups?: Lookups; disabled?: boolean }) {
  return (
    <select className="field-input" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      <option value="">— from the linked order / invoice —</option>
      {(lookups?.companies ?? []).map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
}
