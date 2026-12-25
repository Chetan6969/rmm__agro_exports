/**
 * "Expenses" row on a commercial invoice: how many charges are booked on this invoice (directly or on
 * the lot it was made for) and what they add up to, a link to them in Sales → Expenses, and
 * "+ Add expense", which opens the charge form right here with this invoice already picked.
 */
import { add, formatAmount } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Wallet } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { ChargeForm } from './ChargeForm';
import type { ChargeTarget, ChargeView, CostTree, HeadsResponse } from './types';

/** This invoice's charges and where a new one should go (its order, and its lot when the lot is its alone). */
export function invoiceCharges(tree: CostTree, invoiceId: string): { charges: ChargeView[]; target: ChargeTarget } {
  for (const o of tree.orders) {
    const lot = o.lots.find((l) => l.invoice?.id === invoiceId);
    if (lot) return { charges: lot.charges, target: { orderId: o.id, shipmentId: lot.id, invoiceId } };
    const inv = o.invoices.find((i) => i.id === invoiceId);
    if (inv) return { charges: inv.charges, target: { orderId: o.id, invoiceId } };
  }
  const loose = tree.looseInvoices.find((i) => i.id === invoiceId);
  return { charges: loose?.charges ?? [], target: { orderId: null, invoiceId } };
}

export function InvoiceExpensesPanel({ invoiceId, dirty }: { invoiceId: string; dirty?: boolean }) {
  const { session, can } = useSession();
  const qc = useQueryClient();
  const companyId = session?.activeCompany?.id;
  const allowed = can('sales.expenses', 'view');
  const [open, setOpen] = useState(false);
  const treeQ = useQuery({ queryKey: ['expenses', 'tree', companyId], queryFn: () => api.get<CostTree>('/expenses/tree'), enabled: allowed && !!companyId });
  const headsQ = useQuery({ queryKey: ['expenses', 'heads', companyId], queryFn: () => api.get<HeadsResponse>('/expenses/heads'), enabled: allowed && !!companyId && open });
  const mine = useMemo(() => (treeQ.data ? invoiceCharges(treeQ.data, invoiceId) : null), [treeQ.data, invoiceId]);
  if (!allowed) return null;

  const list = mine?.charges ?? [];
  const total = add(list.map((c) => c.amount), 2);
  const onEstimate = list.filter((c) => c.actual == null && c.status === 'ESTIMATE').length;
  return (
    <section className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-emerald-200 bg-emerald-50/60 px-4 py-2.5 text-[13px]">
      <Wallet className="size-4 text-emerald-700" />
      <span className="font-medium">Expenses</span>
      <span className="flex flex-wrap items-center gap-1.5">
        {treeQ.isLoading ? (
          <span className="text-slate-400">loading…</span>
        ) : list.length ? (
          <Link to={`/expenses?invoice=${invoiceId}`} className="rounded border border-emerald-200 bg-white px-1.5 py-0.5 text-[12px] text-emerald-800 hover:bg-emerald-100" title="See them in Sales → Expenses">
            {list.length} charge{list.length === 1 ? '' : 's'} · ₹ {formatAmount(total, 0)}
            {onEstimate ? <span className="ml-1 text-amber-700">(tentative)</span> : null}
          </Link>
        ) : (
          <span className="text-slate-400">none yet</span>
        )}
      </span>
      {can('sales.expenses', 'create') && treeQ.data && (
        <Button
          className="ml-auto"
          variant="primary"
          icon={<Plus className="size-3.5" />}
          disabled={dirty}
          title={dirty ? 'Save your changes first' : 'Add a charge (transport, CHA, THC, certificates, bank…) to this invoice'}
          onClick={() => setOpen(true)}
        >
          Add expense
        </Button>
      )}
      {open && treeQ.data && mine && (
        <ChargeForm
          tree={treeQ.data}
          heads={headsQ.data}
          target={mine.target}
          onClose={() => setOpen(false)}
          onSaved={() => void qc.invalidateQueries({ queryKey: ['expenses'] })}
        />
      )}
    </section>
  );
}
