/**
 * Buyer POs — where planning starts. Upload the buyer's PO (PDF); the ERP reads it, you check it once,
 * and it becomes a Buyer PO with its LC, plan, packaging and lots.
 */
import { formatAmount } from '@rmm/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FileUp, Search, Trash2, UploadCloud } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '../../components/Modal';
import { Badge, Card, ErrorBox, PageHeader, Spinner } from '../../components/ui';
import { api, qs } from '../../lib/api';
import { showError } from '../../lib/notify';
import { useSession } from '../../lib/session';
import { useDebounced } from '../MasterListPage';
import { NEXT_STEP, type OrderRow } from '../flow/orderTypes';
import { uploadDocument } from './common';

export function BuyerPoListPage() {
  const { session, can } = useSession();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const debounced = useDebounced(search);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [del, setDel] = useState<OrderRow | null>(null);
  const queryClient = useQueryClient();
  const canDelete = can('sales.proformaInvoices', 'delete');
  const input = useRef<HTMLInputElement>(null);
  const q = useQuery({
    queryKey: ['order-files', 'all', 'po', debounced],
    queryFn: () => api.get<{ rows: OrderRow[]; total: number }>(`/order-files${qs({ state: 'all', source: 'po', search: debounced })}`),
    placeholderData: keepPreviousData,
    enabled: !!session?.activeCompany,
  });
  const canCreate = can('sales.proformaInvoices', 'create') && can('sales.intake', 'edit');

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return showError(new Error('Upload the PO as a PDF file'));
    setBusy(true);
    try {
      const id = await uploadDocument(file);
      navigate(`/buyer-pos/review/${id}`);
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  const rows = q.data?.rows ?? [];
  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
    <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
      <PageHeader title="Buyer POs" subtitle={`${session?.activeCompany?.name ?? ''} · upload the buyer's purchase order and the whole flow starts from it`} />

      {canCreate && (
        <Card className="p-0">
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              void upload(e.dataTransfer.files[0]);
            }}
            className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed px-6 py-8 text-center transition-colors ${
              drag ? 'border-emerald-500 bg-emerald-50' : 'border-slate-300 hover:border-emerald-400 hover:bg-slate-50'
            }`}
          >
            {busy ? <Spinner label="Uploading and reading the PO…" /> : <UploadCloud className="size-8 text-emerald-600" />}
            <span className="text-[15px] font-semibold text-slate-800">{busy ? 'Reading the PO…' : 'Upload a new buyer PO'}</span>
            <span className="text-[13px] text-slate-500">Drop the PO PDF here, or click to choose it. The ERP reads it, then you check the details once.</span>
            <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} />
          </label>
        </Card>
      )}

      <div className="flex items-center gap-2">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute top-2.5 left-2.5 size-4 text-slate-400" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search PO no., buyer, LC…" className="w-full rounded-md border border-slate-300 py-2 pr-3 pl-8 text-sm" />
        </div>
        <span className="text-[13px] text-slate-500">{q.data ? `${q.data.total} PO${q.data.total === 1 ? '' : 's'}` : ''}</span>
      </div>

      {q.error ? <ErrorBox error={q.error} /> : null}
      {q.isLoading ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="py-10 text-center text-sm text-slate-500">
          <FileUp className="mx-auto mb-2 size-6 text-slate-400" />
          No buyer POs yet. Upload the first one above.
        </Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-[13px]">
            <thead className="border-b border-slate-200 bg-slate-50 text-left text-[12px] text-slate-500 uppercase">
              <tr>
                <th className="px-3 py-2">PO no.</th>
                <th className="px-3 py-2">Buyer</th>
                <th className="px-3 py-2">PO date</th>
                <th className="px-3 py-2 text-right">Quantity</th>
                <th className="px-3 py-2 text-right">Value</th>
                <th className="px-3 py-2">LC</th>
                <th className="px-3 py-2">Next step</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const next = NEXT_STEP[r.progress.next];
                return (
                  <tr key={r.id} onClick={() => navigate(`/buyer-pos/${r.id}`)} className="cursor-pointer border-b border-slate-100 hover:bg-emerald-50/50">
                    <td className="px-3 py-2.5 font-semibold text-slate-900">{r.buyerPoRef || r.number}</td>
                    <td className="px-3 py-2.5">{r.buyer ?? '—'}</td>
                    <td className="px-3 py-2.5 whitespace-nowrap">{r.date}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatAmount(r.totalMt, 3)} MT</td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap tabular-nums">
                      {r.currency} {formatAmount(r.amount, 2)}
                    </td>
                    <td className="px-3 py-2.5">{r.lcNumber ? <Badge tone="green">{r.lcNumber}</Badge> : <Badge tone="amber">LC awaited</Badge>}</td>
                    <td className="px-3 py-2.5">
                      <Badge tone={next.tone}>{next.label}</Badge>
                    </td>
                    <td className="px-2 whitespace-nowrap text-right">
                      <span className="inline-flex items-center gap-1">
                        {canDelete && (
                          <button
                            type="button"
                            title="Delete this PO"
                            aria-label={`Delete ${r.buyerPoRef || r.number}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setDel(r);
                            }}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          >
                            <Trash2 className="size-4" />
                          </button>
                        )}
                        <ChevronRight className="size-4 text-slate-400" />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      <ConfirmDialog
        open={!!del}
        title={`Delete PO ${del?.buyerPoRef || del?.number || ''}?`}
        message="It moves to the recycle bin and can be restored. The reason is kept in the audit log."
        confirmLabel="Delete"
        danger
        requireReason
        onClose={() => setDel(null)}
        onConfirm={async (reason) => {
          await api.del(`/documents/proformaInvoices/${del!.id}`, { reason });
          toast.success('Moved to the recycle bin');
          await queryClient.invalidateQueries({ queryKey: ['order-files'] });
        }}
      />
    </div>
    </div>
  );
}
