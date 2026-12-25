/**
 * Sales → Expenses. Every order (PO) with its lots and invoices as a tree, each with the charges booked
 * on it and a tentative costing (cost, cost / MT, cost %), plus the full charge list by category. Add a
 * charge anywhere, with vendor, bill no., GST and bill upload. Company-scoped like the rest of Sales.
 */
import { add, formatAmount } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeIndianRupee, CircleCheck, FileWarning, Hourglass, ListTree, Plus, ReceiptText, Scale, Search, Tags } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Kpi } from '../../components/mis';
import { Button, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { ChargeDetail } from './ChargeDetail';
import { ChargeForm } from './ChargeForm';
import { ChargeListTab } from './ChargeListTab';
import { CostTreeView } from './CostTreeView';
import { allCharges, type ChargeTarget, type ChargeView, type CostTree, type HeadsResponse } from './types';

const rs = (v: string) => `₹ ${formatAmount(v, 0)}`;

export function ExpensesPage() {
  const { session, can } = useSession();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const companyId = session?.activeCompany?.id;
  const tab = params.get('tab') === 'list' ? 'list' : 'tree';
  const focusLot = params.get('lot');
  const focusInvoice = params.get('invoice');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<{ target?: ChargeTarget; charge?: ChargeView } | null>(null);
  const [detail, setDetail] = useState<ChargeView | null>(null);

  const treeQ = useQuery({ queryKey: ['expenses', 'tree', companyId], queryFn: () => api.get<CostTree>('/expenses/tree'), enabled: !!companyId });
  const headsQ = useQuery({ queryKey: ['expenses', 'heads', companyId], queryFn: () => api.get<HeadsResponse>('/expenses/heads'), enabled: !!companyId });
  const tree = treeQ.data;
  const canCreate = can('sales.expenses', 'create');
  const canEdit = can('sales.expenses', 'edit');
  const canDelete = can('sales.expenses', 'delete');

  const kpis = useMemo(() => {
    if (!tree) return null;
    const all = allCharges(tree);
    return {
      paid: add(all.filter((c) => c.status === 'PAID').map((c) => c.amount), 2),
      estimateCost: add(all.filter((c) => c.actual == null).map((c) => c.amount), 2),
    };
  }, [tree]);

  const refresh = (saved?: ChargeView) => {
    void qc.invalidateQueries({ queryKey: ['expenses'] });
    if (saved && detail?.id === saved.id) setDetail(saved);
  };
  const setTab = (t: 'tree' | 'list') => {
    const n = new URLSearchParams(params);
    if (t === 'list') n.set('tab', 'list');
    else n.delete('tab');
    setParams(n, { replace: true });
  };

  return (
    <div>
      <PageHeader
        title="Expenses"
        subtitle="Every charge of every shipment — on its order, lot or invoice — with bills, and the tentative costing it adds up to"
        actions={
          canCreate && tree ? (
            <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setForm({ target: {} })}>
              Add charge
            </Button>
          ) : null
        }
      />
      <div className="space-y-4 p-3 sm:p-5">
        <ErrorBox error={treeQ.error ?? headsQ.error} />
        {treeQ.isLoading && <Spinner />}
        {tree && kpis && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-7">
              <Kpi label="Total cost" value={rs(tree.totals.cost)} sub={tree.totals.estimateOnly ? `tentative · ${tree.totals.estimateOnly} on estimate` : `${tree.totals.count} charges`} icon={<BadgeIndianRupee className="size-4" />} tone="indigo" />
              <Kpi label="Bills received" value={rs(tree.totals.billed)} sub="bill amounts, before GST" icon={<ReceiptText className="size-4" />} tone="sky" />
              <Kpi label="Paid" value={rs(kpis.paid)} icon={<CircleCheck className="size-4" />} tone="emerald" />
              <Kpi label="To pay" value={rs(tree.totals.unpaid)} sub="bill in, not paid" icon={<Hourglass className="size-4" />} tone="amber" />
              <Kpi label="Still on estimate" value={rs(kpis.estimateCost)} sub={`${tree.totals.estimateOnly} charge${tree.totals.estimateOnly === 1 ? '' : 's'}`} icon={<Scale className="size-4" />} tone="violet" />
              <Kpi label="Bills not uploaded" value={String(tree.totals.billsMissing)} sub="bill in / paid, no file" icon={<FileWarning className="size-4" />} tone="rose" />
              <Kpi label="Cost / MT" value={tree.totals.costPerMt ? rs(tree.totals.costPerMt) : '—'} sub={tree.totals.costPct ? `${tree.totals.costPct}% of invoice value` : 'on invoiced MT'} icon={<Tags className="size-4" />} tone="teal" />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-xs">
                <button type="button" onClick={() => setTab('tree')} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium ${tab === 'tree' ? 'bg-brand-700 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                  <ListTree className="size-3.5" /> By order
                </button>
                <button type="button" onClick={() => setTab('list')} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12.5px] font-medium ${tab === 'list' ? 'bg-brand-700 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
                  <Tags className="size-3.5" /> Charge list
                </button>
              </div>
              {tab === 'tree' && (
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-400" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="PO, buyer, invoice, lot, charge, vendor, bill no…" className="field-input w-80 pl-8" aria-label="Search orders and charges" />
                </div>
              )}
              {tab === 'tree' && <span className="text-[11.5px] text-slate-400">Click a row’s arrow to see its charges; click a charge for details and bills.</span>}
            </div>

            {tab === 'tree' ? (
              <CostTreeView tree={tree} search={search} focusLotId={focusLot} focusInvoiceId={focusInvoice} onAdd={canCreate ? (t) => setForm({ target: t }) : undefined} onOpenCharge={setDetail} />
            ) : (
              <ChargeListTab heads={headsQ.data} onAdd={canCreate ? (headId) => setForm({ target: { headId } }) : undefined} />
            )}
          </>
        )}
      </div>

      {detail && tree && (
        <ChargeDetail
          charge={detail}
          tree={tree}
          canEdit={canEdit}
          canDelete={canDelete}
          onEdit={() => setForm({ charge: detail })}
          onClose={() => setDetail(null)}
          onDeleted={() => refresh()}
        />
      )}
      {form && tree && <ChargeForm tree={tree} heads={headsQ.data} target={form.target} charge={form.charge} onClose={() => setForm(null)} onSaved={refresh} />}
    </div>
  );
}
