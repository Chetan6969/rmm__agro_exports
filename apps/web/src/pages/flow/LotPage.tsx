/**
 * One lot (Planning → Orders → order → lot): what it ships, its whole checkpoint pipeline, the tracking
 * (booking, vessel, shipping bill, BL), the documents made for it and its freight — and the way to all of
 * its documents (Invoice documents).
 */
import { BL_STATUSES, formatAmount, type PipelineView } from '@rmm/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, FileText, FolderOpen, MailSearch, Pencil, Route, Ship } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { CheckpointList } from '../../components/Checkpoints';
import { enterNavigation } from '../../components/EntityForm';
import { Chip } from '../../components/OrderGroups';
import { Button, Card, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import { useHotkeys } from '../../lib/hotkeys';
import { useSession } from '../../lib/session';
import { Empty, MadeList } from './OrderFilePage';
import type { OrderFile } from './orderTypes';
import { TRACK_FIELDS, type LotDetail } from './TrackerPage';

const day = (s: unknown) => (s ? new Date(`${String(s).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }) : '—');

export function LotPage() {
  const { id = '', lotId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { can } = useSession();
  const ship = useQuery({ queryKey: ['shipment', lotId], queryFn: () => api.get<Record<string, unknown> & { pipeline: PipelineView; chargeTotal: string }>(`/shipments/${lotId}`) });
  const docs = useQuery({ queryKey: ['lot-docs', lotId], queryFn: () => api.get<LotDetail>(`/shipments/${lotId}/documents`) });
  const order = useQuery({ queryKey: ['order-file', id], queryFn: () => api.get<OrderFile>(`/order-files/${id}`) });
  const [f, setF] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const canEdit = can('sales.shipments', 'edit');

  useEffect(() => {
    if (docs.data) setF(Object.fromEntries(TRACK_FIELDS.map((t) => [t.key, docs.data.lot[t.key] == null ? '' : String(docs.data.lot[t.key])])));
  }, [docs.data]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['shipment', lotId] });
    void qc.invalidateQueries({ queryKey: ['lot-docs', lotId] });
    void qc.invalidateQueries({ queryKey: ['order-file', id] });
    void qc.invalidateQueries({ queryKey: ['tracker'] });
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put(`/shipments/${lotId}/tracking`, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v])));
      toast.success('Lot saved');
      refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  useHotkeys({ 'mod+s': () => canEdit && save(), 'alt+d': () => navigate(`/planning/documents/${lotId}`), esc: () => navigate(`/planning/orders/${id}`) }, [f, id, lotId], { inInputs: true });

  if (ship.error || docs.error) return <div className="p-6"><ErrorBox error={ship.error ?? docs.error} /></div>;
  if (!ship.data || !docs.data) return <Spinner />;
  const lot = docs.data.lot;
  const o = order.data?.order;
  const fileLot = order.data?.lots.find((l) => l.id === lotId);
  const freight = (order.data?.freight ?? []).filter((x) => x.shipmentId === lotId);
  const required = docs.data.checklist.filter((c) => c.required);
  const done = required.filter((c) => c.status !== 'PENDING').length;
  const bags = docs.data.lines.reduce((s, l) => s + Number(l.bags ?? 0), 0);
  const invoiceId = ship.data.commercialInvoiceId as string | null;
  const status = String(lot.status ?? 'PLANNED');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            <button type="button" tabIndex={-1} onClick={() => navigate(`/planning/orders/${id}`)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100" aria-label="Back to the order">
              <ArrowLeft className="size-4" />
            </button>
            Lot {String(lot.lotNo)}
            <Chip tone={status === 'SHIPPED' ? 'green' : status === 'CANCELLED' ? 'red' : status === 'IN_PROGRESS' ? 'blue' : 'slate'}>{status.toLowerCase().replace('_', ' ')}</Chip>
            <Chip>{String(lot.market) === 'EU' ? 'EU' : 'Gulf'}</Chip>
          </span>
        }
        subtitle={[o?.number, o?.buyerPoRef && `PO ${o.buyerPoRef}`, o?.buyer, o?.lcNumber && `LC ${o.lcNumber}`].filter(Boolean).join(' · ')}
        actions={
          <>
            <Button icon={<Pencil className="size-3.5" />} onClick={() => navigate(`/buyer-pos/${id}/plan`)}>
              Edit in plan
            </Button>
            {invoiceId ? (
              <Button icon={<FileText className="size-3.5" />} onClick={() => navigate(`/d/commercialInvoices/${invoiceId}`)}>
                Invoice {String(lot.invoiceNumber ?? '')}
              </Button>
            ) : (
              can('sales.commercialInvoices', 'create') && (
                <Button icon={<FileText className="size-3.5" />} onClick={() => navigate(`/d/commercialInvoices/new?shipment=${lotId}`)}>
                  Make the invoice
                </Button>
              )
            )}
            <Button variant="primary" icon={<FolderOpen className="size-3.5" />} onClick={() => navigate(`/planning/documents/${lotId}`)} shortcut="alt+d">
              All documents of this lot
            </Button>
          </>
        }
      />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto bg-slate-50 p-3 sm:p-5">
        {/* the lot at a glance */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
          {[
            ['Quantity', `${formatAmount(String(lot.quantityMt ?? 0), 3)} MT`],
            ['Containers', `${String(lot.containerCount ?? 0)} × 20'`],
            ['Bags', bags.toLocaleString('en-IN')],
            ['Ship by', day(lot.targetShipDate)],
            ['Period', String(lot.period ?? '—')],
            ['Invoice', String(lot.invoiceNumber ?? '—')],
            ['BL', lot.blNumber ? `${String(lot.blNumber)} · ${String(lot.blStatus).toLowerCase()}` : String(lot.blStatus ?? 'pending').toLowerCase()],
            ['Documents', `${done} / ${required.length}`],
          ].map(([k, v]) => (
            <Card key={k} className="px-3 py-2">
              <div className="text-[11.5px] text-slate-500">{k}</div>
              <div className="truncate text-[13.5px] font-semibold text-slate-800 tabular-nums" title={v}>
                {v}
              </div>
            </Card>
          ))}
        </div>

        <div className="grid items-start gap-3 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="space-y-3">
            {/* what it ships */}
            <Card className="overflow-hidden">
              <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
                <Ship className="size-4 text-slate-500" />
                <h2 className="text-[13.5px] font-semibold text-slate-800">What this lot ships</h2>
              </div>
              {docs.data.lines.length ? (
                <table className="w-full text-[13px]">
                  <thead className="bg-slate-50 text-[12px] text-slate-500">
                    <tr>
                      <th className="px-3 py-1.5 text-left">Port</th>
                      <th className="px-3 py-1.5 text-left">Packing</th>
                      <th className="px-3 py-1.5 text-right">MT</th>
                      <th className="px-3 py-1.5 text-right">Bags</th>
                      <th className="px-3 py-1.5 text-right">Containers</th>
                    </tr>
                  </thead>
                  <tbody>
                    {docs.data.lines.map((l) => (
                      <tr key={l.id} className="border-t border-slate-100">
                        <td className="px-3 py-1.5">{l.portName ?? '—'}</td>
                        <td className="px-3 py-1.5">{l.label}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{formatAmount(String(l.quantityMt), 3)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{Number(l.bags).toLocaleString('en-IN')}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{l.containers}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <Empty>No lines on this lot.</Empty>
              )}
              {lot.notes ? <div className="border-t border-slate-100 px-3 py-2 text-[12.5px] text-slate-600">Note: {String(lot.notes)}</div> : null}
            </Card>

            {/* the whole pipeline */}
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
                <Route className="size-4 text-slate-500" />
                <h2 className="text-[13.5px] font-semibold text-slate-800">Pipeline</h2>
              </div>
              <div className="p-3">
                <CheckpointList shipmentId={lotId} p={ship.data.pipeline} readOnly={!canEdit} onChanged={refresh} />
              </div>
            </Card>
          </div>

          <div className="space-y-3">
            {/* tracking */}
            <Card className="overflow-hidden">
              <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
                <h2 className="text-[13.5px] font-semibold text-slate-800">Booking, vessel, shipping bill and BL</h2>
                {canEdit && (
                  <span className="ml-auto">
                    <Button variant="primary" loading={busy} onClick={save} shortcut="mod+s">
                      Save
                    </Button>
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 p-3" onKeyDown={enterNavigation}>
                {TRACK_FIELDS.map((t) => (
                  <label key={t.key} className="grid gap-1 text-[12px] font-medium text-slate-600">
                    {t.label}
                    {t.type === 'select' ? (
                      <select data-nav="1" disabled={!canEdit} className="field-input" value={f[t.key] ?? 'PENDING'} onChange={(e) => setF((x) => ({ ...x, [t.key]: e.target.value }))}>
                        {BL_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {s.toLowerCase()}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input data-nav="1" disabled={!canEdit} className="field-input" type={t.type === 'date' ? 'date' : 'text'} value={f[t.key] ?? ''} onChange={(e) => setF((x) => ({ ...x, [t.key]: e.target.value }))} />
                    )}
                  </label>
                ))}
              </div>
              {error ? (
                <div className="px-3 pb-3">
                  <ErrorBox error={error} />
                </div>
              ) : null}
            </Card>

            {/* documents */}
            <Card className="overflow-hidden">
              <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
                <FolderOpen className="size-4 text-amber-500" />
                <h2 className="text-[13.5px] font-semibold text-slate-800">Documents</h2>
                <Chip tone={done === required.length ? 'green' : 'amber'}>
                  {done}/{required.length} received
                </Chip>
                <span className="ml-auto">
                  <Button onClick={() => navigate(`/planning/documents/${lotId}`)}>Open all documents</Button>
                </span>
              </div>
              {fileLot?.documents.length ? <MadeList docs={fileLot.documents} /> : <Empty>No document made for this lot yet (invoice, BL, certificates).</Empty>}
              <div className="flex flex-wrap gap-1.5 border-t border-slate-100 px-3 py-2">
                {docs.data.checklist.map((c) => (
                  <Chip key={c.kind} tone={c.status === 'RECEIVED' ? 'green' : c.status === 'NOT_NEEDED' ? 'slate' : 'amber'}>
                    {c.status === 'RECEIVED' ? '✓ ' : ''}
                    {c.label}
                  </Chip>
                ))}
              </div>
            </Card>

            {/* freight */}
            <Card className="overflow-hidden">
              <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
                <MailSearch className="size-4 text-slate-500" />
                <h2 className="text-[13.5px] font-semibold text-slate-800">Freight</h2>
                {Number(ship.data.chargeTotal) > 0 && <Chip>charges ₹{formatAmount(ship.data.chargeTotal, 2)}</Chip>}
                {can('freight.quotations', 'create') && (
                  <span className="ml-auto">
                    <Link to={`/freight/new?shipment=${lotId}`} className="text-[12.5px] font-medium text-brand-700 hover:underline">
                      Get freight quotes
                    </Link>
                  </span>
                )}
              </div>
              {freight.length ? (
                <ul className="divide-y divide-slate-100">
                  {freight.map((x) => (
                    <li key={x.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[13px]">
                      <Link to={`/freight/${x.id}`} className="font-mono font-medium text-brand-700 hover:underline">
                        {x.number}
                      </Link>
                      <span className="text-slate-600">
                        {x.portOfLoading} → {x.portOfDischarge} · {x.containerCount} ct
                      </span>
                      <span className="ml-auto">
                        <Chip tone={x.status === 'AWARDED' ? 'green' : 'slate'}>{x.awardedTo ? `booked ${x.awardedTo}` : x.status.toLowerCase()}</Chip>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty>No freight enquiry for this lot.</Empty>
              )}
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
