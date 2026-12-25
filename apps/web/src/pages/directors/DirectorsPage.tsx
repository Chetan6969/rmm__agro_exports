/**
 * Hidden "Directors" board — payments & order pipeline, for people on the directors allowlist only.
 * Access is enforced by the API (every /directors route returns 404 to non-directors) and again here
 * (the page refuses to render unless session.isDirector). Super admins / admins are NOT directors by
 * default, so they never see this screen or its data.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { AlertTriangle, Banknote, CalendarClock, Coins, Download, Package, Search, Ship, TrendingUp, Users, Wallet } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { useSession } from '../../lib/session';
import { COLORS, Kpi, money, num, Panel } from '../../components/mis';
import { HBar, SimpleTable } from '../../components/MisPage';
import { Button, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { CountryBubbles, MonthlyBars3D, PieDonut, TrendBars, type GeoCountry, type GeoSeries, type TrendMonth } from './charts';
import { Collapsible } from './Collapsible';
import { DetailDrawer, type View } from './DetailDrawer';

type Bucket = { bucket: string; count: number; pending_rpt?: string; qty_mt?: string; containers?: number };
interface Dashboard {
  currency: 'USD' | 'INR';
  receivables: {
    buckets: Bucket[];
    invoiced_rpt: string;
    received_rpt: string;
    /** Unpaid on DISPATCHED invoices only (goods left the factory). */
    outstanding_rpt: string;
    /** Unpaid on invoices whose goods have not left the factory yet. */
    not_dispatched_rpt: string;
    not_dispatched_count: number;
    dueList: Record<string, unknown>[];
  };
  pipeline: Bucket[];
  unactioned: { total: { count: number; value_rpt: string; qty_mt: string }; orders: Record<string, unknown>[] };
  byCompany: { company: string; invoiced_rpt: number; received_rpt: number; outstanding_rpt: number; pipeline_mt: number }[];
  costs: { total_rpt: string; byCategory: { name: string; value: number }[] };
}
interface Member { userId: string; username: string; fullName: string; addedAt: string }
interface Geo { currency: 'USD' | 'INR'; countries: GeoCountry[]; money: GeoSeries; goods: GeoSeries }
interface Analytics {
  currency: 'USD' | 'INR';
  counts: { invoices: number; buyers: number; orders: number };
  topBuyers: { name: string; value: number; invoices: number }[];
  byProduct: { name: string; mt: number; value: number }[];
  monthly: TrendMonth[];
}

/** Small two-way segmented toggle (Money / Goods) used on the country charts. */
function Seg({ value, onChange }: { value: 'money' | 'goods'; onChange: (v: 'money' | 'goods') => void }) {
  return (
    <div className="flex overflow-hidden rounded-md border border-slate-200 text-[11px]">
      {(['money', 'goods'] as const).map((k) => (
        <button key={k} onClick={() => onChange(k)} className={`px-2.5 py-1 font-medium ${value === k ? 'bg-slate-700 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
          {k === 'money' ? 'Money' : 'Goods'}
        </button>
      ))}
    </div>
  );
}

const RECV_BUCKETS: { key: string; label: string; tone?: string }[] = [
  { key: 'overdue', label: 'Overdue', tone: 'text-rose-600' },
  { key: 'd7', label: 'Due ≤ 7 days', tone: 'text-amber-600' },
  { key: 'd14', label: 'Due ≤ 14 days' },
  { key: 'd30', label: 'Due ≤ 30 days' },
  { key: 'd90', label: 'Due ≤ 90 days' },
  { key: 'later', label: 'Later (> 90 days)' },
  { key: 'undated', label: 'No due date set' },
];
const PIPE_BUCKETS: { key: string; label: string }[] = [
  { key: 'overdue', label: 'Overdue (not shipped)' },
  { key: 'm1', label: 'Next 30 days' },
  { key: 'm2', label: '31–60 days' },
  { key: 'm3', label: '61–90 days' },
  { key: 'later', label: 'Later (> 90 days)' },
  { key: 'undated', label: 'No target date' },
];

export function DirectorsPage() {
  const { session } = useSession();
  const [ccy, setCcy] = useState<'USD' | 'INR'>('USD');
  const isDirector = !!session?.isDirector;
  const [bubbleMetric, setBubbleMetric] = useState<'money' | 'goods'>('money');
  const [barMetric, setBarMetric] = useState<'money' | 'goods'>('money');
  const q = useQuery({
    queryKey: ['directors', 'dashboard', ccy, session?.activeCompany?.id],
    queryFn: () => api.get<Dashboard>(`/directors/dashboard?ccy=${ccy}`),
    enabled: isDirector && !!session?.activeCompany,
  });
  const geo = useQuery({
    queryKey: ['directors', 'geo', ccy, session?.activeCompany?.id],
    queryFn: () => api.get<Geo>(`/directors/geo?ccy=${ccy}`),
    enabled: isDirector && !!session?.activeCompany,
  });
  const an = useQuery({
    queryKey: ['directors', 'analytics', ccy, session?.activeCompany?.id],
    queryFn: () => api.get<Analytics>(`/directors/analytics?ccy=${ccy}`),
    enabled: isDirector && !!session?.activeCompany,
  });
  // The per-invoice master list (same query the life-cycle panel uses — React Query dedupes it).
  // Most drill-downs (KPIs, charts, by-company) are just filtered views of these rows.
  const lc = useQuery({
    queryKey: ['directors', 'lifecycle', session?.activeCompany?.id],
    queryFn: () => api.get<{ rows: Record<string, unknown>[] }>('/directors/lifecycle'),
    enabled: isDirector && !!session?.activeCompany,
  });

  // Click-to-drill drawer: a back-stack of views (list → invoice → back).
  const [stack, setStack] = useState<View[]>([]);
  const open = (v: View) => setStack((s) => [...s, v]);

  // Hard client-side guard (the API enforces it too): non-directors never see this board.
  if (!session?.user || !isDirector) {
    return (
      <div className="flex flex-1 items-center justify-center bg-slate-50 p-6 text-slate-400">
        <div className="text-center">
          <div className="text-sm font-medium text-slate-500">Page not found</div>
          <div className="mt-1 text-[12px]">Reload the page. If it was just updated, a hard refresh (Ctrl+F5) loads the new version.</div>
        </div>
      </div>
    );
  }

  if (!session.activeCompany) {
    return <div className="p-6"><ErrorBox error={new Error('Select a company first (Alt+C).')} /></div>;
  }

  const d = q.data;
  const bucketOf = (list: Bucket[], key: string) => list.find((b) => b.bucket === key);
  const recvTotal = (key: string) => num(bucketOf(d?.receivables.buckets ?? [], key)?.pending_rpt);
  const invoiced = num(d?.receivables.invoiced_rpt);
  const received = num(d?.receivables.received_rpt);
  // Outstanding counts only invoices whose goods have left the factory; the rest is "not yet dispatched".
  const outstanding = num(d?.receivables.outstanding_rpt);
  const notDispatched = num(d?.receivables.not_dispatched_rpt);
  const notDispatchedCount = d?.receivables.not_dispatched_count ?? 0;
  const dueSoon = recvTotal('d7') + recvTotal('d14') + recvTotal('d30');
  const overdue = recvTotal('overdue');
  const pipeMt = (d?.pipeline ?? []).reduce((s, b) => s + num(b.qty_mt), 0);
  const pipeCntr = (d?.pipeline ?? []).reduce((s, b) => s + (b.containers ?? 0), 0);
  const a = an.data;
  const mt = (v: number) => `${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })} MT`;
  const totalCost = num(d?.costs?.total_rpt);
  const netMargin = invoiced - totalCost;
  const costByCategory = (d?.costs?.byCategory ?? []).map((c) => ({ name: c.name, value: c.value }));
  // Received + Outstanding (incl. overdue) + Not yet dispatched = everything invoiced.
  const paymentStatus = [
    { name: 'Received', value: received },
    { name: 'Outstanding', value: Math.max(0, outstanding - overdue) },
    { name: 'Overdue', value: overdue },
    { name: 'Not yet dispatched', value: Math.max(0, notDispatched) },
  ];
  // Export value by country (top 7 + Other), for the donut.
  const countryValue = (geo.data?.countries ?? []).map((c) => ({ name: c.country, value: c.invoiced_rpt })).filter((c) => c.value > 0.5).sort((x, y) => y.value - x.value);
  const countryTop = countryValue.slice(0, 7);
  const countryRest = countryValue.slice(7);
  if (countryRest.length) countryTop.push({ name: `Other (${countryRest.length})`, value: countryRest.reduce((s, c) => s + c.value, 0) });

  // ---- Drill-downs. Most are a filtered view of the per-invoice master rows (`lifeRows`). Each
  //      invoice row carries invoice_amount + received, so outstanding is amount − received.
  const lifeRows = lc.data?.rows ?? [];
  const outstandingOf = (r: Record<string, unknown>) => num(r.invoice_amount) - num(r.received);
  /** Same rule as the server: goods left the factory (dispatch date on the invoice/lot, or BL/LEO). */
  const isDispatched = (r: Record<string, unknown>) => r.dispatched === true || r.dispatched === 't';
  const dispatchedOutstanding = lifeRows.filter((r) => isDispatched(r) && outstandingOf(r) > 0.005);
  const notDispatchedRows = lifeRows.filter((r) => !isDispatched(r) && outstandingOf(r) > 0.005);
  const openInvoiceList = (title: string, rows: Record<string, unknown>[], mapAmount?: (r: Record<string, unknown>) => unknown) =>
    open({ kind: 'list', title, subtitle: `${rows.length} invoice(s)`, rowKind: 'invoices', rows: rows.map((r) => ({ id: r.id, invoice_number: r.invoice_number, company: r.company, buyer: r.buyer, quantity_mt: r.quantity_mt, amount: mapAmount ? mapAmount(r) : r.invoice_amount, currency: r.currency })) });
  const openCountry = (country: string) => {
    const key = country.replace(/\s*\(\d+\)\s*$/, '').trim().toLowerCase(); // strip "Other (n)"
    if (country.toLowerCase().startsWith('other')) return;
    openInvoiceList(country, lifeRows.filter((r) => String(r.destination ?? '').toLowerCase().includes(key)));
  };
  const openBuyer = (buyer: string) => openInvoiceList(buyer, lifeRows.filter((r) => String(r.buyer ?? '') === buyer));
  // Due-list rows already carry their invoice id; classify each into a receivables bucket by its days.
  const dueRows = (d?.receivables.dueList ?? []) as Record<string, unknown>[];
  const dueBucketOf = (r: Record<string, unknown>) => {
    if (r.due_date == null) return 'undated';
    const n = Number(r.days);
    if (n < 0) return 'overdue';
    if (n <= 7) return 'd7';
    if (n <= 14) return 'd14';
    if (n <= 30) return 'd30';
    if (n <= 90) return 'd90';
    return 'later';
  };
  const openDueBucket = (key: string, label: string) =>
    open({ kind: 'list', title: `Receivables · ${label}`, rowKind: 'invoices', rows: dueRows.filter((r) => dueBucketOf(r) === key).map((r) => ({ id: r.id, invoice_number: r.number, company: r.company, buyer: r.buyer, quantity_mt: '', amount: r.pending, currency: r.currency })) });
  const openPipeline = (key: string, label: string) => open({ kind: 'list', title: `Pipeline · ${label}`, rowKind: 'lots', source: { type: 'pipeline', key } });
  const openProduct = (product: string) => open({ kind: 'list', title: product, rowKind: 'invoices', source: { type: 'product', key: product } });

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-slate-50">
      <PageHeader
        title="Directors board"
        subtitle={`All companies combined · confidential — directors only`}
        actions={
          <div className="flex overflow-hidden rounded-lg border border-slate-200 text-[12px]">
            {(['USD', 'INR'] as const).map((c) => (
              <button key={c} onClick={() => setCcy(c)} className={`px-3 py-1.5 font-medium ${ccy === c ? 'bg-slate-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>{c}</button>
            ))}
          </div>
        }
      />
      <div className="flex-1 overflow-y-auto">
        {q.isLoading || !d ? (
          q.error ? <div className="p-6"><ErrorBox error={q.error} /></div> : <Spinner label="Loading…" />
        ) : (
          <div className="space-y-4 p-4 sm:p-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 xl:grid-cols-4">
              <Kpi label="Export value" value={money(invoiced, ccy)} tone="indigo" icon={<Banknote className="size-5" />} sub={`${a?.counts.invoices ?? 0} invoices billed`} onClick={() => openInvoiceList('All export invoices', lifeRows)} />
              <Kpi label="Received so far" value={money(received, ccy)} tone="emerald" icon={<Wallet className="size-5" />} sub={invoiced > 0 ? `${Math.round((received / invoiced) * 100)}% collected` : 'Payments recorded'} onClick={() => openInvoiceList('Invoices with money received', lifeRows.filter((r) => num(r.received) > 0.005), (r) => r.received)} />
              <Kpi
                label="Outstanding"
                value={money(outstanding, ccy)}
                tone="sky"
                icon={<CalendarClock className="size-5" />}
                sub={`Dispatched goods · ${money(dueSoon, ccy)} due in 30d${notDispatched > 0.5 ? ` · ${money(notDispatched, ccy)} not dispatched yet` : ''}`}
                onClick={() => openInvoiceList('Outstanding — dispatched invoices', dispatchedOutstanding, outstandingOf)}
              />
              <Kpi label="Overdue" value={money(overdue, ccy)} tone="rose" icon={<AlertTriangle className="size-5" />} sub={`${bucketOf(d.receivables.buckets, 'overdue')?.count ?? 0} invoices past due`} onClick={() => openDueBucket('overdue', 'Overdue')} />
              <Kpi label="In pipeline" value={mt(pipeMt)} tone="violet" icon={<Ship className="size-5" />} sub={`${pipeCntr} containers to ship`} onClick={() => openPipeline('', 'All lots to ship')} />
              <Kpi label="Buyers" value={String(a?.counts.buyers ?? 0)} tone="teal" icon={<Users className="size-5" />} sub={`${a?.counts.orders ?? 0} open orders`} onClick={() => openInvoiceList('All invoices (by buyer)', [...lifeRows].sort((x, y) => String(x.buyer ?? '').localeCompare(String(y.buyer ?? ''))))} />
              <Kpi label="Shipment costs" value={money(totalCost, ccy)} tone="amber" icon={<Coins className="size-5" />} sub="Per PO / lot / invoice → shipment costing" to="/directors/costing" />
              <Kpi label="Net margin" value={money(netMargin, ccy)} tone={netMargin >= 0 ? 'emerald' : 'rose'} icon={<TrendingUp className="size-5" />} sub={invoiced > 0 ? `${Math.round((netMargin / invoiced) * 100)}% of invoiced · sale − costs` : 'Invoiced − costs'} />
            </div>

            {/* Costs & margin — shipment-side charges booked in Sales → Expenses (order / lot / invoice) */}
            <div className="grid gap-4 xl:grid-cols-3">
              <Panel
                title="Cost by category"
                subtitle={`Where the ${money(totalCost, ccy)} of shipment costs goes (${ccy})`}
                right={<Link to="/directors/costing" className="text-[12px] font-medium text-brand-700 hover:underline">View shipment costing →</Link>}
              >
                {costByCategory.length ? (
                  <PieDonut data={costByCategory} ccy={ccy} colors={COLORS} />
                ) : (
                  <p className="py-12 text-center text-[13px] text-slate-400">No charges yet. They are added in Sales → Expenses — on an order, a lot or an invoice, with the estimate, the bill and GST.</p>
                )}
              </Panel>
              <Panel className="xl:col-span-2" title="Sale vs cost vs margin" subtitle={`Everything invoiced, minus shipment-side costs (${ccy}) · goods/procurement cost not included`}>
                <HBar
                  data={[
                    { name: 'Invoiced', value: invoiced },
                    { name: 'Shipment costs', value: totalCost },
                    { name: 'Net margin', value: Math.max(0, netMargin) },
                  ]}
                  fmt={(v) => money(v, ccy)}
                  height={200}
                  width={120}
                />
              </Panel>
            </div>

            {/* Per-company split — so directors see each company without switching */}
            <Panel title="By company" subtitle={`Invoiced, received, outstanding (dispatched goods) & pipeline per company (${ccy})`}>
              <SimpleTable
                empty="No company activity yet"
                onRow={(r) => openInvoiceList(String(r.company), lifeRows.filter((x) => String(x.company) === String(r.company)))}
                columns={[
                  { key: 'company', label: 'Company' },
                  { key: 'invoiced_rpt', label: `Invoiced (${ccy})`, num: true, render: (r) => money(num(r.invoiced_rpt), ccy) },
                  { key: 'received_rpt', label: `Received (${ccy})`, num: true, render: (r) => money(num(r.received_rpt), ccy) },
                  { key: 'outstanding_rpt', label: `Outstanding (${ccy})`, num: true, render: (r) => money(num(r.outstanding_rpt), ccy) },
                  { key: 'pipeline_mt', label: 'Pipeline (MT)', num: true, render: (r) => num(r.pipeline_mt).toLocaleString('en-IN', { maximumFractionDigits: 2 }) },
                ]}
                rows={(d.byCompany ?? []) as unknown as Record<string, unknown>[]}
              />
            </Panel>

            {/* Money at a glance: where it stands, and the 12-month flow */}
            <div className="grid gap-4 xl:grid-cols-3">
              <Panel
                title="Payment status"
                subtitle={`How the invoiced ${money(invoiced, ccy)} splits (${ccy}) · Outstanding = goods dispatched${notDispatchedCount ? ` · ${notDispatchedCount} invoice(s) not dispatched yet` : ''}`}
              >
                <PieDonut
                  data={paymentStatus}
                  ccy={ccy}
                  colors={['#10b981', '#f59e0b', '#ef4444', '#94a3b8']}
                  onPick={(name) =>
                    name === 'Received'
                      ? openInvoiceList('Invoices with money received', lifeRows.filter((r) => num(r.received) > 0.005), (r) => r.received)
                      : name === 'Overdue'
                        ? openDueBucket('overdue', 'Overdue')
                        : name === 'Not yet dispatched'
                          ? openInvoiceList('Invoiced — goods not yet dispatched', notDispatchedRows, outstandingOf)
                          : openInvoiceList('Outstanding — dispatched invoices', dispatchedOutstanding, outstandingOf)
                  }
                />
              </Panel>
              <Panel className="xl:col-span-2" title="12-month business flow" subtitle={`Invoiced vs received per month (${ccy})`}>
                {an.isLoading ? <Spinner label="Loading…" /> : an.error ? <ErrorBox error={an.error} /> : <TrendBars data={a?.monthly ?? []} ccy={ccy} />}
              </Panel>
            </div>

            {/* Who & what: country, buyers, products */}
            <div className="grid gap-4 xl:grid-cols-3">
              <Panel title="Export value by country" subtitle={`Share of invoiced value (${ccy})`}>
                {geo.isLoading ? <Spinner label="Loading…" /> : <PieDonut data={countryTop} ccy={ccy} colors={COLORS} onPick={openCountry} />}
              </Panel>
              <Panel title="Top buyers" subtitle={`By invoiced value (${ccy})`}>
                {an.isLoading ? <Spinner label="Loading…" /> : <HBar data={(a?.topBuyers ?? []).map((b) => ({ name: b.name, value: b.value }))} fmt={(v) => money(v, ccy)} height={260} width={120} onPick={openBuyer} />}
              </Panel>
              <Panel title="Goods by product" subtitle="Net weight shipped/billed (MT)">
                {an.isLoading ? <Spinner label="Loading…" /> : <PieDonut data={(a?.byProduct ?? []).map((p) => ({ name: p.name, value: p.mt }))} ccy={ccy} unit="mt" colors={COLORS} onPick={openProduct} />}
              </Panel>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel title="Receivables by due date" subtitle={`Pending amount still to be collected (${ccy})`}>
                <SimpleTable
                  onRow={(r) => openDueBucket(String(r.bkey), String(r.label))}
                  columns={[
                    { key: 'label', label: 'When' },
                    { key: 'count', label: 'Invoices', num: true },
                    { key: 'amount', label: `Pending (${ccy})`, num: true, render: (r) => money(num(r.amount), ccy) },
                  ]}
                  rows={RECV_BUCKETS.map((b) => { const x = bucketOf(d.receivables.buckets, b.key); return { bkey: b.key, label: b.label, count: x?.count ?? 0, amount: x?.pending_rpt ?? '0' }; })}
                />
              </Panel>

              <Panel title="Order pipeline" subtitle="Lots planned but not yet shipped, by target ship date">
                <SimpleTable
                  onRow={(r) => openPipeline(String(r.bkey), String(r.label))}
                  columns={[
                    { key: 'label', label: 'Ship window' },
                    { key: 'count', label: 'Lots', num: true },
                    { key: 'qty', label: 'MT', num: true, render: (r) => num(r.qty).toLocaleString('en-IN', { maximumFractionDigits: 2 }) },
                    { key: 'containers', label: 'Cntrs', num: true },
                  ]}
                  rows={PIPE_BUCKETS.map((b) => { const x = bucketOf(d.pipeline, b.key); return { bkey: b.key, label: b.label, count: x?.count ?? 0, qty: x?.qty_mt ?? '0', containers: x?.containers ?? 0 }; })}
                />
              </Panel>
            </div>

            {/* ---- Detail sections: folded until asked for, so the board stays readable ---- */}
            <InvoiceLifecycle onOpenInvoice={(r) => open({ kind: 'invoice', id: String(r.id), title: String(r.invoice_number ?? 'Invoice') })} />

            <Collapsible
              id="payments-due"
              title="Payments due & overdue"
              summary={`${d.receivables.dueList.length} open invoice(s) due within 90 days or overdue · ${money(overdue, ccy)} overdue`}
              openLabel="View payments due"
            >
              <SimpleTable
                empty="Nothing due in this window"
                onRow={(r) => r.id && open({ kind: 'invoice', id: String(r.id), title: String(r.number ?? 'Invoice') })}
                columns={[
                  { key: 'company', label: 'Company' },
                  { key: 'number', label: 'Invoice' },
                  { key: 'buyer', label: 'Buyer' },
                  { key: 'lc_number', label: 'LC no.' },
                  { key: 'due_date', label: 'Due', render: (r) => (r.due_date ? String(r.due_date) : '—') },
                  { key: 'days', label: 'In / overdue', render: (r) => { const n = r.days == null ? null : Number(r.days); return n == null ? '—' : n < 0 ? <span className="font-medium text-rose-600">{Math.abs(n)}d overdue</span> : `${n}d`; } },
                  { key: 'pending', label: 'Pending', num: true, render: (r) => money(num(r.pending), String(r.currency ?? '')) },
                ]}
                rows={d.receivables.dueList}
              />
            </Collapsible>

            <Collapsible
              id="orders-unactioned"
              title="Orders received — not yet actioned"
              summary={`${d.unactioned.total.count} confirmed order(s) with no invoice and no packaging ordered · ${money(num(d.unactioned.total.value_rpt), ccy)} · ${num(d.unactioned.total.qty_mt).toLocaleString('en-IN', { maximumFractionDigits: 2 })} MT`}
              openLabel="View orders"
            >
              <SimpleTable
                empty="Every confirmed order has an invoice or packaging ordered"
                onRow={(r) => r.id && open({ kind: 'order', id: String(r.id), title: String(r.number ?? 'Order') })}
                columns={[
                  { key: 'company', label: 'Company' },
                  { key: 'number', label: 'Order' },
                  { key: 'date', label: 'Date' },
                  { key: 'buyer', label: 'Buyer' },
                  { key: 'qty_mt', label: 'MT', num: true, render: (r) => num(r.qty_mt).toLocaleString('en-IN', { maximumFractionDigits: 2 }) },
                  { key: 'value', label: 'Value', num: true, render: (r) => money(num(r.value), String(r.currency ?? '')) },
                ]}
                rows={d.unactioned.orders}
              />
            </Collapsible>

            <Collapsible
              id="country-outlook"
              title="Countries — money & goods · 6-month outlook"
              summary="Receivables / goods to ship by destination, and what falls due each month"
              openLabel="View country charts"
            >
              <div className="grid gap-4 xl:grid-cols-2">
                <Panel
                  title="Countries — money & goods"
                  subtitle={bubbleMetric === 'money' ? `Each bubble a destination; size = pending receivable, dispatched goods (${ccy})` : 'Each bubble a destination; size = goods still to ship (MT)'}
                  right={<Seg value={bubbleMetric} onChange={setBubbleMetric} />}
                >
                  {geo.isLoading ? <Spinner label="Loading…" /> : geo.error ? <ErrorBox error={geo.error} /> : <CountryBubbles countries={geo.data?.countries ?? []} metric={bubbleMetric} ccy={ccy} onPick={openCountry} />}
                </Panel>
                <Panel
                  title="6-month outlook — by country"
                  subtitle={barMetric === 'money' ? `Receivables coming due per month, top countries (${ccy})` : 'Goods to ship per month by target date, top countries (MT)'}
                  right={<Seg value={barMetric} onChange={setBarMetric} />}
                >
                  {geo.isLoading ? <Spinner label="Loading…" /> : geo.error ? <ErrorBox error={geo.error} /> : geo.data ? <MonthlyBars3D data={barMetric === 'money' ? geo.data.money : geo.data.goods} unit={barMetric === 'money' ? 'money' : 'mt'} ccy={ccy} onPick={openCountry} /> : null}
                </Panel>
              </div>
            </Collapsible>

            <ManageDirectors meUserId={session.user.id} />
          </div>
        )}
      </div>
      <DetailDrawer stack={stack} onClose={() => setStack([])} onBack={() => setStack((s) => s.slice(0, -1))} onOpen={open} />
    </div>
  );
}

const lcDate = (s: unknown) => (s ? new Date(`${String(s)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');
const lcTxt = (s: unknown) => {
  const v = s == null ? '' : String(s);
  return v.trim() === '' ? '—' : v;
};
const lcAmt = (v: unknown, ccy: unknown) => (v == null || String(v).trim() === '' ? '—' : `${ccy ? `${String(ccy)} ` : ''}${num(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
type LcRow = Record<string, unknown>;

/** Columns of the export-invoice life cycle table, in the directors' requested order. */
const LC_COLS: { key: string; label: string; numeric?: boolean; get: (r: LcRow) => string }[] = [
  { key: 'company', label: 'Company', get: (r) => lcTxt(r.company) },
  { key: 'invoice_number', label: 'Export invoice', get: (r) => lcTxt(r.invoice_number) },
  { key: 'buyer_po_ref', label: 'PO number', get: (r) => lcTxt(r.buyer_po_ref) },
  // "Lot 1 / 5,000 MT" — this invoice's lot(s) out of the order's total quantity
  {
    key: 'lot_order',
    label: 'Lot / order',
    get: (r) => {
      const lot = r.lot_nos ? `Lot ${String(r.lot_nos)}` : 'Lot —';
      const total = r.order_mt != null && String(r.order_mt).trim() !== '' ? `${num(r.order_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 })} MT` : '—';
      return r.lot_nos || r.order_mt ? `${lot} / ${total}` : '—';
    },
  },
  { key: 'buyer', label: 'Buyer', get: (r) => lcTxt(r.buyer) },
  { key: 'quantity_mt', label: 'Qty (MT)', numeric: true, get: (r) => num(r.quantity_mt).toLocaleString('en-IN', { maximumFractionDigits: 3 }) },
  { key: 'container_count', label: 'Cntrs', numeric: true, get: (r) => String(r.container_count ?? 0) },
  { key: 'invoice_amount', label: 'Amount', numeric: true, get: (r) => lcAmt(r.invoice_amount, r.currency) },
  { key: 'origin', label: 'Shipment from', get: (r) => lcTxt(r.origin) },
  { key: 'destination', label: 'Destination', get: (r) => lcTxt(r.destination) },
  { key: 'factory_dispatch_date', label: 'Factory dispatch', get: (r) => lcDate(r.factory_dispatch_date) },
  { key: 'bl', label: 'BL', get: (r) => (r.bl_number ? `${String(r.bl_number)}${r.bl_date ? ` · ${lcDate(r.bl_date)}` : ''}` : '—') },
  { key: 'leo_date', label: 'LEO', get: (r) => lcDate(r.leo_date) },
  { key: 'doc_dispatch_date', label: 'Doc dispatch', get: (r) => lcDate(r.doc_dispatch_date) },
  { key: 'dhl_details', label: 'DHL / courier', get: (r) => lcTxt(r.dhl_details) },
  { key: 'received', label: 'Received', numeric: true, get: (r) => (num(r.received) > 0 ? `${lcAmt(r.received, r.currency)}${r.received_date ? ` · ${lcDate(r.received_date)}` : ''}` : '—') },
];

/** Full export-invoice journey, one row per lot: searchable, horizontally scrollable, CSV-exportable. */
function InvoiceLifecycle({ onOpenInvoice }: { onOpenInvoice: (row: LcRow) => void }) {
  const { session } = useSession();
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['directors', 'lifecycle', session?.activeCompany?.id],
    queryFn: () => api.get<{ rows: LcRow[] }>('/directors/lifecycle'),
    enabled: !!session?.isDirector && !!session?.activeCompany,
  });
  const all = q.data?.rows ?? [];
  const s = search.trim().toLowerCase();
  const searchKeys = ['company', 'invoice_number', 'order_number', 'lot_nos', 'buyer_po_ref', 'buyer', 'destination', 'origin', 'vessel', 'bl_number', 'egm_no', 'gateway_egm', 'sb_number', 'dhl_details'];
  const rows = s ? all.filter((r) => searchKeys.some((k) => String(r[k] ?? '').toLowerCase().includes(s))) : all;

  const exportCsv = () => {
    const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const lines = [LC_COLS.map((c) => c.label), ...rows.map((r) => LC_COLS.map((c) => c.get(r)))];
    const csv = lines.map((line) => line.map((c) => esc(String(c))).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `invoice-lifecycle-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Collapsible
      id="lifecycle"
      title="Export invoice life cycle"
      summary={`${all.length} invoice(s) — PO, lot / order, qty, amount, factory dispatch, BL, LEO, documents, courier & payment`}
      openLabel="View invoice lifecycle"
      right={
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Invoice, PO, order, buyer…" className="field-input w-56 pl-7 text-[12px]" aria-label="Search lifecycle" />
          </div>
          <Button variant="ghost" icon={<Download className="size-3.5" />} onClick={exportCsv} disabled={!rows.length}>
            CSV
          </Button>
        </div>
      }
    >
      {q.isLoading ? (
        <Spinner label="Loading…" />
      ) : q.error ? (
        <ErrorBox error={q.error} />
      ) : !rows.length ? (
        <p className="py-6 text-center text-[12.5px] text-slate-400">{all.length ? 'No invoices match your search.' : 'No commercial invoices yet. Once export invoices are made they appear here with their full journey.'}</p>
      ) : (
        <div className="max-h-[70vh] overflow-auto rounded border border-slate-100">
          <table className="w-full text-[12px] whitespace-nowrap">
            <thead className="sticky top-0 z-10 bg-slate-50 text-left text-[11px] text-slate-500">
              <tr>
                {LC_COLS.map((c) => (
                  <th key={c.key} className="border-b border-slate-200 px-2.5 py-1.5 font-medium">
                    {c.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={String(r.id ?? i)} onClick={() => r.id && onOpenInvoice(r)} className={`border-t border-slate-100 hover:bg-slate-50 ${r.id ? 'cursor-pointer' : ''}`}>
                  {LC_COLS.map((c) => (
                    <td key={c.key} className={`px-2.5 py-1.5 ${c.numeric ? 'tabular-nums' : ''}`}>
                      {c.get(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Collapsible>
  );
}

function ManageDirectors({ meUserId }: { meUserId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState('');
  const q = useQuery({ queryKey: ['directors', 'members'], queryFn: () => api.get<{ members: Member[] }>('/directors/members'), enabled: open });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['directors', 'members'] });
  const add = useMutation({ mutationFn: (u: string) => api.post('/directors/members', { username: u }), onSuccess: () => { setUsername(''); invalidate(); } });
  const remove = useMutation({ mutationFn: (userId: string) => api.del(`/directors/members/${userId}`), onSuccess: invalidate });

  return (
    <Panel
      title="Who can see this board"
      subtitle="Only the people listed here. There is no other screen to manage this — not even for admins."
      right={<Button variant="ghost" onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : 'Manage'}</Button>}
    >
      {!open ? (
        <p className="text-[12px] text-slate-400">Click “Manage” to add or remove directors.</p>
      ) : q.isLoading ? (
        <Spinner label="Loading…" />
      ) : (
        <div className="space-y-3">
          <SimpleTable
            columns={[
              { key: 'fullName', label: 'Name' },
              { key: 'username', label: 'Username' },
              { key: 'addedAt', label: 'Added', render: (r) => new Date(String(r.addedAt)).toLocaleDateString('en-GB') },
              { key: 'x', label: '', num: true, render: (r) => (String(r.userId) === meUserId ? <span className="text-[11px] text-slate-400">you</span> : <button onClick={() => remove.mutate(String(r.userId))} className="text-[12px] font-medium text-rose-600 hover:underline">Remove</button>) },
            ]}
            rows={(q.data?.members ?? []) as unknown as Record<string, unknown>[]}
          />
          <form onSubmit={(e) => { e.preventDefault(); if (username.trim()) add.mutate(username.trim()); }} className="flex items-center gap-2">
            <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username of an existing user" className="field-input max-w-xs" />
            <Button type="submit" disabled={add.isPending || !username.trim()}>Add director</Button>
          </form>
          {add.error ? <ErrorBox error={add.error} /> : null}
          {remove.error ? <ErrorBox error={remove.error} /> : null}
        </div>
      )}
    </Panel>
  );
}
