/**
 * Directors → Dollar hedging (its own page, directors only). What foreign currency the business is waiting
 * to receive (orders + unpaid invoices, with MT), how much is covered and by what, what the cover is worth
 * against today's market rate, what matures when — and the forms to book, use, cancel or roll over cover.
 */
import { HEDGE_INSTRUMENTS, OPTION_TYPES, cancellationPnl, cmp, formatAmount, hedgeInstrument, hedgeMtm, isDecimal } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRightLeft, BadgeIndianRupee, Ban, CalendarClock, Coins, Pencil, Plus, Repeat2, ShieldCheck, Trash2, TrendingUp, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { toast } from 'sonner';
import { Kpi, Panel, compact, monthLabel } from '../../components/mis';
import { Badge, Button, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { PieDonut } from './charts';
import { Collapsible } from './Collapsible';
import { CompanySelect, FormRow, InvoiceSelect, NotForYou, OrderSelect, SidePanel, Stat, amt, dmy, inr, signTone, todayIso, txt, useDirectorGate, useLookups, type Lookups, type Row } from './treasury-ui';

interface Spot { rate: string; date: string; source: string }
interface Totals {
  currency: string;
  exposure: string;
  hedged: string;
  unhedged: string;
  hedge_pct: number | null;
  avg_rate: string | null;
  pending_mt: string;
  mtm_inr: string;
  realised_inr: string;
  spot: Spot | null;
  open_contracts: number;
}
interface Hedge extends Row {
  id: string;
  company: string;
  instrument: string;
  option_type: string | null;
  counterparty: string | null;
  reference: string | null;
  currency_code: string;
  booking_date: string;
  maturity_from: string | null;
  maturity_date: string;
  amount: string;
  rate: string;
  strike_high: string | null;
  premium_inr: string | null;
  proforma_invoice_id: string | null;
  order_number: string | null;
  commercial_invoice_id: string | null;
  invoice_number: string | null;
  status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  rolled_from_id: string | null;
  note: string | null;
  version: number;
  utilised: string;
  cancelled: string;
  cancel_pnl_inr: string;
  open: string;
  mtm_inr: string;
  spot: string | null;
  days_to_maturity: number;
  matured_open: boolean;
  maturing_soon: boolean;
  events: Row[];
}
interface ExposureLine extends Row {
  kind: 'order' | 'invoice';
  id: string;
  number: string;
  company: string;
  buyer: string;
  currency: string;
  value: string;
  invoiced: string;
  received: string;
  order_mt: string;
  pending_mt: string;
  exposure: string;
  hedged: string;
  hedge_pct: number | null;
}
interface Overview {
  asOf: string;
  spots: Record<string, Spot>;
  totals: Totals[];
  exposure: ExposureLine[];
  hedges: Hedge[];
  ladder: { currency: string; months: { ym: string; hedges: string; receivables: string; gap: string }[] }[];
  alerts: { level: 'high' | 'medium' | 'low'; kind: string; text: string; hedge_id?: string; order_id?: string }[];
}

type PanelState =
  | { kind: 'form'; hedge?: Hedge; prefill?: Partial<HedgeDraft> }
  | { kind: 'detail'; id: string }
  | { kind: 'utilise' | 'cancel' | 'rollover'; hedge: Hedge };

const STATUS_TONE = { OPEN: 'green', CLOSED: 'slate', CANCELLED: 'amber' } as const;
const rateLabel = (instrument: string, optionType?: string | null) =>
  instrument === 'OPTION' ? (optionType === 'COLLAR' ? 'Put (lower) strike — ₹ per unit' : 'Strike — ₹ per unit') : instrument === 'PCFC' ? 'Loan conversion rate — ₹ per unit' : instrument === 'NATURAL' ? 'Reference rate — ₹ per unit' : 'Contract rate — ₹ per unit';

export function HedgingPage() {
  const { isDirector } = useDirectorGate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['directors', 'hedging'], queryFn: () => api.get<Overview>('/directors/hedging'), enabled: isDirector });
  const lookups = useLookups(isDirector);
  const [cur, setCur] = useState('USD');
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [showAll, setShowAll] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['directors', 'hedging'] });

  if (!isDirector) return <NotForYou />;

  const d = q.data;
  const currencies = d?.totals.map((t) => t.currency) ?? [];
  const active = currencies.includes(cur) ? cur : (currencies[0] ?? 'USD');
  const t = d?.totals.find((x) => x.currency === active);
  const spot = d?.spots[active] ?? null;
  const ladder = d?.ladder.find((l) => l.currency === active)?.months ?? [];
  const lines = (d?.exposure ?? []).filter((l) => l.currency === active);
  const hedges = (d?.hedges ?? []).filter((h) => h.currency_code === active && (showAll || h.status === 'OPEN'));
  const detail = panel?.kind === 'detail' ? d?.hedges.find((h) => h.id === panel.id) : undefined;

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-slate-50">
      <PageHeader
        title="Dollar hedging"
        subtitle="All companies · directors only — what you are waiting to receive in foreign currency, and how much of it is covered"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {currencies.length > 1 && (
              <div className="flex overflow-hidden rounded-lg border border-slate-200 text-[12px]">
                {currencies.map((c) => (
                  <button key={c} onClick={() => setCur(c)} className={`px-3 py-1.5 font-medium ${active === c ? 'bg-slate-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
                    {c}
                  </button>
                ))}
              </div>
            )}
            {spot && (
              <span className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[12px] text-slate-600" title={`Market rate from ${spot.source} for ${spot.date}`}>
                {active}/INR <span className="font-semibold text-slate-800">₹{formatAmount(spot.rate, 4)}</span> · {spot.source === 'fawazahmed0' ? 'market' : spot.source} {dmy(spot.date)}
              </span>
            )}
            <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setPanel({ kind: 'form', prefill: { currencyCode: active } })}>
              New hedge
            </Button>
          </div>
        }
      />
      <div className="flex-1 overflow-y-auto">
        {q.isLoading ? (
          <Spinner label="Loading…" />
        ) : q.error ? (
          <div className="p-6"><ErrorBox error={q.error} /></div>
        ) : (
          <div className="space-y-4 p-4 sm:p-5">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
              <Kpi label="Open exposure" value={amt(t?.exposure ?? '0', active, 0)} tone="indigo" icon={<Coins className="size-5" />} sub={`${formatAmount(t?.pending_mt ?? '0', 0)} MT still to ship`} />
              <Kpi label="Covered" value={amt(t?.hedged ?? '0', active, 0)} tone="emerald" icon={<ShieldCheck className="size-5" />} sub={t?.hedge_pct != null ? `${t.hedge_pct}% of exposure · ${t.open_contracts} open` : `${t?.open_contracts ?? 0} open contract(s)`} />
              <Kpi label="Not covered" value={amt(t?.unhedged ?? '0', active, 0)} tone={(t?.hedge_pct ?? 0) < 50 ? 'rose' : 'amber'} icon={<AlertTriangle className="size-5" />} sub="Moves with the market until covered" />
              <Kpi label="Avg hedged rate" value={t?.avg_rate ? `₹ ${formatAmount(t.avg_rate, 2)}` : '—'} tone="sky" icon={<BadgeIndianRupee className="size-5" />} sub={spot ? `Today ₹ ${formatAmount(spot.rate, 2)}` : 'No market rate yet'} />
              <Kpi label="Mark-to-market" value={inr(t?.mtm_inr ?? '0')} tone={Number(t?.mtm_inr ?? 0) >= 0 ? 'emerald' : 'rose'} icon={<TrendingUp className="size-5" />} sub="Open cover vs today's rate (₹, approx.)" />
              <Kpi label="Realised (cancellations)" value={inr(t?.realised_inr ?? '0')} tone={Number(t?.realised_inr ?? 0) >= 0 ? 'teal' : 'rose'} icon={<Repeat2 className="size-5" />} sub="Gain / loss booked on cancel & roll-over" />
            </div>

            {d && d.alerts.length > 0 && (
              <Panel title="Needs attention" subtitle="Maturities and orders that are thinly covered">
                <ul className="space-y-1.5">
                  {d.alerts.map((a, i) => (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => (a.hedge_id ? setPanel({ kind: 'detail', id: a.hedge_id }) : undefined)}
                        className={`flex w-full items-start gap-2 rounded-md border px-3 py-2 text-left text-[12.5px] ${a.level === 'high' ? 'border-rose-200 bg-rose-50 text-rose-800' : a.level === 'medium' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-slate-200 bg-white text-slate-700'} ${a.hedge_id ? 'hover:brightness-95' : 'cursor-default'}`}
                      >
                        <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                        {a.text}
                      </button>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}

            <div className="grid gap-4 xl:grid-cols-3">
              <Panel title="How much is covered" subtitle={`Open exposure ${amt(t?.exposure ?? '0', active, 0)}`}>
                <PieDonut
                  data={[
                    { name: 'Covered', value: Number(t?.hedged ?? 0) },
                    { name: 'Not covered', value: Number(t?.unhedged ?? 0) },
                  ]}
                  ccy={active as 'USD'}
                  colors={['#10b981', '#f43f5e']}
                />
              </Panel>
              <Panel className="xl:col-span-2" title="Maturity ladder — next 12 months" subtitle={`${active} receivables falling due vs cover maturing (matured-but-open cover counted in this month)`}>
                {ladder.some((m) => Number(m.hedges) || Number(m.receivables)) ? (
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart data={ladder.map((m) => ({ label: monthLabel(m.ym), receivables: Number(m.receivables), hedges: Number(m.hedges) }))} margin={{ top: 8, right: 8, left: 4, bottom: 0 }} barGap={2}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: '#64748b' }} tickLine={false} axisLine={{ stroke: '#cbd5e1' }} />
                      <YAxis tickFormatter={(v: number) => compact(v)} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={44} />
                      <Tooltip formatter={(v: number, n) => [amt(v, active, 0), n]} />
                      <Legend verticalAlign="top" height={26} iconType="circle" wrapperStyle={{ fontSize: 11.5 }} />
                      <Bar name="Receivables due" dataKey="receivables" fill="#6366f1" radius={[4, 4, 0, 0]} maxBarSize={24} />
                      <Bar name="Cover maturing" dataKey="hedges" fill="#10b981" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="py-16 text-center text-[13px] text-slate-400">Nothing falls due and no cover matures in the next 12 months. Receivables get a due date once an invoice has its BL date (or a due date) and is dispatched.</p>
                )}
              </Panel>
            </div>

            <Panel title="Exposure by order" subtitle={`Open exposure = larger of order value and invoiced, minus money received · invoices find their order by link or buyer PO ref · ${lines.length} line(s)`}>
              {lines.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] whitespace-nowrap">
                    <thead className="text-left text-[11px] tracking-wide text-slate-400 uppercase">
                      <tr className="border-b border-slate-100">
                        <th className="py-1.5 pr-3">Order / invoice</th>
                        <th className="py-1.5 pr-3">Company</th>
                        <th className="py-1.5 pr-3">Buyer</th>
                        <th className="py-1.5 pr-3 text-right">Order MT</th>
                        <th className="py-1.5 pr-3 text-right">MT to ship</th>
                        <th className="py-1.5 pr-3 text-right">Order value</th>
                        <th className="py-1.5 pr-3 text-right">Invoiced</th>
                        <th className="py-1.5 pr-3 text-right">Received</th>
                        <th className="py-1.5 pr-3 text-right">Open exposure</th>
                        <th className="py-1.5 pr-3 text-right">Covered</th>
                        <th className="py-1.5 pr-3">Cover</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => {
                        const pct = Math.max(0, Math.min(100, l.hedge_pct ?? 0));
                        const gap = Math.max(0, Number(l.exposure) - Number(l.hedged));
                        return (
                          <tr key={`${l.kind}-${l.id}`} className="border-b border-slate-50 hover:bg-slate-50">
                            <td className="py-1.5 pr-3 font-medium text-slate-800">
                              {l.number}
                              {l.kind === 'invoice' && <span className="ml-1 rounded bg-slate-100 px-1 py-0.5 text-[10px] font-normal text-slate-500">invoice, no order</span>}
                            </td>
                            <td className="py-1.5 pr-3">{txt(l.company)}</td>
                            <td className="py-1.5 pr-3">{txt(l.buyer)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">{formatAmount(l.order_mt || '0', 0)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">{formatAmount(l.pending_mt || '0', 0)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">{amt(l.value, '', 0)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">{amt(l.invoiced, '', 0)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums">{amt(l.received, '', 0)}</td>
                            <td className="py-1.5 pr-3 text-right font-semibold tabular-nums">{amt(l.exposure, '', 0)}</td>
                            <td className="py-1.5 pr-3 text-right tabular-nums text-emerald-700">{amt(l.hedged, '', 0)}</td>
                            <td className="py-1.5 pr-3">
                              <div className="flex items-center gap-1.5">
                                <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
                                  <div className={`h-full ${pct >= 75 ? 'bg-emerald-500' : pct >= 50 ? 'bg-amber-500' : 'bg-rose-500'}`} style={{ width: `${pct}%` }} />
                                </div>
                                <span className="text-[11px] text-slate-500 tabular-nums">{l.hedge_pct ?? 0}%</span>
                              </div>
                            </td>
                            <td className="py-1.5 text-right">
                              {gap > 0.5 && (
                                <button
                                  type="button"
                                  className="rounded border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700 hover:bg-brand-100"
                                  onClick={() =>
                                    setPanel({
                                      kind: 'form',
                                      prefill: { currencyCode: l.currency, amount: String(Math.round(gap * 100) / 100), proformaInvoiceId: l.kind === 'order' ? l.id : '', commercialInvoiceId: l.kind === 'invoice' ? l.id : '' },
                                    })
                                  }
                                >
                                  Hedge the rest
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="py-6 text-center text-[12.5px] text-slate-400">No open foreign-currency exposure. Confirmed orders and unpaid invoices in {active} appear here.</p>
              )}
            </Panel>

            <Panel
              title="Hedge contracts"
              subtitle={`${hedges.length} ${showAll ? 'in total' : 'open'} · click a contract to utilise, cancel, roll over or edit it`}
              right={
                <label className="flex items-center gap-1.5 text-[12px] text-slate-600">
                  <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="size-3.5 accent-slate-700" />
                  Show closed & cancelled
                </label>
              }
            >
              {hedges.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] whitespace-nowrap">
                    <thead className="text-left text-[11px] tracking-wide text-slate-400 uppercase">
                      <tr className="border-b border-slate-100">
                        <th className="py-1.5 pr-3">Reference</th>
                        <th className="py-1.5 pr-3">Instrument</th>
                        <th className="py-1.5 pr-3">Company · bank</th>
                        <th className="py-1.5 pr-3">Covers</th>
                        <th className="py-1.5 pr-3">Maturity</th>
                        <th className="py-1.5 pr-3 text-right">Amount</th>
                        <th className="py-1.5 pr-3 text-right">Open</th>
                        <th className="py-1.5 pr-3 text-right">Rate</th>
                        <th className="py-1.5 pr-3 text-right">MTM (₹)</th>
                        <th className="py-1.5">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {hedges.map((h) => (
                        <tr key={h.id} onClick={() => setPanel({ kind: 'detail', id: h.id })} className="cursor-pointer border-b border-slate-50 hover:bg-slate-50">
                          <td className="py-1.5 pr-3 font-medium text-brand-700">{txt(h.reference)}</td>
                          <td className="py-1.5 pr-3">
                            {hedgeInstrument(h.instrument)?.label ?? h.instrument}
                            {h.option_type ? ` · ${h.option_type.toLowerCase()}` : ''}
                          </td>
                          <td className="py-1.5 pr-3">
                            {txt(h.company)}
                            {h.counterparty ? <span className="text-slate-400"> · {h.counterparty}</span> : null}
                          </td>
                          <td className="py-1.5 pr-3">{h.order_number ?? h.invoice_number ?? '—'}</td>
                          <td className="py-1.5 pr-3">
                            {dmy(h.maturity_date)}{' '}
                            {h.status === 'OPEN' && (
                              <span className={`text-[11px] ${h.matured_open ? 'font-medium text-rose-600' : h.maturing_soon ? 'font-medium text-amber-600' : 'text-slate-400'}`}>
                                {h.days_to_maturity < 0 ? `${Math.abs(h.days_to_maturity)}d overdue` : `in ${h.days_to_maturity}d`}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{amt(h.amount, '', 0)}</td>
                          <td className="py-1.5 pr-3 text-right font-semibold tabular-nums">{amt(h.open, '', 0)}</td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{formatAmount(h.rate, 4)}</td>
                          <td className={`py-1.5 pr-3 text-right tabular-nums ${signTone(h.mtm_inr)}`}>{h.status === 'OPEN' ? formatAmount(h.mtm_inr, 0) : '—'}</td>
                          <td className="py-1.5">
                            <Badge tone={STATUS_TONE[h.status]}>{h.status.toLowerCase()}</Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="py-6 text-center text-[12.5px] text-slate-400">No {showAll ? '' : 'open '}contracts in {active}. Press “New hedge” to record a forward, option, future, PCFC loan or natural hedge.</p>
              )}
            </Panel>

            <HedgingExplainer />
          </div>
        )}
      </div>

      {panel?.kind === 'form' && <HedgeForm hedge={panel.hedge} prefill={panel.prefill} lookups={lookups.data} spots={d?.spots ?? {}} onClose={() => setPanel(null)} onSaved={() => (refresh(), setPanel(null))} />}
      {panel?.kind === 'detail' && detail && (
        <HedgeDetail
          hedge={detail}
          hasSuccessor={!!d?.hedges.some((x) => x.rolled_from_id === detail.id)}
          onClose={() => setPanel(null)}
          onChanged={refresh}
          onAction={(kind) => setPanel(kind === 'edit' ? { kind: 'form', hedge: detail } : { kind, hedge: detail })}
        />
      )}
      {(panel?.kind === 'utilise' || panel?.kind === 'cancel' || panel?.kind === 'rollover') && (
        <HedgeActionForm kind={panel.kind} hedge={panel.hedge} lookups={lookups.data} spot={d?.spots[panel.hedge.currency_code]?.rate ?? null} onClose={() => setPanel({ kind: 'detail', id: panel.hedge.id })} onDone={() => (refresh(), setPanel({ kind: 'detail', id: panel.hedge.id }))} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ book / edit a hedge

interface HedgeDraft {
  instrument: string;
  optionType: string;
  companyId: string;
  proformaInvoiceId: string;
  commercialInvoiceId: string;
  counterparty: string;
  reference: string;
  currencyCode: string;
  bookingDate: string;
  maturityFrom: string;
  maturityDate: string;
  amount: string;
  rate: string;
  strikeHigh: string;
  premiumInr: string;
  note: string;
}

function HedgeForm({ hedge, prefill, lookups, spots, onClose, onSaved }: { hedge?: Hedge; prefill?: Partial<HedgeDraft>; lookups?: Lookups; spots: Record<string, Spot>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<HedgeDraft>(() => ({
    instrument: hedge?.instrument ?? 'FORWARD',
    optionType: hedge?.option_type ?? 'PUT',
    companyId: '',
    proformaInvoiceId: hedge?.proforma_invoice_id ?? '',
    commercialInvoiceId: hedge?.commercial_invoice_id ?? '',
    counterparty: hedge?.counterparty ?? '',
    reference: hedge?.reference ?? '',
    currencyCode: hedge?.currency_code ?? 'USD',
    bookingDate: hedge?.booking_date ?? todayIso(),
    maturityFrom: hedge?.maturity_from ?? '',
    maturityDate: hedge?.maturity_date ?? '',
    amount: hedge?.amount ?? '',
    rate: hedge?.rate ?? '',
    strikeHigh: hedge?.strike_high ?? '',
    premiumInr: hedge?.premium_inr ?? '',
    note: hedge?.note ?? '',
    ...prefill,
  }));
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<HedgeDraft>) => setF((v) => ({ ...v, ...patch }));
  const info = hedgeInstrument(f.instrument);
  const spot = spots[f.currencyCode]?.rate ?? null;
  const preview = useMemo(() => {
    if (!spot || !isDecimal(f.amount) || !isDecimal(f.rate)) return null;
    return hedgeMtm({ instrument: f.instrument, optionType: f.optionType, rate: f.rate, strikeHigh: isDecimal(f.strikeHigh) ? f.strikeHigh : null, premiumInr: isDecimal(f.premiumInr) ? f.premiumInr : null }, f.amount, spot);
  }, [f, spot]);
  const linked = Boolean(f.proformaInvoiceId || f.commercialInvoiceId);

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        instrument: f.instrument,
        optionType: f.instrument === 'OPTION' ? f.optionType : null,
        counterparty: f.counterparty || null,
        reference: f.reference || null,
        currencyCode: f.currencyCode,
        bookingDate: f.bookingDate,
        maturityFrom: f.instrument === 'FORWARD' && f.maturityFrom ? f.maturityFrom : null,
        maturityDate: f.maturityDate,
        amount: f.amount.trim(),
        rate: f.rate.trim(),
        strikeHigh: f.instrument === 'OPTION' && f.optionType === 'COLLAR' ? f.strikeHigh.trim() || null : null,
        premiumInr: f.instrument === 'OPTION' ? f.premiumInr.trim() || null : null,
        proformaInvoiceId: f.proformaInvoiceId || null,
        commercialInvoiceId: f.commercialInvoiceId || null,
        note: f.note || null,
      };
      if (hedge) await api.put(`/directors/hedges/${hedge.id}`, { ...body, version: hedge.version });
      else await api.post('/directors/hedges', { ...body, companyId: f.companyId || null });
      toast.success(hedge ? 'Hedge updated' : 'Hedge recorded');
      onSaved();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SidePanel
      title={hedge ? `Edit ${txt(hedge.reference)}` : 'Record a hedge'}
      subtitle="Copy the figures from the bank's / exchange's confirmation — that is the source of truth"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()} disabled={!f.maturityDate || !f.amount || !f.rate}>
            {hedge ? 'Save changes' : 'Record hedge'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormRow label="Instrument" help={info?.help} span2>
          <select className="field-input" value={f.instrument} onChange={(e) => set({ instrument: e.target.value })}>
            {HEDGE_INSTRUMENTS.map((i) => (
              <option key={i.key} value={i.key}>{i.label}</option>
            ))}
          </select>
        </FormRow>
        {f.instrument === 'OPTION' && (
          <FormRow label="Option" help="Put = right to sell USD at the strike (the usual exporter cover). Collar = bought put + sold call.">
            <select className="field-input" value={f.optionType} onChange={(e) => set({ optionType: e.target.value })}>
              {OPTION_TYPES.map((o) => (
                <option key={o} value={o}>{o === 'COLLAR' ? 'Zero-cost collar' : o.charAt(0) + o.slice(1).toLowerCase()}</option>
              ))}
            </select>
          </FormRow>
        )}
        <FormRow label="Covers order" help="Links the cover to the order's exposure">
          <OrderSelect value={f.proformaInvoiceId} onChange={(v) => set({ proformaInvoiceId: v, commercialInvoiceId: '' })} lookups={lookups} currency={f.currencyCode} />
        </FormRow>
        <FormRow label="…or a single invoice">
          <InvoiceSelect value={f.commercialInvoiceId} onChange={(v) => set({ commercialInvoiceId: v })} lookups={lookups} orderId={f.proformaInvoiceId || undefined} />
        </FormRow>
        {!hedge && (
          <FormRow label="Company that booked it" help={linked ? 'Leave blank to use the linked order / invoice’s company' : 'Required when nothing is linked'}>
            <CompanySelect value={f.companyId} onChange={(v) => set({ companyId: v })} lookups={lookups} />
          </FormRow>
        )}
        <FormRow label="Bank / exchange">
          <input className="field-input" value={f.counterparty} onChange={(e) => set({ counterparty: e.target.value })} placeholder="e.g. HDFC Bank, NSE" />
        </FormRow>
        <FormRow label="Deal / contract no.">
          <input className="field-input" value={f.reference} onChange={(e) => set({ reference: e.target.value })} />
        </FormRow>
        <FormRow label="Currency">
          <input className="field-input uppercase" maxLength={3} value={f.currencyCode} onChange={(e) => set({ currencyCode: e.target.value.toUpperCase() })} />
        </FormRow>
        <FormRow label="Booking date">
          <input type="date" className="field-input" value={f.bookingDate} onChange={(e) => set({ bookingDate: e.target.value })} />
        </FormRow>
        {f.instrument === 'FORWARD' && (
          <FormRow label="Window from (option-dated)" help="Blank = a fixed-date forward">
            <input type="date" className="field-input" value={f.maturityFrom} onChange={(e) => set({ maturityFrom: e.target.value })} />
          </FormRow>
        )}
        <FormRow label={f.instrument === 'FORWARD' && f.maturityFrom ? 'Window to (maturity)' : 'Maturity date'}>
          <input type="date" className="field-input" value={f.maturityDate} onChange={(e) => set({ maturityDate: e.target.value })} />
        </FormRow>
        <FormRow label={`Amount (${f.currencyCode})`}>
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
        </FormRow>
        <FormRow label={rateLabel(f.instrument, f.optionType)}>
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: e.target.value })} placeholder={spot ? `today ${formatAmount(spot, 2)}` : ''} />
        </FormRow>
        {f.instrument === 'OPTION' && f.optionType === 'COLLAR' && (
          <FormRow label="Call (upper) strike — ₹ per unit">
            <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.strikeHigh} onChange={(e) => set({ strikeHigh: e.target.value })} />
          </FormRow>
        )}
        {f.instrument === 'OPTION' && (
          <FormRow label="Premium paid (₹)" help="0 for a zero-cost collar">
            <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.premiumInr} onChange={(e) => set({ premiumInr: e.target.value })} />
          </FormRow>
        )}
        <FormRow label="Note" span2>
          <textarea className="field-input" rows={2} value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </FormRow>
      </div>
      {preview != null && (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Stat label={`Today's ${f.currencyCode}/INR`} value={spot ? `₹ ${formatAmount(spot, 4)}` : '—'} />
          <Stat label="Worth today vs market (₹, approx.)" value={inr(preview)} tone={signTone(preview)} />
        </div>
      )}
    </SidePanel>
  );
}

// ------------------------------------------------------------------ one contract: figures, history, actions

function HedgeDetail({ hedge: h, hasSuccessor, onClose, onChanged, onAction }: { hedge: Hedge; hasSuccessor: boolean; onClose: () => void; onChanged: () => void; onAction: (kind: 'edit' | 'utilise' | 'cancel' | 'rollover') => void }) {
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState('');
  const isOpen = h.status === 'OPEN' && cmp(h.open, 0) > 0;

  const del = async () => {
    setBusy(true);
    try {
      await api.del(`/directors/hedges/${h.id}`, { reason: reason || undefined });
      toast.success('Hedge deleted');
      onChanged();
      onClose();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };
  const removeEvent = async (id: string) => {
    if (!window.confirm('Remove this entry? The hedge’s open amount goes back up.')) return;
    try {
      await api.del(`/directors/hedge-events/${id}`, {});
      toast.success('Entry removed');
      onChanged();
    } catch (e) {
      showError(e);
    }
  };

  return (
    <SidePanel
      wide
      title={`${txt(h.reference)} · ${hedgeInstrument(h.instrument)?.label ?? h.instrument}${h.option_type ? ` (${h.option_type.toLowerCase()})` : ''}`}
      subtitle={`${txt(h.company)}${h.counterparty ? ` · ${h.counterparty}` : ''} · booked ${dmy(h.booking_date)} · matures ${h.maturity_from ? `${dmy(h.maturity_from)} – ` : ''}${dmy(h.maturity_date)}`}
      onClose={onClose}
      footer={
        confirmDelete ? (
          <>
            <input className="field-input max-w-xs" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Keep</Button>
            <Button variant="danger" loading={busy} onClick={() => void del()}>Delete hedge</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmDelete(true)} disabled={hasSuccessor} title={hasSuccessor ? 'Rolled over — delete the new contract first' : undefined}>
              Delete
            </Button>
            <Button icon={<Pencil className="size-3.5" />} onClick={() => onAction('edit')}>Edit</Button>
            {isOpen && (
              <>
                <Button icon={<ArrowRightLeft className="size-3.5" />} onClick={() => onAction('utilise')}>Utilise</Button>
                <Button icon={<Ban className="size-3.5" />} onClick={() => onAction('cancel')}>Cancel part</Button>
                <Button variant="primary" icon={<Repeat2 className="size-3.5" />} onClick={() => onAction('rollover')}>Roll over</Button>
              </>
            )}
          </>
        )
      }
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="Amount" value={amt(h.amount, h.currency_code)} />
        <Stat label="Utilised" value={amt(h.utilised, h.currency_code)} />
        <Stat label="Cancelled" value={amt(h.cancelled, h.currency_code)} />
        <Stat label="Open" value={amt(h.open, h.currency_code)} tone="text-brand-700" />
        <Stat label={rateLabel(h.instrument, h.option_type).replace(' — ₹ per unit', '')} value={`₹ ${formatAmount(h.rate, 4)}`} />
        {h.strike_high ? <Stat label="Upper strike" value={`₹ ${formatAmount(h.strike_high, 4)}`} /> : null}
        {h.premium_inr ? <Stat label="Premium" value={inr(h.premium_inr)} /> : null}
        <Stat label="Today's rate" value={h.spot ? `₹ ${formatAmount(h.spot, 4)}` : '—'} />
        <Stat label="MTM on open (₹)" value={isOpen ? inr(h.mtm_inr) : '—'} tone={signTone(h.mtm_inr)} />
        <Stat label="Realised (₹)" value={inr(h.cancel_pnl_inr)} tone={signTone(h.cancel_pnl_inr)} />
        <Stat label="Status" value={<Badge tone={STATUS_TONE[h.status]}>{h.status.toLowerCase()}</Badge>} />
        <Stat label="Covers" value={h.order_number ?? h.invoice_number ?? '—'} />
      </div>
      {h.note ? <p className="mt-3 rounded border border-slate-100 bg-slate-50 px-3 py-2 text-[12.5px] whitespace-pre-line text-slate-600">{h.note}</p> : null}

      <h3 className="mt-5 mb-2 text-[12px] font-semibold tracking-wide text-slate-500 uppercase">History</h3>
      {h.events.length ? (
        <table className="w-full text-[12px]">
          <thead className="bg-slate-50 text-left text-[11px] text-slate-500">
            <tr>
              <th className="px-2.5 py-1.5 font-medium">Date</th>
              <th className="px-2.5 py-1.5 font-medium">What</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Amount</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Rate</th>
              <th className="px-2.5 py-1.5 text-right font-medium">Gain / loss (₹)</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {h.events.map((e) => (
              <tr key={String(e.id)} className="border-t border-slate-100">
                <td className="px-2.5 py-1.5">{dmy(e.date)}</td>
                <td className="px-2.5 py-1.5">
                  {e.kind === 'UTILISE' ? `Utilised${e.invoice_number ? ` · ${String(e.invoice_number)}` : ''}` : 'Cancelled'}
                  {e.note ? <span className="block text-[11px] text-slate-400">{String(e.note)}</span> : null}
                </td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{amt(e.amount, h.currency_code)}</td>
                <td className="px-2.5 py-1.5 text-right tabular-nums">{e.rate ? formatAmount(String(e.rate), 4) : '—'}</td>
                <td className={`px-2.5 py-1.5 text-right tabular-nums ${signTone(e.pnl_inr)}`}>{e.kind === 'CANCEL' ? formatAmount(String(e.pnl_inr ?? 0), 0) : '—'}</td>
                <td className="px-1 py-1.5 text-right">
                  <button type="button" onClick={() => void removeEvent(String(e.id))} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600" aria-label="Remove entry" title="Remove this entry">
                    <Undo2 className="size-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="rounded border border-dashed border-slate-200 py-3 text-center text-[12px] text-slate-400">Nothing utilised or cancelled yet.</p>
      )}
    </SidePanel>
  );
}

// ------------------------------------------------------------------ utilise / cancel / roll over

function HedgeActionForm({ kind, hedge: h, lookups, spot, onClose, onDone }: { kind: 'utilise' | 'cancel' | 'rollover'; hedge: Hedge; lookups?: Lookups; spot: string | null; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(todayIso());
  const [amount, setAmount] = useState(h.open);
  const [rate, setRate] = useState(kind === 'utilise' ? h.rate : (spot ?? ''));
  const [invoiceId, setInvoiceId] = useState('');
  const [newRate, setNewRate] = useState('');
  const [newMaturity, setNewMaturity] = useState('');
  const [newReference, setNewReference] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const pnlBase = kind === 'rollover' ? h.open : amount;
  const pnl = kind !== 'utilise' && isDecimal(rate) && isDecimal(pnlBase) ? cancellationPnl(h.rate, rate, pnlBase) : null;

  const submit = async () => {
    setBusy(true);
    try {
      if (kind === 'utilise') await api.post(`/directors/hedges/${h.id}/utilise`, { date, amount, rate: rate || null, commercialInvoiceId: invoiceId || null, note: note || null });
      else if (kind === 'cancel') await api.post(`/directors/hedges/${h.id}/cancel`, { date, amount, rate, note: note || null });
      else await api.post(`/directors/hedges/${h.id}/rollover`, { date, cancelRate: rate, newRate, newMaturityDate: newMaturity, newReference: newReference || null, note: note || null });
      toast.success(kind === 'utilise' ? 'Utilisation recorded' : kind === 'cancel' ? 'Cancellation recorded' : 'Rolled over — new contract opened');
      onDone();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  const title = kind === 'utilise' ? 'Utilise — convert a receipt under this hedge' : kind === 'cancel' ? 'Cancel part of this hedge' : 'Roll over to a later date';
  return (
    <SidePanel
      title={title}
      subtitle={`${txt(h.reference)} · open ${amt(h.open, h.currency_code)} @ ₹${formatAmount(h.rate, 4)}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Back</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()} disabled={kind === 'rollover' ? !rate || !newRate || !newMaturity : !amount}>
            {kind === 'utilise' ? 'Record utilisation' : kind === 'cancel' ? 'Record cancellation' : 'Roll over'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormRow label="Date">
          <input type="date" className="field-input" value={date} onChange={(e) => setDate(e.target.value)} />
        </FormRow>
        {kind !== 'rollover' && (
          <FormRow label={`Amount (${h.currency_code})`} help={`Up to ${formatAmount(h.open, 2)}`}>
            <input className="field-input text-right tabular-nums" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </FormRow>
        )}
        <FormRow label={kind === 'utilise' ? 'Rate realised (₹)' : 'Bank’s cancellation rate (₹)'} help={kind === 'utilise' ? 'Defaults to the contract rate' : spot ? `Today's market ₹${formatAmount(spot, 4)}` : undefined}>
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
        </FormRow>
        {kind === 'utilise' && (
          <FormRow label="Against invoice" help="The export receipt converted under this hedge">
            <InvoiceSelect value={invoiceId} onChange={setInvoiceId} lookups={lookups} />
          </FormRow>
        )}
        {kind === 'rollover' && (
          <>
            <FormRow label="New contract rate (₹)">
              <input className="field-input text-right tabular-nums" inputMode="decimal" value={newRate} onChange={(e) => setNewRate(e.target.value)} />
            </FormRow>
            <FormRow label="New maturity date">
              <input type="date" className="field-input" value={newMaturity} onChange={(e) => setNewMaturity(e.target.value)} />
            </FormRow>
            <FormRow label="New deal no." help="Blank = keep the same">
              <input className="field-input" value={newReference} onChange={(e) => setNewReference(e.target.value)} />
            </FormRow>
          </>
        )}
        <FormRow label="Note" span2>
          <input className="field-input" value={note} onChange={(e) => setNote(e.target.value)} />
        </FormRow>
      </div>
      {pnl != null && (
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Stat label={kind === 'rollover' ? `Cancel open ${formatAmount(h.open, 2)}` : 'Cancel'} value={`@ ₹${formatAmount(rate || '0', 4)}`} />
          <Stat label="Gain / loss booked (₹)" value={inr(pnl)} tone={signTone(pnl)} />
        </div>
      )}
      {kind === 'rollover' && <p className="mt-3 text-[11.5px] text-slate-500">The open amount is cancelled at the cancellation rate (gain/loss booked) and a new contract for the same amount opens at the new rate and maturity, linked to this one.</p>}
    </SidePanel>
  );
}

// ------------------------------------------------------------------ the concept, in plain words

function HedgingExplainer() {
  return (
    <Collapsible id="hedging-explainer" title="How dollar hedging works" summary="Instruments, mark-to-market, cancellation & roll-over — in plain words" openLabel="Read">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <ExplainCard title="Why hedge" icon={<ShieldCheck className="size-4" />}>
          You sell in USD but pay costs in ₹. Between the order and the payment the USD/INR rate moves. If the rupee strengthens, the same USD
          brings fewer rupees. Cover fixes (or floors) the rate for part of what you are waiting to receive — the <b>exposure</b>.
        </ExplainCard>
        {HEDGE_INSTRUMENTS.map((i) => (
          <ExplainCard key={i.key} title={i.label} icon={<Coins className="size-4" />}>
            {i.help}
          </ExplainCard>
        ))}
        <ExplainCard title="Hedge ratio" icon={<CalendarClock className="size-4" />}>
          Covered ÷ exposure. Many exporters keep a policy band (for example 50–80%) rather than 100%, so they still gain if the rupee weakens. Thin cover
          on large orders is flagged above.
        </ExplainCard>
        <ExplainCard title="Mark-to-market (MTM)" icon={<TrendingUp className="size-4" />}>
          What the open cover is worth today: (contract rate − today's rate) × open amount for forwards. Positive = in your favour. This page uses today's
          market rate; the bank's own MTM also prices the forward points left, so treat it as an estimate.
        </ExplainCard>
        <ExplainCard title="Utilise, cancel, roll over" icon={<Repeat2 className="size-4" />}>
          <b>Utilise</b> when a receipt is converted under the contract. <b>Cancel</b> what you no longer need — the bank settles the difference (gain or loss).
          <b> Roll over</b> when the payment is delayed: cancel the rest and book a new contract to a later date.
        </ExplainCard>
      </div>
    </Collapsible>
  );
}

function ExplainCard({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3">
      <div className="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-700">
        <span className="text-brand-600">{icon}</span>
        {title}
      </div>
      <p className="text-[12px] leading-relaxed text-slate-600">{children}</p>
    </div>
  );
}
