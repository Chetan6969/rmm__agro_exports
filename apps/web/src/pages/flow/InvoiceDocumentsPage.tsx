/**
 * Planning → Invoice documents: the documents of every invoice (one folder per lot, named by its invoice),
 * and "To sort" — the inbox: documents the ERP could not file by itself and everything still to check.
 * Uploading here reads each document and files it into its order and lot automatically.
 */
import { BL_STATUSES, formatAmount } from '@rmm/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FileText, FileUp, FolderOpen, Search, Ship } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Chip } from '../../components/OrderGroups';
import { Button, Card, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api, qs } from '../../lib/api';
import { useHotkeys } from '../../lib/hotkeys';
import { showError } from '../../lib/notify';
import { useSession } from '../../lib/session';
import { useDebounced } from '../MasterListPage';
import { InboxPage, uploadToInbox } from './InboxPage';
import { Empty, FileList, MadeList } from './OrderFilePage';
import type { CheckItem, OrderFile } from './orderTypes';
import type { LotDetail } from './TrackerPage';

interface LotRow {
  id: string;
  lotNo: number;
  market: string;
  status: string;
  quantityMt: string;
  containerCount: number;
  targetShipDate: string | null;
  invoiceNumber: string | null;
  blNumber: string | null;
  blStatus: string;
  commercialInvoiceId: string | null;
  orderId: string;
  orderNumber: string;
  buyerPoRef: string | null;
  buyer: string | null;
  docsDone: number;
  docsNeeded: number;
  payment: string;
}

const ACCEPT = '.pdf,.jpg,.jpeg,.png,.tif,.tiff,.webp,.xlsx,.xls,.docx,.doc,.txt';

export function InvoiceDocumentsPage() {
  const { session, can } = useSession();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'sort' ? 'sort' : 'invoices';
  const order = params.get('order') ?? '';
  const [search, setSearch] = useState(params.get('search') ?? '');
  const [missing, setMissing] = useState(false);
  const debounced = useDebounced(search);
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const q = useQuery({
    queryKey: ['tracker', 'docs', debounced],
    queryFn: () => api.get<LotRow[]>(`/tracker${qs({ status: 'all', search: debounced })}`),
    placeholderData: keepPreviousData,
    enabled: !!session?.activeCompany && tab === 'invoices',
  });
  const setTab = (t: string) => {
    const n = new URLSearchParams();
    if (t === 'sort') n.set('tab', 'sort');
    else if (order) n.set('order', order);
    setParams(n, { replace: true });
  };
  useEffect(() => {
    if (tab !== 'invoices') return;
    const n = new URLSearchParams(params);
    if (debounced) n.set('search', debounced);
    else n.delete('search');
    setParams(n, { replace: true });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const upload = async (list: FileList) => {
    setUploading(true);
    try {
      await uploadToInbox(list);
      void qc.invalidateQueries({ queryKey: ['inbox'] });
      void qc.invalidateQueries({ queryKey: ['tracker'] });
    } catch (e) {
      showError(e);
    } finally {
      setUploading(false);
    }
  };
  useHotkeys({ '/': () => tab === 'invoices' && searchRef.current?.focus(), 'alt+1': () => setTab('invoices'), 'alt+2': () => setTab('sort'), ...(tab === 'invoices' ? { 'alt+u': () => can('sales.intake', 'create') && fileRef.current?.click() } : {}) }, [tab, order]);

  const rows = (q.data ?? []).filter((r) => (!order || r.orderId === order) && (!missing || r.docsDone < r.docsNeeded));
  // one block per order, lots in order
  const groups = [...new Set(rows.map((r) => r.orderId))].map((oid) => ({ oid, lots: rows.filter((r) => r.orderId === oid).sort((a, b) => a.lotNo - b.lotNo) }));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Invoice documents"
        subtitle="The documents of every invoice, one folder per lot. Upload any document — it is read and filed into its order and lot; what cannot be filed goes to To sort."
        actions={
          tab === 'invoices' &&
          can('sales.intake', 'create') && (
            <Button variant="primary" icon={<FileUp className="size-3.5" />} loading={uploading} onClick={() => fileRef.current?.click()} shortcut="alt+u">
              Upload documents
            </Button>
          )
        }
      />
      <input ref={fileRef} type="file" multiple hidden accept={ACCEPT} onChange={(e) => e.target.files && upload(e.target.files).finally(() => (e.target.value = ''))} />
      <div className="flex gap-1 border-b border-slate-200 bg-white px-3 sm:px-5" role="tablist">
        {[
          { key: 'invoices', label: 'By invoice' },
          { key: 'sort', label: 'To sort' },
        ].map((t, i) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} title={`Alt+${i + 1}`} onClick={() => setTab(t.key)} className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${tab === t.key ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'sort' ? (
        <InboxPage embedded />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2.5 sm:px-5">
            <div className="relative w-full max-w-xs">
              <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-slate-400" />
              <input ref={searchRef} className="field-input pl-7" placeholder="Invoice, PO, buyer, BL no.…  ( / )" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search invoices" />
            </div>
            <label className="flex items-center gap-1.5 text-[12.5px] text-slate-600">
              <input type="checkbox" className="size-4 accent-emerald-600" checked={missing} onChange={(e) => setMissing(e.target.checked)} /> Documents missing only
            </label>
            {order && (
              <Chip tone="blue">
                One order ·{' '}
                <button type="button" className="font-medium underline" onClick={() => setParams({}, { replace: true })}>
                  show all
                </button>
              </Chip>
            )}
          </div>
          <div className="min-h-0 flex-1 space-y-3 overflow-auto bg-slate-50 p-3 sm:p-5">
            {q.isLoading ? (
              <Spinner />
            ) : q.error ? (
              <ErrorBox error={q.error} />
            ) : !groups.length ? (
              <Card className="p-8 text-center text-[13px] text-slate-500">{debounced || missing || order ? 'Nothing matches.' : 'No lots yet. Plan a buyer PO first; each lot gets its folder here.'}</Card>
            ) : (
              groups.map((g) => {
                const h = g.lots[0];
                return (
                  <Card key={g.oid} className="overflow-hidden">
                    <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 text-[13px]">
                      <Link to={`/planning/orders/${g.oid}`} className="font-mono font-semibold text-brand-700 hover:underline">
                        {h.orderNumber}
                      </Link>
                      {h.buyerPoRef && <span className="text-slate-600">PO {h.buyerPoRef}</span>}
                      {h.buyer && <span className="text-slate-500">· {h.buyer}</span>}
                      <Chip>{g.lots.length} lot(s)</Chip>
                    </div>
                    <table className="w-full text-[13px]">
                      <tbody>
                        {g.lots.map((r) => (
                          <tr key={r.id} onClick={() => navigate(`/planning/documents/${r.id}`)} className="cursor-pointer border-t border-slate-100 first:border-t-0 hover:bg-brand-50">
                            <td className="w-56 px-3 py-2">
                              <span className="flex items-center gap-2">
                                <FolderOpen className="size-4 shrink-0 text-amber-500" />
                                {r.invoiceNumber ? <span className="font-mono font-medium text-slate-800">{r.invoiceNumber}</span> : <span className="text-slate-400">No invoice yet</span>}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-medium">Lot {r.lotNo}</td>
                            <td className="px-3 py-2 tabular-nums text-slate-600">
                              {formatAmount(r.quantityMt, 3)} MT · {r.containerCount} ct
                            </td>
                            <td className="px-3 py-2 text-slate-600">{r.blNumber ? `BL ${r.blNumber}` : `BL ${r.blStatus.toLowerCase()}`}</td>
                            <td className="px-3 py-2 text-right">
                              <Chip tone={r.docsDone >= r.docsNeeded ? 'green' : r.docsDone ? 'amber' : 'slate'}>
                                {r.docsDone}/{r.docsNeeded} documents
                              </Chip>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Card>
                );
              })
            )}
            <div className="text-[12px] text-slate-400 max-md:hidden">/ search · Alt+U upload · Alt+1 by invoice · Alt+2 to sort</div>
          </div>
        </>
      )}
    </div>
  );
}

/** One lot's documents: made in the ERP, the checklist for its market, and the uploaded files. */
export function LotDocumentsPage() {
  const { lotId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can } = useSession();
  const fileRef = useRef<HTMLInputElement>(null);
  const docs = useQuery({ queryKey: ['lot-docs', lotId], queryFn: () => api.get<LotDetail>(`/shipments/${lotId}/documents`) });
  const orderId = docs.data ? String(docs.data.lot.proformaInvoiceId) : '';
  const order = useQuery({
    queryKey: ['order-file', orderId],
    queryFn: () => api.get<OrderFile>(`/order-files/${orderId}`),
    enabled: !!orderId,
    // keep refreshing while a just-uploaded document is still being read
    refetchInterval: (query) => (query.state.data?.lots.find((l) => l.id === lotId)?.files.some((f) => f.status === 'QUEUED' || f.status === 'READING') ? 2500 : false),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['lot-docs', lotId] });
    void qc.invalidateQueries({ queryKey: ['order-file', orderId] });
    void qc.invalidateQueries({ queryKey: ['tracker'] });
  };
  const upload = async (list: FileList) => {
    try {
      await uploadToInbox(list, { shipmentId: lotId });
      refresh();
    } catch (e) {
      showError(e);
    }
  };
  const mark = async (c: CheckItem, patch: Partial<CheckItem>) => {
    try {
      const next = { ...c, ...patch };
      await api.put(`/shipments/${lotId}/documents/${c.kind}`, { status: next.status, fileId: next.fileId, refNo: next.refNo || null, docDate: next.docDate || null });
      refresh();
    } catch (e) {
      showError(e);
    }
  };
  useHotkeys({ 'alt+u': () => can('sales.intake', 'create') && fileRef.current?.click(), esc: () => navigate('/planning/documents') }, []);

  if (docs.error) return <div className="p-6"><ErrorBox error={docs.error} /></div>;
  if (!docs.data) return <Spinner />;
  const lot = docs.data.lot;
  const o = order.data?.order;
  const fileLot = order.data?.lots.find((l) => l.id === lotId);
  const required = docs.data.checklist.filter((c) => c.required);
  const done = required.filter((c) => c.status !== 'PENDING').length;
  const canEdit = can('sales.shipments', 'edit');
  // files ticked on the checklist by hand, besides what came through the inbox
  const inboxFiles = new Set((fileLot?.files ?? []).map((f) => f.fileId));
  const attached = docs.data.checklist.filter((c) => c.fileId && !inboxFiles.has(c.fileId));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <button type="button" tabIndex={-1} onClick={() => navigate('/planning/documents')} className="rounded p-0.5 text-slate-400 hover:bg-slate-100" aria-label="All invoice documents">
              <ArrowLeft className="size-4" />
            </button>
            {lot.invoiceNumber ? <span className="font-mono">{String(lot.invoiceNumber)}</span> : 'No invoice yet'}
            <Chip>Lot {String(lot.lotNo)}</Chip>
            <Chip tone={done >= required.length ? 'green' : 'amber'}>
              {done}/{required.length} documents
            </Chip>
          </span>
        }
        subtitle={[o?.number, o?.buyerPoRef && `PO ${o.buyerPoRef}`, o?.buyer, `${formatAmount(String(lot.quantityMt ?? 0), 3)} MT · ${String(lot.containerCount ?? 0)} containers`].filter(Boolean).join(' · ')}
        actions={
          <>
            <Button icon={<Ship className="size-3.5" />} onClick={() => navigate(`/planning/orders/${orderId}/lots/${lotId}`)}>
              Open the lot
            </Button>
            {can('sales.intake', 'create') && (
              <Button variant="primary" icon={<FileUp className="size-3.5" />} onClick={() => fileRef.current?.click()} shortcut="alt+u">
                Upload to this lot
              </Button>
            )}
          </>
        }
      />
      <input ref={fileRef} type="file" multiple hidden accept={ACCEPT} onChange={(e) => e.target.files && upload(e.target.files).finally(() => (e.target.value = ''))} />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto bg-slate-50 p-3 sm:p-5">
        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <FileText className="size-4 text-emerald-600" />
            <h2 className="text-[13.5px] font-semibold text-slate-800">Made in the ERP</h2>
            {!lot.commercialInvoiceId && can('sales.commercialInvoices', 'create') && (
              <span className="ml-auto">
                <Button onClick={() => navigate(`/d/commercialInvoices/new?shipment=${lotId}`)}>Make the invoice</Button>
              </span>
            )}
          </div>
          {fileLot?.documents.length ? <MadeList docs={fileLot.documents} /> : <Empty>No invoice, BL or certificate made for this lot yet.</Empty>}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <FolderOpen className="size-4 text-amber-500" />
            <h2 className="text-[13.5px] font-semibold text-slate-800">Checklist — {String(lot.market) === 'EU' ? 'EU' : 'Gulf'} shipment</h2>
            <span className="ml-auto text-[12px] text-slate-500">Confirming an uploaded document ticks it here, with the file attached.</span>
          </div>
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50 text-[12px] text-slate-500">
              <tr>
                <th className="px-3 py-1.5 text-left">Document</th>
                <th className="px-3 py-1.5 text-left">Status</th>
                <th className="px-3 py-1.5 text-left">Ref no.</th>
                <th className="px-3 py-1.5 text-left">Date</th>
                <th className="px-3 py-1.5 text-left">File</th>
              </tr>
            </thead>
            <tbody>
              {docs.data.checklist.map((c) => (
                <tr key={c.kind} className="border-t border-slate-100">
                  <td className="px-3 py-1.5">
                    <span className="flex items-center gap-2">
                      <span className={`size-2 rounded-full ${c.status === 'RECEIVED' ? 'bg-emerald-500' : c.status === 'NOT_NEEDED' ? 'bg-slate-300' : 'bg-amber-400'}`} />
                      <span className="font-medium">{c.label}</span>
                      {!c.required && <span className="text-[11px] text-slate-400">extra</span>}
                    </span>
                  </td>
                  <td className="px-3 py-1">
                    <select disabled={!canEdit} className="field-input w-auto py-0.5 text-[12.5px]" value={c.status} onChange={(e) => void mark(c, { status: e.target.value as CheckItem['status'] })} aria-label={`${c.label} status`}>
                      <option value="PENDING">Pending</option>
                      <option value="RECEIVED">Received</option>
                      <option value="NOT_NEEDED">Not needed</option>
                    </select>
                  </td>
                  <td className="px-3 py-1">
                    <input disabled={!canEdit} className="field-input w-40 py-0.5 text-[12.5px]" defaultValue={c.refNo ?? ''} onBlur={(e) => e.target.value !== (c.refNo ?? '') && void mark(c, { refNo: e.target.value })} aria-label={`${c.label} reference`} />
                  </td>
                  <td className="px-3 py-1">
                    <input type="date" disabled={!canEdit} className="field-input w-36 py-0.5 text-[12.5px]" defaultValue={c.docDate ?? ''} onBlur={(e) => e.target.value !== (c.docDate ?? '') && void mark(c, { docDate: e.target.value })} aria-label={`${c.label} date`} />
                  </td>
                  <td className="px-3 py-1.5">
                    {c.fileId ? (
                      <a href={`/api/files/${c.fileId}`} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
                        Open
                      </a>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card className="overflow-hidden">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <FileUp className="size-4 text-slate-500" />
            <h2 className="text-[13.5px] font-semibold text-slate-800">Uploaded documents</h2>
            <Chip>{(fileLot?.files.length ?? 0) + attached.length}</Chip>
          </div>
          {fileLot?.files.length ? <FileList files={fileLot.files} /> : null}
          {attached.length > 0 && (
            <ul className="divide-y divide-slate-100 border-t border-slate-100">
              {attached.map((c) => (
                <li key={c.kind} className="flex items-center gap-3 px-3 py-1.5 text-[13px]">
                  <FileText className="size-4 text-slate-400" />
                  <a className="text-brand-700 hover:underline" href={`/api/files/${c.fileId}`} target="_blank" rel="noreferrer">
                    {c.label}
                  </a>
                </li>
              ))}
            </ul>
          )}
          {!fileLot?.files.length && !attached.length && <Empty>Nothing uploaded to this lot yet. Press Upload to this lot (Alt+U); each document is read and ticked on the checklist when you confirm it.</Empty>}
        </Card>
        <p className="text-[12px] text-slate-400">BL statuses: {BL_STATUSES.map((s) => s.toLowerCase()).join(' → ')} · Esc back to all invoices</p>
      </div>
    </div>
  );
}
