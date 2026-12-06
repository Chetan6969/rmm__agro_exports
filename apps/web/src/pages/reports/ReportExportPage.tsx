/**
 * Report exports — a standalone section (permission `reports.export`).
 *
 * Pick a dataset, scope it to all your companies or one, apply the filters, preview the rows on
 * screen, then download a professional Excel or PDF. The export spans every company you may see,
 * with a Company column, exactly as the invoices list was asked for.
 */
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, FileText, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Panel } from '../../components/mis';
import { SimpleTable, type Col } from '../../components/MisPage';
import { Badge, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api, qs } from '../../lib/api';
import { useSession } from '../../lib/session';

interface Column { key: string; label: string; num?: boolean }
interface Company { id: string; code: string; name: string }
interface Catalog {
  datasets: { key: string; label: string; hint: string; columns: Column[] }[];
  companies: Company[];
}
interface Options {
  buyers: { id: string; name: string }[];
  countries: { id: string; name: string }[];
  currencies: { id: string; code: string }[];
  products: { id: string; name: string; variety: string }[];
}
interface Preview { key: string; label: string; columns: Column[]; rows: Record<string, unknown>[]; companies: Company[]; truncated: boolean }

const STATUSES = ['DRAFT', 'CONFIRMED', 'FULFILLED', 'CANCELLED'];
const sel = 'rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] text-slate-700 shadow-sm focus:border-brand-400 focus:ring-1 focus:ring-brand-200 focus:outline-none';
const fmtNum = (key: string, v: unknown) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '';
  const dp = key === 'bags' || key === 'containers' ? 0 : key === 'qty_mt' ? 3 : 2;
  return n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
};

interface FilterState {
  companyId: string;
  from: string;
  to: string;
  buyerId: string;
  destinationCountryId: string;
  variety: string;
  productId: string;
  currencyId: string;
  status: string;
}
const EMPTY: FilterState = { companyId: '', from: '', to: '', buyerId: '', destinationCountryId: '', variety: '', productId: '', currencyId: '', status: '' };

export function ReportExportPage() {
  const { can } = useSession();
  const canExport = can('reports.export', 'export');
  const [report, setReport] = useState('invoices');
  const [f, setF] = useState<FilterState>(EMPTY);
  const set = (k: keyof FilterState, v: string) => setF((s) => ({ ...s, [k]: v }));

  const catalog = useQuery({ queryKey: ['reports', 'catalog'], queryFn: () => api.get<Catalog>('/reports/catalog') });
  const opts = useQuery({
    queryKey: ['reports', 'filter-options', f.companyId],
    queryFn: () => api.get<Options>(`/reports/filter-options${qs({ companyId: f.companyId })}`),
  });

  // Query string shared by preview and the export links.
  const query = useMemo(() => qs({
    companyId: f.companyId, from: f.from, to: f.to, buyerId: f.buyerId,
    destinationCountryId: f.destinationCountryId, variety: f.variety, productId: f.productId,
    currencyId: f.currencyId, status: f.status,
  }), [f]);

  const preview = useQuery({
    queryKey: ['reports', 'preview', report, query],
    queryFn: () => api.get<Preview>(`/reports/${report}${query}`),
  });

  const o = opts.data;
  const varieties = Array.from(new Set((o?.products ?? []).map((p) => p.variety).filter(Boolean)));
  const activeFilters = (['from', 'to', 'buyerId', 'destinationCountryId', 'variety', 'productId', 'currencyId', 'status'] as const).filter((k) => f[k]).length;

  // Human filter summary for the file's header line.
  const summary = useMemo(() => {
    const parts: string[] = [];
    if (f.from || f.to) parts.push(`dates ${f.from || '…'} to ${f.to || '…'}`);
    const name = <T extends { id: string }>(list: T[] | undefined, id: string, get: (x: T) => string) => list?.filter((x) => x.id === id).map(get)[0] ?? id;
    if (f.buyerId) parts.push(`buyer ${name(o?.buyers, f.buyerId, (b) => b.name)}`);
    if (f.destinationCountryId) parts.push(`destination ${name(o?.countries, f.destinationCountryId, (c) => c.name)}`);
    if (f.variety) parts.push(`variety ${f.variety}`);
    if (f.productId) parts.push(`product ${name(o?.products, f.productId, (p) => p.name)}`);
    if (f.currencyId) parts.push(`currency ${name(o?.currencies, f.currencyId, (c) => c.code)}`);
    if (f.status) parts.push(`status ${f.status}`);
    return parts.join('; ');
  }, [f, o]);

  const exportUrl = (format: 'xlsx' | 'pdf') => `/api/reports/${report}/export${qs({
    format, companyId: f.companyId, from: f.from, to: f.to, buyerId: f.buyerId,
    destinationCountryId: f.destinationCountryId, variety: f.variety, productId: f.productId,
    currencyId: f.currencyId, status: f.status, summary,
  })}`;
  const download = (format: 'xlsx' | 'pdf') => {
    const a = document.createElement('a');
    a.href = exportUrl(format);
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const data = preview.data;
  const cols: Col[] = (data?.columns ?? []).map((c) => ({
    ...c,
    render: c.num ? (r: Record<string, unknown>) => fmtNum(c.key, r[c.key]) : undefined,
  }));
  const rowCount = data?.rows.length ?? 0;
  const noRows = rowCount === 0;

  if (catalog.isLoading) return <Spinner label="Loading reports…" />;
  if (catalog.error) return <div className="p-4"><ErrorBox error={catalog.error} /></div>;
  const multiCompany = (catalog.data?.companies.length ?? 0) > 1;

  return (
    <div>
      <PageHeader
        title="Report exports"
        subtitle="Filtered datasets across every company you can see — download as professional Excel or PDF"
        actions={
          canExport && (
            <>
              <button
                onClick={() => download('xlsx')}
                disabled={noRows || preview.isFetching}
                title="Download as a formatted Excel workbook (one sheet)"
                className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-[13px] font-medium text-white shadow-xs hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FileSpreadsheet className="size-3.5" /> Excel
              </button>
              <button
                onClick={() => download('pdf')}
                disabled={noRows || preview.isFetching}
                title="Download as a print-ready PDF (landscape)"
                className="inline-flex items-center gap-1.5 rounded bg-rose-600 px-3 py-1.5 text-[13px] font-medium text-white shadow-xs hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <FileText className="size-3.5" /> PDF
              </button>
            </>
          )
        }
      />

      {/* filter bar */}
      <div className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 px-4 py-2.5 backdrop-blur sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <select value={report} onChange={(e) => setReport(e.target.value)} className={`${sel} font-medium`} aria-label="Report">
            {catalog.data?.datasets.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>

          <div className="mx-1 h-6 w-px bg-slate-200" />

          <select value={f.companyId} onChange={(e) => set('companyId', e.target.value)} className={sel} aria-label="Company">
            <option value="">{multiCompany ? 'All my companies' : 'My company'}</option>
            {catalog.data?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>

          <input type="date" value={f.from} onChange={(e) => set('from', e.target.value)} className={sel} aria-label="From date" />
          <span className="text-slate-400">–</span>
          <input type="date" value={f.to} onChange={(e) => set('to', e.target.value)} className={sel} aria-label="To date" />

          <select value={f.buyerId} onChange={(e) => set('buyerId', e.target.value)} className={sel}>
            <option value="">All buyers</option>
            {o?.buyers.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <select value={f.destinationCountryId} onChange={(e) => set('destinationCountryId', e.target.value)} className={sel}>
            <option value="">All destinations</option>
            {o?.countries.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select value={f.variety} onChange={(e) => set('variety', e.target.value)} className={sel}>
            <option value="">All varieties</option>
            {varieties.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
          <select value={f.productId} onChange={(e) => set('productId', e.target.value)} className={sel}>
            <option value="">All products</option>
            {o?.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select value={f.currencyId} onChange={(e) => set('currencyId', e.target.value)} className={sel}>
            <option value="">All currencies</option>
            {o?.currencies.map((c) => <option key={c.id} value={c.id}>{c.code}</option>)}
          </select>
          <select value={f.status} onChange={(e) => set('status', e.target.value)} className={sel}>
            <option value="">Any status</option>
            {STATUSES.map((s) => <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>)}
          </select>

          {activeFilters > 0 && (
            <button onClick={() => setF((s) => ({ ...EMPTY, companyId: s.companyId }))} className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] text-slate-500 shadow-sm hover:bg-slate-100">
              <X className="size-3.5" /> Clear
            </button>
          )}
        </div>
      </div>

      <div className="p-4 sm:p-5">
        {preview.error ? (
          <ErrorBox error={preview.error} />
        ) : (
          <Panel
            title={data?.label ?? 'Report'}
            subtitle={`${rowCount.toLocaleString('en-IN')} row${rowCount === 1 ? '' : 's'} · ${data?.companies.length ?? 0} compan${(data?.companies.length ?? 0) === 1 ? 'y' : 'ies'}${data?.truncated ? ' · truncated at the row limit' : ''}`}
            right={
              <div className="flex items-center gap-2 text-[12px] text-slate-500">
                {!canExport && <Badge tone="amber">View only — export not permitted</Badge>}
                {preview.isFetching && <span className="flex items-center gap-1"><Download className="size-3.5 animate-pulse" /> loading…</span>}
              </div>
            }
          >
            <SimpleTable columns={cols} rows={data?.rows ?? []} empty="No rows match these filters" />
          </Panel>
        )}
      </div>
    </div>
  );
}
