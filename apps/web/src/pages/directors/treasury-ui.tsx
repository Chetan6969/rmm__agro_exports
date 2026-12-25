/**
 * Small building blocks shared by the Directors' treasury pages (Dollar hedging, Export interest):
 * a slide-over panel for forms/details, labelled form rows, the directors-only guard, the order /
 * invoice / company pickers' data, and number/date formatting.
 */
import { formatAmount } from '@rmm/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
export { FormRow, SidePanel, Stat } from '../../components/panel';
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

/** A labelled form control with optional help text. */

/** A labelled read-only value. */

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
