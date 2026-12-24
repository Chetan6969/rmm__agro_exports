/**
 * Certificate sets: all the certificates of one commercial invoice, printed as ONE PDF.
 * 12 sections; each shows only what the invoice cannot give (to fill), the invoice's values (can be changed)
 * and its wording. A value typed once is shared: every other certificate that prints it gets it too.
 */
import { CERT_COMPOSITES, CERT_FIELD_MAP, CERT_SECTIONS, certExtraDefaults, certSectionFields, fillCert, type CertField, type CertSectionState } from '@rmm/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Download, Eye, FileText, Pencil, RotateCcw, Save, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { Badge, Button, Card, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api, qs } from '../../lib/api';
import { useHotkeys } from '../../lib/hotkeys';
import { showError } from '../../lib/notify';
import { useSession } from '../../lib/session';
import { useDebounced } from '../MasterListPage';

interface SetRow {
  id: string;
  setDate: string;
  updatedAt: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceDate: string;
  buyer: string | null;
  lcNumber: string | null;
  blNumber: string | null;
  printed: number;
}
interface SetData {
  set: { id: string; commercialInvoiceId: string; setDate: string; fields: Record<string, string>; sections: Record<string, CertSectionState>; version: number };
  invoice: { id: string; number: string; date: string; buyer: string | null };
  derived: Record<string, string>;
}

const dmy = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? `${s.slice(8, 10)}-${s.slice(5, 7)}-${s.slice(0, 4)}` : (s ?? ''));
const box = 'w-full rounded-md border border-slate-300 px-2 py-1.5 text-[13px] focus:border-emerald-500 focus:outline-none';

/** The list of sets, and opening a set for an invoice. */
export function CertificateSetListPage() {
  const navigate = useNavigate();
  const { session, can } = useSession();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [find, setFind] = useState('');
  const findQ = useDebounced(find);
  const q = useQuery({ queryKey: ['certificate-sets', debounced], queryFn: () => api.get<SetRow[]>(`/certificate-sets${qs({ search: debounced })}`), placeholderData: keepPreviousData, enabled: !!session?.activeCompany });
  const invoices = useQuery({
    queryKey: ['ci-pick', findQ],
    queryFn: () => api.get<{ rows: { id: string; documentNumber: string; documentDate: string; buyerIdLabel?: string; buyerIdText?: string }[] }>(`/documents/commercialInvoices${qs({ search: findQ, pageSize: 8 })}`),
    enabled: findQ.trim().length >= 2,
  });
  const open = async (invoiceId: string) => {
    try {
      const r = await api.post<{ id: string }>('/certificate-sets', { commercialInvoiceId: invoiceId });
      navigate(`/certificate-sets/${r.id}`);
    } catch (e) {
      showError(e);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Certificate sets" subtitle="All the certificates of a commercial invoice in one PDF — filled from the invoice; what it cannot give is typed once and shared by every certificate." />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto bg-slate-50 p-3 sm:p-5">
        {can('sales.certificates', 'create') && (
          <Card className="space-y-2 p-3">
            <div className="text-[13px] font-semibold text-slate-800">Open the certificates of an invoice</div>
            <div className="relative max-w-md">
              <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-slate-400" />
              <input className="field-input pl-7" placeholder="Type the invoice no. or buyer…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find an invoice" />
            </div>
            {findQ.trim().length >= 2 && (
              <ul className="max-w-2xl divide-y divide-slate-100 rounded border border-slate-200 bg-white text-[13px]">
                {invoices.isLoading && <li className="px-3 py-2 text-slate-500">Searching…</li>}
                {invoices.data?.rows.length === 0 && <li className="px-3 py-2 text-slate-500">No invoice matches.</li>}
                {invoices.data?.rows.map((r) => (
                  <li key={r.id}>
                    <button type="button" onClick={() => void open(r.id)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-emerald-50">
                      <span className="font-mono font-medium text-emerald-800">{r.documentNumber}</span>
                      <span className="text-slate-500">{dmy(r.documentDate)}</span>
                      <span className="truncate text-slate-700">{r.buyerIdLabel ?? r.buyerIdText ?? ''}</span>
                      <span className="ml-auto text-[12px] font-medium text-emerald-700">Open certificates →</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        <Card className="overflow-hidden p-0">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <div className="relative w-full max-w-xs">
              <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-slate-400" />
              <input className="field-input pl-7" placeholder="Search sets: invoice, buyer, LC, BL…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search certificate sets" />
            </div>
          </div>
          {q.isLoading ? (
            <Spinner />
          ) : q.error ? (
            <div className="p-3"><ErrorBox error={q.error} /></div>
          ) : !q.data?.length ? (
            <div className="p-8 text-center text-[13px] text-slate-500">No certificate set yet. Open one above, or press “Certificates (12)” on a commercial invoice.</div>
          ) : (
            <table className="w-full text-[13px]">
              <thead className="bg-slate-50 text-left text-[12px] text-slate-500">
                <tr>
                  <th className="px-3 py-2">Invoice</th>
                  <th className="px-3 py-2">Buyer</th>
                  <th className="px-3 py-2">LC / BL</th>
                  <th className="px-3 py-2">Dated</th>
                  <th className="px-3 py-2">Printed</th>
                </tr>
              </thead>
              <tbody>
                {q.data.map((r) => (
                  <tr key={r.id} onClick={() => navigate(`/certificate-sets/${r.id}`)} className="cursor-pointer border-t border-slate-100 hover:bg-emerald-50">
                    <td className="px-3 py-2 font-mono font-medium text-emerald-800">{r.invoiceNumber}</td>
                    <td className="px-3 py-2">{r.buyer ?? '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{[r.lcNumber, r.blNumber].filter(Boolean).join(' · ') || '—'}</td>
                    <td className="px-3 py-2 text-slate-600">{dmy(r.setDate)}</td>
                    <td className="px-3 py-2">
                      <Badge tone="green">{r.printed} / {CERT_SECTIONS.filter((s) => s.output === 'pdf').length}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>
    </div>
  );
}

/** One field: a box of the right kind. */
function FieldInput({ field, value, onChange, placeholder }: { field: CertField; value: string; onChange: (v: string) => void; placeholder?: string }) {
  if (field.type === 'select')
    return (
      <select className={box} value={value} onChange={(e) => onChange(e.target.value)} aria-label={field.label}>
        {(field.options ?? []).map((o) => (
          <option key={o} value={o}>
            {o || '— not ticked —'}
          </option>
        ))}
      </select>
    );
  if (field.type === 'date') return <input type="date" className={box} value={value} onChange={(e) => onChange(e.target.value)} aria-label={field.label} />;
  if (field.type === 'textarea') return <textarea className={box} rows={Math.min(8, Math.max(2, value.split('\n').length + 1))} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={field.label} />;
  return <input className={box} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} aria-label={field.label} />;
}

export function CertificateSetPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can } = useSession();
  const q = useQuery({ queryKey: ['certificate-set', id], queryFn: () => api.get<SetData>(`/certificate-sets/${id}`) });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [sections, setSections] = useState<Record<string, CertSectionState>>({});
  const [setDate, setSetDate] = useState('');
  const [current, setCurrent] = useState(CERT_SECTIONS[0].key);
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const loaded = useRef<string | null>(null);
  const canEdit = can('sales.certificates', 'edit');

  useEffect(() => {
    if (!q.data || loaded.current === `${q.data.set.id}:${q.data.set.version}`) return;
    loaded.current = `${q.data.set.id}:${q.data.set.version}`;
    setFields(q.data.set.fields ?? {});
    setSections(q.data.set.sections ?? {});
    setSetDate(q.data.set.setDate);
    setDirty(false);
  }, [q.data]);

  const defaults = useMemo(() => certExtraDefaults(), []);
  const derived = q.data?.derived ?? {};
  /** What a field prints: typed on the set, else what the invoice gives, else the field's default. */
  const valueOf = (k: string) => {
    const typed = fields[k];
    if (typed !== undefined && typed.trim() !== '') return typed;
    if (k === 'boe_date' || k === 'ann_date') return setDate;
    return derived[k] ?? defaults[k] ?? '';
  };
  const printValues = useMemo(() => {
    const out: Record<string, string> = {};
    for (const k of Object.keys(CERT_FIELD_MAP)) {
      const v = valueOf(k);
      out[k] = CERT_FIELD_MAP[k].type === 'date' ? dmy(v) : v;
    }
    // combined lines from their parts, as the PDF prints them
    for (const [k, c] of Object.entries(CERT_COMPOSITES)) out[k] = c.make(out[c.parts[0]] ?? '', out[c.parts[1]] ?? '');
    return out;
  }, [fields, derived, setDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const state = (key: string): CertSectionState => ({ ...sections[key], included: sections[key]?.included ?? true });
  const setState = (key: string, patch: Partial<CertSectionState>) => {
    setSections((s) => ({ ...s, [key]: { ...state(key), ...patch } }));
    setDirty(true);
  };
  const setField = (k: string, v: string) => {
    setFields((f) => ({ ...f, [k]: v }));
    setDirty(true);
  };
  /** One date for the whole set: set the shared date AND drop any per-page overrides, so the date
   *  typed on any certificate shows on every certificate. */
  const setDate_allPages = (v: string) => {
    setSetDate(v);
    setSections((s) => {
      const n: Record<string, CertSectionState> = {};
      for (const [k, val] of Object.entries(s)) n[k] = val?.date ? { ...val, date: null } : val;
      return n;
    });
    setDirty(true);
  };
  const resetField = (k: string) => {
    setFields((f) => {
      const n = { ...f };
      delete n[k];
      return n;
    });
    setEditing((e) => {
      const n = new Set(e);
      n.delete(k);
      return n;
    });
    setDirty(true);
  };
  /** Sections that print a field — shown next to it, so a value typed here is seen to fill the others. */
  const usedIn = (k: string) => CERT_SECTIONS.filter((s) => certSectionFields(s, state(s.key).body).includes(k));
  /** Fields of a section still empty. */
  const missing = (key: string) => {
    const s = CERT_SECTIONS.find((x) => x.key === key)!;
    return certSectionFields(s, state(key).body).filter((k) => !valueOf(k).trim() && !k.startsWith('ann_') && k !== 'lei_code');
  };

  const save = async (quiet = false) => {
    if (!q.data) return false;
    setSaving(true);
    try {
      await api.put(`/certificate-sets/${id}`, { version: q.data.set.version, setDate, fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim() !== '')), sections });
      if (!quiet) toast.success('Certificates saved');
      setDirty(false);
      await qc.invalidateQueries({ queryKey: ['certificate-set', id] });
      return true;
    } catch (e) {
      showError(e);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const openPdf = async (only?: string) => {
    if (dirty && canEdit && !(await save(true))) return;
    window.open(`/api/certificate-sets/${id}/pdf${only ? `?only=${only}` : ''}`, '_blank');
  };
  const downloadWord = async (kind: 'annexure' | 'bill-of-exchange') => {
    if (dirty && canEdit && !(await save(true))) return;
    window.open(`/api/certificate-sets/${id}/${kind}.docx`, '_blank');
  };
  const wordKind = (key: string): 'annexure' | 'bill-of-exchange' => (key === 'annexure_1' ? 'annexure' : 'bill-of-exchange');
  useHotkeys({ 'mod+s': () => canEdit && void save(), 'mod+p': () => void openPdf(), esc: () => navigate('/certificate-sets') }, [fields, sections, setDate, dirty, q.data], { inInputs: true });

  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <Spinner />;
  const sec = CERT_SECTIONS.find((s) => s.key === current)!;
  const st = state(sec.key);
  const keys = certSectionFields(sec, st.body);
  // to fill: typed (extra) fields and invoice fields the invoice leaves empty; the rest come from the invoice
  const toFill = keys.filter((k) => CERT_FIELD_MAP[k].source === 'extra' || !(derived[k] ?? '').trim() || editing.has(k));
  const fromInvoice = keys.filter((k) => !toFill.includes(k));
  const pdfSections = CERT_SECTIONS.filter((s) => s.output === 'pdf');
  const printed = pdfSections.filter((s) => state(s.key).included).length;
  const wording = st.body?.trim() ? st.body : sec.body;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <button type="button" tabIndex={-1} onClick={() => navigate('/certificate-sets')} className="rounded p-0.5 text-slate-400 hover:bg-slate-100" aria-label="All certificate sets">
              <ArrowLeft className="size-4" />
            </button>
            Certificates
            <Link to={`/d/commercialInvoices/${q.data.invoice.id}`} className="font-mono text-emerald-800 hover:underline">
              {q.data.invoice.number}
            </Link>
            {dirty && <Badge tone="amber">not saved</Badge>}
          </span>
        }
        subtitle={[q.data.invoice.buyer, `${printed} of ${pdfSections.length} certificates in the PDF · Annexure & Bill of exchange as Word`].filter(Boolean).join(' · ')}
        actions={
          <>
            <label className="flex items-center gap-1.5 text-[12.5px] text-slate-600">
              Dated
              <input type="date" disabled={!canEdit} className="field-input w-40" value={setDate} onChange={(e) => setDate_allPages(e.target.value)} title="One date for every certificate in this set" />
            </label>
            {canEdit && (
              <Button icon={<Save className="size-3.5" />} loading={saving} onClick={() => void save()} shortcut="mod+s">
                Save
              </Button>
            )}
            <Button variant="primary" icon={<Download className="size-3.5" />} onClick={() => void openPdf()} shortcut="mod+p">
              All certificates (one PDF)
            </Button>
            <Button icon={<FileText className="size-3.5" />} onClick={() => void downloadWord('annexure')}>
              Annexure 1 (Word)
            </Button>
            <Button icon={<FileText className="size-3.5" />} onClick={() => void downloadWord('bill-of-exchange')}>
              Bill of exchange (Word)
            </Button>
          </>
        }
      />
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[300px_minmax(0,1fr)]">
        {/* the 12 sections */}
        <nav className="min-h-0 overflow-auto border-r border-slate-200 bg-white p-2">
          {CERT_SECTIONS.map((s, i) => {
            const m = missing(s.key).length;
            const isWord = s.output === 'word';
            const on = isWord || state(s.key).included;
            return (
              <div key={s.key} className={`mb-1 flex items-center gap-2 rounded-md px-2 py-1.5 ${current === s.key ? 'bg-emerald-50 ring-1 ring-emerald-300' : 'hover:bg-slate-50'}`}>
                {isWord ? (
                  <FileText className="size-4 shrink-0 text-sky-600" aria-label="Downloaded as a Word file" />
                ) : (
                  <input type="checkbox" disabled={!canEdit} checked={on} onChange={(e) => setState(s.key, { included: e.target.checked })} className="size-4 accent-emerald-600" title="Print this certificate" aria-label={`Print ${s.name}`} />
                )}
                <button type="button" onClick={() => setCurrent(s.key)} className="min-w-0 flex-1 text-left">
                  <div className={`truncate text-[13px] font-medium ${on ? 'text-slate-800' : 'text-slate-400 line-through'}`}>
                    {i + 1}. {s.name}
                  </div>
                </button>
                {isWord ? <Badge tone="blue">Word</Badge> : m > 0 ? <Badge tone="amber">{m} to fill</Badge> : <CheckCircle2 className="size-4 text-emerald-600" />}
              </div>
            );
          })}
          <p className="px-2 pt-2 text-[11.5px] text-slate-500">Tick = printed in the one PDF. Annexure &amp; Bill of exchange download as editable Word. A value typed once fills every certificate that uses it.</p>
        </nav>

        {/* the chosen section */}
        <div className="min-h-0 space-y-3 overflow-auto bg-slate-50 p-3 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[16px] font-semibold text-slate-900">
              {CERT_SECTIONS.indexOf(sec) + 1}. {sec.name}
            </h2>
            <Badge>{sec.title}</Badge>
            <span className="ml-auto flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-[12.5px] text-slate-600" title="Tick to print the signature (and seal) on this certificate — off by default">
                <input type="checkbox" disabled={!canEdit} checked={st.signature === true} onChange={(e) => setState(sec.key, { signature: e.target.checked })} className="size-4 accent-emerald-600" aria-label="Print the signature on this certificate" />
                Signature
              </label>
              <label className="flex items-center gap-1.5 text-[12.5px] text-slate-600" title="One date for every certificate in this set — change it here and it applies to all">
                Date (all pages)
                <input type="date" disabled={!canEdit} className="field-input w-40" value={setDate} onChange={(e) => setDate_allPages(e.target.value)} />
              </label>
              {sec.output === 'word' ? (
                <Button icon={<FileText className="size-3.5" />} onClick={() => void downloadWord(wordKind(sec.key))}>
                  Download Word
                </Button>
              ) : (
                <Button icon={<Eye className="size-3.5" />} onClick={() => void openPdf(sec.key)}>
                  This page as PDF
                </Button>
              )}
            </span>
          </div>

          <Card className="overflow-hidden p-0">
            <div className="border-b border-slate-200 bg-amber-50/60 px-3 py-2 text-[13px] font-semibold text-slate-800">
              To fill <span className="font-normal text-slate-500">· what the invoice does not give — typed once, used by every certificate that prints it</span>
            </div>
            {toFill.length ? (
              <div className="grid gap-3 p-3 md:grid-cols-2">
                {toFill.map((k) => {
                  const fd = CERT_FIELD_MAP[k];
                  const others = usedIn(k).filter((s) => s.key !== sec.key);
                  const fromInv = fd.source === 'invoice' && (derived[k] ?? '').trim();
                  return (
                    <label key={k} className={`block ${fd.type === 'textarea' ? 'md:col-span-2' : ''}`}>
                      <span className="mb-1 flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-slate-600">
                        {fd.label}
                        {!valueOf(k).trim() && <Badge tone="amber">empty</Badge>}
                        {fromInv && (
                          <button type="button" className="text-[11.5px] font-medium text-emerald-700 hover:underline" onClick={() => resetField(k)}>
                            <RotateCcw className="mr-0.5 inline size-3" /> back to the invoice's value
                          </button>
                        )}
                      </span>
                      <FieldInput field={fd} value={fields[k] ?? (fromInv ? valueOf(k) : fd.type === 'date' ? valueOf(k) : (fields[k] ?? defaults[k] ?? ''))} onChange={(v) => setField(k, v)} placeholder={fd.help} />
                      {(fd.help || others.length > 0) && (
                        <span className="mt-0.5 block text-[11.5px] text-slate-500">
                          {fd.help}
                          {fd.help && others.length > 0 ? ' · ' : ''}
                          {others.length > 0 && `Also fills: ${others.map((s) => CERT_SECTIONS.indexOf(s) + 1).join(', ')}`}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            ) : (
              <div className="px-3 py-3 text-[13px] text-emerald-700">
                <CheckCircle2 className="mr-1 inline size-4" /> Nothing to fill — everything comes from the invoice.
              </div>
            )}
          </Card>

          <Card className="overflow-hidden p-0">
            <div className="border-b border-slate-200 px-3 py-2 text-[13px] font-semibold text-slate-800">
              From the invoice <span className="font-normal text-slate-500">· its OBL, the company and the bank account — press change to use another value on these certificates</span>
            </div>
            <table className="w-full text-[13px]">
              <tbody>
                {fromInvoice.map((k) => (
                  <tr key={k} className="border-t border-slate-100 first:border-t-0">
                    <td className="w-56 px-3 py-1.5 align-top text-slate-500">{CERT_FIELD_MAP[k].label}</td>
                    <td className="px-3 py-1.5 align-top whitespace-pre-line text-slate-800">
                      {valueOf(k)}
                      {fields[k]?.trim() ? <Badge tone="blue">changed</Badge> : null}
                    </td>
                    <td className="w-24 px-3 py-1.5 text-right align-top">
                      {canEdit && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-[12px] font-medium text-slate-600 hover:underline"
                          onClick={() => {
                            setFields((f) => ({ ...f, [k]: f[k] ?? valueOf(k) }));
                            setEditing((e) => new Set(e).add(k));
                          }}
                        >
                          <Pencil className="size-3" /> change
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!fromInvoice.length && (
                  <tr>
                    <td className="px-3 py-2 text-slate-500">—</td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>

          {sec.body && (
            <Card className="space-y-2 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-semibold text-slate-800">Wording</span>
                <span className="text-[12px] text-slate-500">boxes like {'{{po_no}}'} are filled from the values above</span>
                {st.body?.trim() && canEdit && (
                  <button type="button" className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium text-emerald-700 hover:underline" onClick={() => setState(sec.key, { body: null })}>
                    <RotateCcw className="size-3" /> standard wording
                  </button>
                )}
              </div>
              <textarea className={box} rows={Math.max(3, Math.ceil(wording.length / 110))} disabled={!canEdit} value={wording} onChange={(e) => setState(sec.key, { body: e.target.value === sec.body ? null : e.target.value })} aria-label="Wording" />
              <div className="rounded border border-slate-200 bg-white p-2 text-[12.5px] font-semibold whitespace-pre-line text-slate-800">
                <span className="mb-1 block text-[11px] font-normal text-slate-400 uppercase">prints as</span>
                {fillCert(wording, printValues)}
              </div>
            </Card>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {CERT_SECTIONS.indexOf(sec) > 0 && <Button onClick={() => setCurrent(CERT_SECTIONS[CERT_SECTIONS.indexOf(sec) - 1].key)}>← Previous</Button>}
            {CERT_SECTIONS.indexOf(sec) < CERT_SECTIONS.length - 1 && (
              <Button variant="primary" onClick={() => setCurrent(CERT_SECTIONS[CERT_SECTIONS.indexOf(sec) + 1].key)}>
                Next: {CERT_SECTIONS[CERT_SECTIONS.indexOf(sec) + 1].name} →
              </Button>
            )}
            <span className="ml-auto text-[11.5px] text-slate-400">
              <FileText className="mr-1 inline size-3.5" />
              Ctrl+S save · Ctrl+P the one PDF · Esc all sets
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
