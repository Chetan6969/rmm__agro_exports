/**
 * Directors → Shipment costing (its own page, directors only). Across all companies: which charges hit
 * which order (PO), lot and invoice, and what each shipment is costing — cost, cost / MT, cost % of the
 * invoice value — in US$ or ₹. Read-only; charges are entered in Sales → Expenses.
 */
import { useQuery } from '@tanstack/react-query';
import { BadgeIndianRupee, FileWarning, Hourglass, Percent, ReceiptText, Scale, Search, Tags } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Kpi, Panel, compact } from '../../components/mis';
import { ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { ChargeDetail } from '../expenses/ChargeDetail';
import { CostTreeView, fmtMoney } from '../expenses/CostTreeView';
import type { ChargeView, CostTree } from '../expenses/types';
import { PieDonut } from './charts';
import { NotForYou, useDirectorGate } from './treasury-ui';

type Ccy = 'USD' | 'INR';
interface Costing extends CostTree { companies: { id: string; name: string }[] }

export function CostingPage() {
  const { isDirector } = useDirectorGate();
  const [ccy, setCcy] = useState<Ccy>('USD');
  const [companyId, setCompanyId] = useState('');
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<ChargeView | null>(null);
  const q = useQuery({
    queryKey: ['directors', 'costing', ccy, companyId],
    queryFn: () => api.get<Costing>(`/directors/costing?ccy=${ccy}${companyId ? `&companyId=${companyId}` : ''}`),
    enabled: isDirector,
  });
  const d = q.data;

  const charts = useMemo(() => {
    if (!d) return null;
    const perMt = d.orders
      .filter((o) => o.totals.count > 0 && o.costPerMt)
      .map((o) => ({ name: o.number, value: Number(o.costPerMt) }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 12);
    return {
      byCategory: d.byCategory.map((c) => ({ name: c.category, value: Number(c.cost) })),
      top: d.byHead.slice(0, 10).map((h) => ({ name: h.label.length > 34 ? `${h.label.slice(0, 33)}…` : h.label, value: Number(h.cost) })),
      perMt,
    };
  }, [d]);

  if (!isDirector) return <NotForYou />;
  const sym = ccy === 'USD' ? '$' : '₹';
  // small per-MT figures keep their decimals; big totals are shortened (k / L / Cr)
  const tick = (v: number) => (Math.abs(v) < 100 ? `${sym}${v.toFixed(Math.abs(v) < 10 ? 2 : 0)}` : `${sym}${compact(v)}`);

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-slate-50">
      <PageHeader
        title="Shipment costing"
        subtitle="All companies · directors only — every charge on every order, lot and invoice, and the tentative cost of each shipment"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select className="field-input w-auto text-[12px]" value={companyId} onChange={(e) => setCompanyId(e.target.value)} aria-label="Company">
              <option value="">All companies</option>
              {d?.companies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <div className="flex overflow-hidden rounded-lg border border-slate-200 text-[12px]">
              {(['USD', 'INR'] as const).map((c) => (
                <button key={c} type="button" onClick={() => setCcy(c)} className={`px-3 py-1.5 font-medium ${ccy === c ? 'bg-slate-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
                  {c}
                </button>
              ))}
            </div>
          </div>
        }
      />
      <div className="flex-1 space-y-4 overflow-y-auto p-3 sm:p-5">
        <ErrorBox error={q.error} />
        {q.isLoading && <Spinner />}
        {d && charts && (
          <>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 2xl:grid-cols-6">
              <Kpi label="Total cost" value={fmtMoney(d.totals.cost, ccy)} sub={d.totals.estimateOnly ? `tentative · ${d.totals.estimateOnly} on estimate` : `${d.totals.count} charges`} icon={<BadgeIndianRupee className="size-5" />} tone="indigo" />
              <Kpi label="Bills received" value={fmtMoney(d.totals.billed, ccy)} sub="bill amounts, before GST" icon={<ReceiptText className="size-5" />} tone="sky" />
              <Kpi label="To pay" value={fmtMoney(d.totals.unpaid, ccy)} sub="bill in, not paid" icon={<Hourglass className="size-5" />} tone="amber" />
              <Kpi label="Cost / MT" value={d.totals.costPerMt ? fmtMoney(d.totals.costPerMt, ccy) : '—'} sub={`on ${Number(d.totals.mt).toLocaleString('en-IN', { maximumFractionDigits: 0 })} MT invoiced`} icon={<Scale className="size-5" />} tone="teal" />
              <Kpi label="Cost % of sales" value={d.totals.costPct ? `${d.totals.costPct}%` : '—'} sub={`of ${fmtMoney(d.totals.value, ccy)} invoiced`} icon={<Percent className="size-5" />} tone="violet" />
              <Kpi label="Bills not uploaded" value={String(d.totals.billsMissing)} sub="bill in / paid, no file" icon={<FileWarning className="size-5" />} tone="rose" />
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <Panel title="Cost by category" subtitle="Where the money goes">
                <PieDonut data={charts.byCategory} ccy={ccy} />
              </Panel>
              <Panel title="Top charges" subtitle="Biggest heads across shipments">
                {charts.top.length ? (
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart data={charts.top} layout="vertical" margin={{ left: 8, right: 12 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                      <XAxis type="number" tickFormatter={tick} fontSize={11} />
                      <YAxis type="category" dataKey="name" width={150} fontSize={10.5} />
                      <Tooltip formatter={(v) => fmtMoney(String(v), ccy)} />
                      <Bar dataKey="value" name="Cost" fill="#6366f1" radius={[0, 4, 4, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="py-16 text-center text-[12px] text-slate-400">No charges yet</p>
                )}
              </Panel>
              <Panel title="Cost per MT by order" subtitle="Orders with charges">
                {charts.perMt.length ? (
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart data={charts.perMt} margin={{ left: 0, right: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} />
                      <XAxis dataKey="name" fontSize={10} interval={0} angle={-25} textAnchor="end" height={60} />
                      <YAxis tickFormatter={tick} fontSize={11} />
                      <Tooltip formatter={(v) => `${fmtMoney(String(v), ccy)} / MT`} />
                      <Bar dataKey="value" name="Cost / MT" fill="#14b8a6" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="py-16 text-center text-[12px] text-slate-400">No charges yet</p>
                )}
              </Panel>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="PO, buyer, company, invoice, lot, charge, vendor…" className="field-input w-80 pl-8" aria-label="Search the costing" />
              </div>
              <span className="inline-flex items-center gap-1 text-[11.5px] text-slate-400">
                <Tags className="size-3.5" /> Charges are entered in Sales → Expenses. {ccy === 'USD' ? 'US$ at the market rate of each shipment’s date.' : 'As recorded in ₹.'}
              </span>
            </div>
            <CostTreeView tree={d} search={search} showCompany onOpenCharge={setDetail} />
          </>
        )}
      </div>
      {detail && d && <ChargeDetail charge={detail} tree={d} onClose={() => setDetail(null)} />}
    </div>
  );
}
