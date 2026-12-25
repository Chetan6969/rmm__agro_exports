/**
 * Directors → Export interest (its own page, directors only). All the interest that comes with export
 * finance: usance and overdue interest the buyer pays, bill-discounting and packing-credit interest the
 * bank charges, and the interest-equalisation benefit — what is expected, what has been settled, what
 * still needs recording, and the margin after interest.
 */
import { INTEREST_KINDS, INTEREST_STATUSES, addDays, daysBetween, defaultDayBasis, formatAmount, interestAmount, interestKind, isDecimal } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownCircle, ArrowUpCircle, CheckCircle2, Lightbulb, Pencil, Percent, Plus, RotateCcw, Scale, Trash2, TrendingUp, XCircle } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Kpi, Panel } from '../../components/mis';
import { Badge, Button, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { Collapsible } from './Collapsible';
import { CompanySelect, FormRow, InvoiceSelect, NotForYou, OrderSelect, SidePanel, Stat, amt, dmy, signTone, todayIso, txt, useDirectorGate, useLookups, type Lookups, type Row } from './treasury-ui';

type Ccy = 'USD' | 'INR';
interface Entry extends Row {
  id: string;
  company: string;
  kind: string;
  direction: 'income' | 'cost';
  counterparty: string | null;
  reference: string | null;
  currency_code: string;
  principal: string;
  rate_pct: string;
  from_date: string;
  to_date: string;
  days: number;
  day_basis: number;
  computed_amount: string;
  actual_amount: string | null;
  status: 'EXPECTED' | 'SETTLED' | 'WAIVED';
  settled_date: string | null;
  note: string | null;
  version: number;
  commercial_invoice_id: string | null;
  invoice_number: string | null;
  proforma_invoice_id: string | null;
  order_number: string | null;
  buyer: string;
  value: string;
  value_rpt: string;
}
interface Overview {
  currency: Ccy;
  totals: { income_expected: string; income_settled: string; cost_expected: string; cost_settled: string; net_settled: string; net_total: string; waived: number; open: number };
  byKind: { kind: string; direction: 'income' | 'cost'; count: number; value_rpt: string }[];
  entries: Entry[];
  suggestions: {
    usance: (Row & { id: string; number: string; company: string; buyer: string; currency: string; principal: string; bl_date: string | null; tenor: number; order_number: string | null; ready: boolean })[];
    overdue: (Row & { id: string; number: string; company: string; buyer: string; currency: string; pending: string; due_date: string; days_overdue: number })[];
  };
  margin: { invoiced_rpt: string; costs_rpt: string; margin_rpt: string; after_interest_rpt: string };
}

interface Draft {
  kind: string;
  commercialInvoiceId: string;
  proformaInvoiceId: string;
  companyId: string;
  counterparty: string;
  reference: string;
  currencyCode: string;
  principal: string;
  ratePct: string;
  fromDate: string;
  toDate: string;
  dayBasis: 360 | 365;
  status: 'EXPECTED' | 'SETTLED' | 'WAIVED';
  actualAmount: string;
  settledDate: string;
  note: string;
}
type PanelState = { kind: 'form'; entry?: Entry; prefill?: Partial<Draft> } | { kind: 'detail'; id: string } | { kind: 'settle'; entry: Entry };

const STATUS_TONE = { EXPECTED: 'blue', SETTLED: 'green', WAIVED: 'slate' } as const;
const money0 = (v: unknown, ccy: string) => amt(v, ccy, 0);

export function InterestPage() {
  const { isDirector } = useDirectorGate();
  const qc = useQueryClient();
  const [ccy, setCcy] = useState<Ccy>('USD');
  const q = useQuery({ queryKey: ['directors', 'interest', ccy], queryFn: () => api.get<Overview>(`/directors/interest?ccy=${ccy}`), enabled: isDirector });
  const lookups = useLookups(isDirector);
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [filter, setFilter] = useState<'all' | 'EXPECTED' | 'SETTLED' | 'WAIVED'>('all');
  const refresh = () => qc.invalidateQueries({ queryKey: ['directors', 'interest'] });

  if (!isDirector) return <NotForYou />;
  const d = q.data;
  const t = d?.totals;
  const entries = (d?.entries ?? []).filter((e) => filter === 'all' || e.status === filter);
  const detail = panel?.kind === 'detail' ? d?.entries.find((e) => e.id === panel.id) : undefined;
  const sugCount = (d?.suggestions.usance.length ?? 0) + (d?.suggestions.overdue.length ?? 0);

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-slate-50">
      <PageHeader
        title="Export interest"
        subtitle="All companies · directors only — usance & overdue interest from buyers, discounting & packing-credit interest to banks, interest-equalisation benefit"
        actions={
          <div className="flex items-center gap-2">
            <div className="flex overflow-hidden rounded-lg border border-slate-200 text-[12px]">
              {(['USD', 'INR'] as const).map((c) => (
                <button key={c} onClick={() => setCcy(c)} className={`px-3 py-1.5 font-medium ${ccy === c ? 'bg-slate-800 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
                  {c}
                </button>
              ))}
            </div>
            <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setPanel({ kind: 'form' })}>
              Add interest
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
              <Kpi label="Interest received" value={money0(t?.income_settled ?? '0', ccy)} tone="emerald" icon={<ArrowDownCircle className="size-5" />} sub="Settled income (usance, overdue, subvention)" />
              <Kpi label="Income expected" value={money0(t?.income_expected ?? '0', ccy)} tone="teal" icon={<TrendingUp className="size-5" />} sub="Worked out, not received yet" />
              <Kpi label="Interest paid" value={money0(t?.cost_settled ?? '0', ccy)} tone="rose" icon={<ArrowUpCircle className="size-5" />} sub="Discounting & packing credit settled" />
              <Kpi label="Cost expected" value={money0(t?.cost_expected ?? '0', ccy)} tone="amber" icon={<Percent className="size-5" />} sub="Still to be charged" />
              <Kpi label="Net interest" value={money0(t?.net_total ?? '0', ccy)} tone={Number(t?.net_total ?? 0) >= 0 ? 'indigo' : 'rose'} icon={<Scale className="size-5" />} sub={`Settled ${money0(t?.net_settled ?? '0', ccy)} · ${t?.open ?? 0} open`} />
              <Kpi label="Margin after interest" value={money0(d?.margin.after_interest_rpt ?? '0', ccy)} tone="violet" icon={<TrendingUp className="size-5" />} sub={`Sale − shipment costs ${money0(d?.margin.margin_rpt ?? '0', ccy)} ± interest`} />
            </div>

            {sugCount > 0 && d && (
              <Panel title="To record" subtitle="Interest the ERP expects but nobody has entered yet — press Record to prefill it">
                <div className="grid gap-4 lg:grid-cols-2">
                  <div>
                    <h3 className="mb-1.5 text-[12px] font-semibold text-slate-600">Usance interest — orders on usance terms</h3>
                    {d.suggestions.usance.length ? (
                      <ul className="divide-y divide-slate-100 rounded border border-slate-100">
                        {d.suggestions.usance.map((u) => (
                          <li key={u.id} className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-slate-800">{u.number} · {u.buyer}</div>
                              <div className="text-[11.5px] text-slate-500">
                                {amt(u.principal, u.currency, 0)} · {u.tenor} days usance{u.order_number ? ` · ${u.order_number}` : ''}
                                {u.ready ? ` · BL ${dmy(u.bl_date)}` : ''}
                              </div>
                            </div>
                            {u.ready ? (
                              <Button
                                onClick={() =>
                                  setPanel({
                                    kind: 'form',
                                    prefill: { kind: 'USANCE', commercialInvoiceId: u.id, currencyCode: u.currency || 'USD', principal: u.principal, fromDate: u.bl_date ?? '', toDate: u.bl_date ? addDays(u.bl_date, Number(u.tenor)) : '', dayBasis: defaultDayBasis(u.currency) },
                                  })
                                }
                              >
                                Record
                              </Button>
                            ) : (
                              <span className="text-[11.5px] text-amber-600">needs BL date</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[12px] text-slate-400">Every usance invoice has its interest recorded.</p>
                    )}
                  </div>
                  <div>
                    <h3 className="mb-1.5 text-[12px] font-semibold text-slate-600">Overdue interest — paid late, still accruing</h3>
                    {d.suggestions.overdue.length ? (
                      <ul className="divide-y divide-slate-100 rounded border border-slate-100">
                        {d.suggestions.overdue.map((o) => (
                          <li key={o.id} className="flex items-center gap-2 px-3 py-2 text-[12.5px]">
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-slate-800">{o.number} · {o.buyer}</div>
                              <div className="text-[11.5px] text-slate-500">{amt(o.pending, o.currency, 0)} pending · due {dmy(o.due_date)} · <span className="font-medium text-rose-600">{o.days_overdue}d overdue</span></div>
                            </div>
                            <Button
                              onClick={() =>
                                setPanel({ kind: 'form', prefill: { kind: 'OVERDUE', commercialInvoiceId: o.id, currencyCode: o.currency || 'USD', principal: o.pending, fromDate: o.due_date, toDate: todayIso(), dayBasis: defaultDayBasis(o.currency) } })
                              }
                            >
                              Record
                            </Button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-[12px] text-slate-400">Nothing overdue without an interest entry.</p>
                    )}
                  </div>
                </div>
              </Panel>
            )}

            {d && d.byKind.length > 0 && (
              <Panel title="By kind" subtitle={`Income and cost per interest kind (${ccy}, waived excluded)`}>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
                  {d.byKind.map((k) => (
                    <div key={k.kind} className="rounded-lg border border-slate-100 bg-slate-50/60 px-3 py-2">
                      <div className="flex items-center justify-between text-[11px] text-slate-500">
                        {interestKind(k.kind)?.label ?? k.kind}
                        <Badge tone={k.direction === 'income' ? 'green' : 'amber'}>{k.direction}</Badge>
                      </div>
                      <div className={`mt-1 text-[15px] font-semibold tabular-nums ${k.direction === 'income' ? 'text-emerald-700' : 'text-rose-600'}`}>{money0(k.value_rpt, ccy)}</div>
                      <div className="text-[11px] text-slate-400">{k.count} entr{k.count === 1 ? 'y' : 'ies'}</div>
                    </div>
                  ))}
                </div>
              </Panel>
            )}

            <Panel
              title="Interest entries"
              subtitle={`${entries.length} shown · click an entry to settle, waive, edit or delete it`}
              right={
                <select className="field-input w-auto text-[12px]" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
                  <option value="all">All</option>
                  <option value="EXPECTED">Expected</option>
                  <option value="SETTLED">Settled</option>
                  <option value="WAIVED">Waived</option>
                </select>
              }
            >
              {entries.length ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] whitespace-nowrap">
                    <thead className="text-left text-[11px] tracking-wide text-slate-400 uppercase">
                      <tr className="border-b border-slate-100">
                        <th className="py-1.5 pr-3">Kind</th>
                        <th className="py-1.5 pr-3">Invoice / order</th>
                        <th className="py-1.5 pr-3">Company · bank</th>
                        <th className="py-1.5 pr-3 text-right">Principal</th>
                        <th className="py-1.5 pr-3 text-right">Rate</th>
                        <th className="py-1.5 pr-3">Period</th>
                        <th className="py-1.5 pr-3 text-right">Interest</th>
                        <th className="py-1.5 pr-3 text-right">In {ccy}</th>
                        <th className="py-1.5">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((e) => (
                        <tr key={e.id} onClick={() => setPanel({ kind: 'detail', id: e.id })} className="cursor-pointer border-b border-slate-50 hover:bg-slate-50">
                          <td className="py-1.5 pr-3">
                            <span className={`mr-1 inline-block size-2 rounded-full ${e.direction === 'income' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                            {interestKind(e.kind)?.label ?? e.kind}
                          </td>
                          <td className="py-1.5 pr-3 font-medium text-brand-700">{e.invoice_number ?? e.order_number ?? '—'}<span className="font-normal text-slate-400"> · {txt(e.buyer)}</span></td>
                          <td className="py-1.5 pr-3">{txt(e.company)}{e.counterparty ? <span className="text-slate-400"> · {e.counterparty}</span> : null}</td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{amt(e.principal, e.currency_code, 0)}</td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{formatAmount(e.rate_pct, 2)}%</td>
                          <td className="py-1.5 pr-3">{dmy(e.from_date)} – {dmy(e.to_date)} <span className="text-slate-400">({e.days}d/{e.day_basis})</span></td>
                          <td className="py-1.5 pr-3 text-right font-semibold tabular-nums">{amt(e.value, e.currency_code)}</td>
                          <td className={`py-1.5 pr-3 text-right tabular-nums ${e.status === 'WAIVED' ? 'text-slate-400 line-through' : e.direction === 'income' ? 'text-emerald-700' : 'text-rose-600'}`}>{money0(e.value_rpt, '')}</td>
                          <td className="py-1.5"><Badge tone={STATUS_TONE[e.status]}>{e.status.toLowerCase()}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="py-6 text-center text-[12.5px] text-slate-400">No interest entries{filter !== 'all' ? ` with status ${filter.toLowerCase()}` : ''}. Press “Add interest”, or record one from “To record”.</p>
              )}
            </Panel>

            <InterestExplainer />
          </div>
        )}
      </div>

      {panel?.kind === 'form' && <InterestForm entry={panel.entry} prefill={panel.prefill} lookups={lookups.data} onClose={() => setPanel(null)} onSaved={() => (refresh(), setPanel(null))} />}
      {panel?.kind === 'detail' && detail && <InterestDetail entry={detail} ccy={ccy} onClose={() => setPanel(null)} onChanged={refresh} onEdit={() => setPanel({ kind: 'form', entry: detail })} onSettle={() => setPanel({ kind: 'settle', entry: detail })} />}
      {panel?.kind === 'settle' && <SettleForm entry={panel.entry} onClose={() => setPanel({ kind: 'detail', id: panel.entry.id })} onDone={() => (refresh(), setPanel({ kind: 'detail', id: panel.entry.id }))} />}
    </div>
  );
}

// ------------------------------------------------------------------ add / edit

function InterestForm({ entry, prefill, lookups, onClose, onSaved }: { entry?: Entry; prefill?: Partial<Draft>; lookups?: Lookups; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Draft>(() => ({
    kind: entry?.kind ?? 'USANCE',
    commercialInvoiceId: entry?.commercial_invoice_id ?? '',
    proformaInvoiceId: entry?.proforma_invoice_id ?? '',
    companyId: '',
    counterparty: entry?.counterparty ?? '',
    reference: entry?.reference ?? '',
    currencyCode: entry?.currency_code ?? 'USD',
    principal: entry?.principal ?? '',
    ratePct: entry?.rate_pct ?? '',
    fromDate: entry?.from_date ?? todayIso(),
    toDate: entry?.to_date ?? '',
    dayBasis: (entry?.day_basis as 360 | 365) ?? 360,
    status: entry?.status ?? 'EXPECTED',
    actualAmount: entry?.actual_amount ?? '',
    settledDate: entry?.settled_date ?? '',
    note: entry?.note ?? '',
    ...prefill,
  }));
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Draft>) => setF((v) => ({ ...v, ...patch }));
  const info = interestKind(f.kind);
  const days = daysBetween(f.fromDate, f.toDate);
  const computed = useMemo(() => (isDecimal(f.principal) && isDecimal(f.ratePct) && days > 0 ? interestAmount(f.principal, f.ratePct, days, f.dayBasis) : null), [f.principal, f.ratePct, days, f.dayBasis]);
  const linked = Boolean(f.commercialInvoiceId || f.proformaInvoiceId);

  const pickInvoice = (id: string) => {
    const inv = lookups?.invoices.find((i) => i.id === id);
    set({ commercialInvoiceId: id, ...(inv && !f.principal ? { principal: inv.amount } : {}), ...(inv?.currency ? { currencyCode: inv.currency, dayBasis: defaultDayBasis(inv.currency) } : {}) });
  };

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        kind: f.kind,
        commercialInvoiceId: f.commercialInvoiceId || null,
        proformaInvoiceId: f.proformaInvoiceId || null,
        counterparty: f.counterparty || null,
        reference: f.reference || null,
        currencyCode: f.currencyCode,
        principal: f.principal.trim(),
        ratePct: f.ratePct.trim(),
        fromDate: f.fromDate,
        toDate: f.toDate,
        dayBasis: f.dayBasis,
        status: f.status,
        actualAmount: f.status === 'SETTLED' ? f.actualAmount.trim() || null : null,
        settledDate: f.status === 'SETTLED' ? f.settledDate || null : null,
        note: f.note || null,
      };
      if (entry) await api.put(`/directors/interest/${entry.id}`, { ...body, version: entry.version });
      else await api.post('/directors/interest', { ...body, companyId: f.companyId || null });
      toast.success(entry ? 'Interest entry updated' : 'Interest recorded');
      onSaved();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SidePanel
      title={entry ? 'Edit interest entry' : 'Record interest'}
      subtitle="Interest = principal × rate × days ÷ day basis — worked out for you"
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()} disabled={!f.principal || !f.ratePct || !f.fromDate || !f.toDate}>
            {entry ? 'Save changes' : 'Record interest'}
          </Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormRow label="Kind" help={info ? `${info.help} (${info.direction === 'income' ? 'income' : 'cost'})` : undefined} span2>
          <select className="field-input" value={f.kind} onChange={(e) => set({ kind: e.target.value })}>
            {INTEREST_KINDS.map((k) => (
              <option key={k.key} value={k.key}>{k.label} — {k.direction}</option>
            ))}
          </select>
        </FormRow>
        <FormRow label="Export invoice">
          <InvoiceSelect value={f.commercialInvoiceId} onChange={pickInvoice} lookups={lookups} />
        </FormRow>
        <FormRow label="Order" help={f.kind === 'PACKING_CREDIT' ? 'Packing credit is usually against the order' : 'Optional'}>
          <OrderSelect value={f.proformaInvoiceId} onChange={(v) => set({ proformaInvoiceId: v })} lookups={lookups} />
        </FormRow>
        {!entry && (
          <FormRow label="Company" help={linked ? 'Leave blank to use the linked invoice / order’s company' : 'Required when nothing is linked'}>
            <CompanySelect value={f.companyId} onChange={(v) => set({ companyId: v })} lookups={lookups} />
          </FormRow>
        )}
        <FormRow label="Bank / counterparty">
          <input className="field-input" value={f.counterparty} onChange={(e) => set({ counterparty: e.target.value })} />
        </FormRow>
        <FormRow label="Reference">
          <input className="field-input" value={f.reference} onChange={(e) => set({ reference: e.target.value })} placeholder="Bill / loan / LC ref" />
        </FormRow>
        <FormRow label="Currency">
          <input className="field-input uppercase" maxLength={3} value={f.currencyCode} onChange={(e) => set({ currencyCode: e.target.value.toUpperCase(), dayBasis: defaultDayBasis(e.target.value) })} />
        </FormRow>
        <FormRow label={`Principal (${f.currencyCode})`}>
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.principal} onChange={(e) => set({ principal: e.target.value })} />
        </FormRow>
        <FormRow label="Rate % per year">
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.ratePct} onChange={(e) => set({ ratePct: e.target.value })} placeholder="e.g. 6.5" />
        </FormRow>
        <FormRow label="From">
          <input type="date" className="field-input" value={f.fromDate} onChange={(e) => set({ fromDate: e.target.value })} />
        </FormRow>
        <FormRow label="To" help={days ? `${days} days` : undefined}>
          <input type="date" className="field-input" value={f.toDate} onChange={(e) => set({ toDate: e.target.value })} />
        </FormRow>
        <FormRow label="Days (sets “To”)">
          <input className="field-input text-right tabular-nums" inputMode="numeric" value={days || ''} onChange={(e) => (f.fromDate && /^\d+$/.test(e.target.value) ? set({ toDate: addDays(f.fromDate, Number(e.target.value)) }) : undefined)} />
        </FormRow>
        <FormRow label="Day basis" help="360 for foreign currency (market convention), 365 for INR">
          <select className="field-input" value={f.dayBasis} onChange={(e) => set({ dayBasis: Number(e.target.value) as 360 | 365 })}>
            <option value={360}>Actual / 360</option>
            <option value={365}>Actual / 365</option>
          </select>
        </FormRow>
        <FormRow label="Status">
          <select className="field-input" value={f.status} onChange={(e) => set({ status: e.target.value as Draft['status'], ...(e.target.value === 'SETTLED' && !f.settledDate ? { settledDate: todayIso() } : {}) })}>
            {INTEREST_STATUSES.map((s) => (
              <option key={s} value={s}>{s.charAt(0) + s.slice(1).toLowerCase()}</option>
            ))}
          </select>
        </FormRow>
        {f.status === 'SETTLED' && (
          <>
            <FormRow label="Settled on">
              <input type="date" className="field-input" value={f.settledDate} onChange={(e) => set({ settledDate: e.target.value })} />
            </FormRow>
            <FormRow label={`Actual amount (${f.currencyCode})`} help="Blank = the worked-out amount">
              <input className="field-input text-right tabular-nums" inputMode="decimal" value={f.actualAmount} onChange={(e) => set({ actualAmount: e.target.value })} />
            </FormRow>
          </>
        )}
        <FormRow label="Note" span2>
          <textarea className="field-input" rows={2} value={f.note} onChange={(e) => set({ note: e.target.value })} />
        </FormRow>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <Stat label="Days" value={days || '—'} />
        <Stat label="Basis" value={`Act/${f.dayBasis}`} />
        <Stat label={`Interest (${f.currencyCode})`} value={computed != null ? formatAmount(computed, 2) : '—'} tone={info?.direction === 'cost' ? 'text-rose-600' : 'text-emerald-700'} />
      </div>
    </SidePanel>
  );
}

// ------------------------------------------------------------------ one entry

function InterestDetail({ entry: e, ccy, onClose, onChanged, onEdit, onSettle }: { entry: Entry; ccy: Ccy; onClose: () => void; onChanged: () => void; onEdit: () => void; onSettle: () => void }) {
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [reason, setReason] = useState('');
  const setStatus = async (status: 'WAIVED' | 'EXPECTED') => {
    setBusy(true);
    try {
      await api.post(`/directors/interest/${e.id}/settle`, { status, date: status === 'WAIVED' ? todayIso() : null });
      toast.success(status === 'WAIVED' ? 'Marked as waived' : 'Re-opened as expected');
      onChanged();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  const del = async () => {
    setBusy(true);
    try {
      await api.del(`/directors/interest/${e.id}`, { reason: reason || undefined });
      toast.success('Interest entry deleted');
      onChanged();
      onClose();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel
      title={`${interestKind(e.kind)?.label ?? e.kind} · ${e.invoice_number ?? e.order_number ?? '—'}`}
      subtitle={`${txt(e.company)}${e.counterparty ? ` · ${e.counterparty}` : ''} · ${txt(e.buyer)}`}
      onClose={onClose}
      footer={
        confirmDelete ? (
          <>
            <input className="field-input max-w-xs" placeholder="Reason (optional)" value={reason} onChange={(ev) => setReason(ev.target.value)} />
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Keep</Button>
            <Button variant="danger" loading={busy} onClick={() => void del()}>Delete entry</Button>
          </>
        ) : (
          <>
            <Button variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmDelete(true)}>Delete</Button>
            <Button icon={<Pencil className="size-3.5" />} onClick={onEdit}>Edit</Button>
            {e.status === 'EXPECTED' ? (
              <>
                <Button icon={<XCircle className="size-3.5" />} loading={busy} onClick={() => void setStatus('WAIVED')}>Waive</Button>
                <Button variant="primary" icon={<CheckCircle2 className="size-3.5" />} onClick={onSettle}>{e.direction === 'income' ? 'Mark received' : 'Mark paid'}</Button>
              </>
            ) : (
              <Button icon={<RotateCcw className="size-3.5" />} loading={busy} onClick={() => void setStatus('EXPECTED')}>Re-open</Button>
            )}
          </>
        )
      }
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Direction" value={<Badge tone={e.direction === 'income' ? 'green' : 'amber'}>{e.direction}</Badge>} />
        <Stat label="Status" value={<Badge tone={STATUS_TONE[e.status]}>{e.status.toLowerCase()}</Badge>} />
        <Stat label="Reference" value={txt(e.reference)} />
        <Stat label="Principal" value={amt(e.principal, e.currency_code)} />
        <Stat label="Rate" value={`${formatAmount(e.rate_pct, 4)}% p.a.`} />
        <Stat label="Period" value={`${e.days} days · Act/${e.day_basis}`} />
        <Stat label="From – to" value={`${dmy(e.from_date)} – ${dmy(e.to_date)}`} />
        <Stat label="Worked out" value={amt(e.computed_amount, e.currency_code)} />
        <Stat label="Actual" value={e.actual_amount ? amt(e.actual_amount, e.currency_code) : '—'} />
        <Stat label="Settled on" value={dmy(e.settled_date)} />
        <Stat label={`Counted in ${ccy}`} value={amt(e.value_rpt, ccy)} tone={e.status === 'WAIVED' ? 'text-slate-400' : signTone(e.direction === 'income' ? 1 : -1)} />
      </div>
      {e.note ? <p className="mt-3 rounded border border-slate-100 bg-slate-50 px-3 py-2 text-[12.5px] whitespace-pre-line text-slate-600">{e.note}</p> : null}
    </SidePanel>
  );
}

function SettleForm({ entry: e, onClose, onDone }: { entry: Entry; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(todayIso());
  const [actual, setActual] = useState(e.computed_amount);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api.post(`/directors/interest/${e.id}/settle`, { status: 'SETTLED', date, actualAmount: actual || null });
      toast.success(e.direction === 'income' ? 'Marked as received' : 'Marked as paid');
      onDone();
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel
      title={e.direction === 'income' ? 'Interest received' : 'Interest paid'}
      subtitle={`${interestKind(e.kind)?.label ?? e.kind} · worked out ${amt(e.computed_amount, e.currency_code)}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Back</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>Save</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormRow label={e.direction === 'income' ? 'Received on' : 'Paid on'}>
          <input type="date" className="field-input" value={date} onChange={(ev) => setDate(ev.target.value)} />
        </FormRow>
        <FormRow label={`Actual amount (${e.currency_code})`} help="As per the bank advice">
          <input className="field-input text-right tabular-nums" inputMode="decimal" value={actual} onChange={(ev) => setActual(ev.target.value)} />
        </FormRow>
      </div>
    </SidePanel>
  );
}

// ------------------------------------------------------------------ the concept, in plain words

function InterestExplainer() {
  return (
    <Collapsible id="interest-explainer" title="How export interest works" summary="Which interest you earn, which you pay, and how it is worked out" openLabel="Read">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {INTEREST_KINDS.map((k) => (
          <div key={k.key} className="rounded-lg border border-slate-100 bg-slate-50/60 p-3">
            <div className="mb-1 flex items-center justify-between text-[12.5px] font-semibold text-slate-700">
              <span className="flex items-center gap-1.5"><Lightbulb className="size-4 text-brand-600" />{k.label}</span>
              <Badge tone={k.direction === 'income' ? 'green' : 'amber'}>{k.direction}</Badge>
            </div>
            <p className="text-[12px] leading-relaxed text-slate-600">{k.help}</p>
          </div>
        ))}
        <div className="rounded-lg border border-slate-100 bg-slate-50/60 p-3">
          <div className="mb-1 flex items-center gap-1.5 text-[12.5px] font-semibold text-slate-700"><Percent className="size-4 text-brand-600" />The formula</div>
          <p className="text-[12px] leading-relaxed text-slate-600">
            Interest = principal × rate % × days ÷ day basis. Foreign-currency interest uses Actual/360 (the market convention), rupee interest Actual/365.
            Settle an entry with the actual amount from the bank advice; waive it if the buyer is not charged.
          </p>
        </div>
      </div>
    </Collapsible>
  );
}
