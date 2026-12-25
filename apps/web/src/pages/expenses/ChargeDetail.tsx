/** One charge in full: where it sits, amounts, GST rule, vendor / bill, status, bills — with Edit / Delete. */
import { formatAmount, mul } from '@rmm/shared';
import { FileText, Paperclip, Pencil, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { SidePanel, Stat } from '../../components/panel';
import { Button } from '../../components/ui';
import { api } from '../../lib/api';
import { showError } from '../../lib/notify';
import { StatusBadge, fmtMoney } from './CostTreeView';
import type { ChargeView, CostTree } from './types';

const dmy = (v: string | null) => (v ? new Date(`${v}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 border-b border-slate-100 py-1.5 text-[12.5px] last:border-0">
      <span className="w-36 shrink-0 text-slate-500">{label}</span>
      <span className="min-w-0 flex-1 text-slate-800">{children}</span>
    </div>
  );
}

/** "PI-… → Lot 2 → RMM/EX/…" for a charge, from the tree. */
export function whereOf(c: ChargeView, tree: CostTree) {
  const o = tree.orders.find((x) => x.id === c.orderId);
  const lot = o?.lots.find((l) => l.id === c.shipmentId);
  const invNo =
    lot?.invoice?.number ??
    o?.invoices.find((i) => i.id === c.invoiceId)?.number ??
    tree.looseInvoices.find((i) => i.id === c.invoiceId)?.number ??
    tree.orders.flatMap((x) => x.lots).find((l) => l.invoice?.id === c.invoiceId)?.invoice?.number;
  return [o ? `${o.number} · ${o.buyer}` : null, lot ? `Lot ${lot.lotNo}` : null, invNo ?? null].filter(Boolean).join(' → ') || '—';
}

export function ChargeDetail({ charge: c, tree, canEdit, canDelete, onEdit, onClose, onDeleted }: { charge: ChargeView; tree: CostTree; canEdit?: boolean; canDelete?: boolean; onEdit?: () => void; onClose: () => void; onDeleted?: () => void }) {
  const ccy = tree.currency;
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const del = async () => {
    setBusy(true);
    try {
      await api.del(`/expenses/${c.id}`, { reason });
      toast.success('Charge deleted');
      onDeleted?.();
      onClose();
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SidePanel
      title={c.label}
      subtitle={c.category}
      onClose={onClose}
      footer={
        asking ? (
          <>
            <input className="field-input mr-auto flex-1" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why delete? (required)" aria-label="Reason for deleting" />
            <Button onClick={() => setAsking(false)}>Back</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 2} onClick={del}>
              Delete charge
            </Button>
          </>
        ) : (
          <>
            {canDelete && (
              <Button className="mr-auto" icon={<Trash2 className="size-3.5" />} onClick={() => setAsking(true)}>
                Delete
              </Button>
            )}
            <Button onClick={onClose}>Close</Button>
            {canEdit && onEdit && (
              <Button variant="primary" icon={<Pencil className="size-3.5" />} onClick={onEdit}>
                Edit
              </Button>
            )}
          </>
        )
      }
    >
      <div className="mb-3 grid grid-cols-3 gap-2">
        <Stat label="Cost counted" value={fmtMoney(c.amount, ccy)} />
        <Stat label="Estimate" value={Number(c.planned) ? fmtMoney(c.planned, ccy) : '—'} tone="text-slate-600" />
        <Stat label="Bill" value={c.actual != null ? fmtMoney(c.actual, ccy) : '—'} tone={c.actual != null ? 'text-slate-800' : 'text-slate-400'} />
      </div>
      <Line label="Belongs to">{whereOf(c, tree)}</Line>
      <Line label="Status">
        <StatusBadge status={c.status} />
        {c.status === 'PAID' && c.paidDate ? <span className="ml-2 text-[12px] text-slate-500">on {dmy(c.paidDate)}</span> : null}
      </Line>
      <Line label="Vendor">{c.vendor ?? '—'}</Line>
      <Line label="Bill no. / date">{[c.billNo, c.billDate ? dmy(c.billDate) : null].filter(Boolean).join(' · ') || '—'}</Line>
      <Line label="Estimate">
        {formatAmount(c.qty, 3).replace(/\.?0+$/, '')} × ₹ {formatAmount(c.rate)} = ₹ {formatAmount(mul(c.qty, c.rate, 2))}
      </Line>
      {c.fcCurrency && (
        <Line label="Foreign-currency bill">
          {c.fcCurrency} {formatAmount(c.fcAmount ?? '0')} × ₹ {c.fxRate}
        </Line>
      )}
      <Line label="GST">
        {Number(c.gst) ? fmtMoney(c.gst, ccy) : '—'}
        {Number(c.gst) ? <span className="ml-2 text-[11.5px] text-slate-500">{c.gstClaimable ? 'claim milega (ITC) — not in cost' : 'added to cost'}</span> : null}
      </Line>
      {ccy !== 'INR' && <Line label="Cost in ₹">₹ {formatAmount(c.amountInr)}</Line>}
      {c.note && <Line label="Note">{c.note}</Line>}
      <div className="mt-3">
        <div className="mb-1 text-[11.5px] font-medium text-slate-600">Bills ({c.files.length})</div>
        {c.files.length === 0 ? (
          <p className="text-[12px] text-slate-400">{c.status === 'ESTIMATE' ? 'No bill yet.' : 'Bill received but not uploaded yet.'}</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {c.files.map((x) => (
              <li key={x.id} className="flex items-center gap-2 px-2.5 py-1.5 text-[12px]">
                {x.mime === 'application/pdf' ? <FileText className="size-3.5 text-rose-500" /> : <Paperclip className="size-3.5 text-slate-400" />}
                <a href={`/api/files/${x.id}`} target="_blank" rel="noopener" className="min-w-0 flex-1 truncate text-brand-700 hover:underline">
                  {x.name}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SidePanel>
  );
}
