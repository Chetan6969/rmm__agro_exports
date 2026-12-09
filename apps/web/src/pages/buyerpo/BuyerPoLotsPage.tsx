/**
 * Step 5 of a buyer PO — lots & shipping: every lot with how far it has got (invoice, booking, shipping bill,
 * bill of lading, documents, payment) and the whole PO's progress: what is done and what is left.
 */
import { formatAmount } from '@rmm/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Circle, FilePlus2 } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge, Card, ErrorBox, Spinner } from '../../components/ui';
import { api } from '../../lib/api';
import type { OrderFile, OrderLot } from '../flow/orderTypes';
import { mt, num, portName } from './common';

const STEPS = ['Invoice', 'Booking', 'Shipping bill', 'Bill of lading', 'Documents', 'Payment'] as const;

/** Which steps of a lot are done. */
function lotSteps(l: OrderLot) {
  const ci = l.documents.find((d) => d.key === 'commercialInvoices');
  const docs = l.checklist.length ? l.checklist.filter((c) => c.status !== 'PENDING').length / l.checklist.length : 0;
  return {
    Invoice: !!ci || !!l.invoiceNumber,
    Booking: !!l.bookingNo,
    'Shipping bill': !!l.sbNumber,
    'Bill of lading': !!l.blNumber && l.blStatus !== 'DRAFT',
    Documents: l.checklist.length > 0 && docs === 1,
    Payment: l.status === 'COMPLETED',
    ci,
    docs,
  };
}

function Bar({ pct }: { pct: number }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
      <div className={`h-full rounded-full ${pct >= 100 ? 'bg-emerald-500' : pct > 0 ? 'bg-sky-500' : 'bg-slate-300'}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </div>
  );
}

export function BuyerPoLotsPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const q = useQuery({ queryKey: ['order-file', id], queryFn: () => api.get<OrderFile>(`/order-files/${id}`) });
  if (q.error) return <div className="p-6"><ErrorBox error={q.error} /></div>;
  if (!q.data) return <div className="p-6"><Spinner /></div>;
  const f = q.data;
  const lots = f.lots.filter((l) => l.status !== 'CANCELLED');
  const rows = lots.map((l) => {
    const s = lotSteps(l);
    const done = STEPS.filter((k) => s[k]).length;
    return { l, s, done, pct: (done / STEPS.length) * 100 };
  });
  const overall = rows.length ? rows.reduce((t, r) => t + r.pct, 0) / rows.length : 0;
  const plannedMt = lots.reduce((t, l) => t + num(l.quantityMt), 0);
  const shippedMt = rows.filter((r) => r.s['Bill of lading']).reduce((t, r) => t + num(r.l.quantityMt), 0);
  const p = f.progress;
  const stepCount = (k: (typeof STEPS)[number]) => rows.filter((r) => r.s[k]).length;

  return (
    // the layout does not scroll: each page scrolls itself
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-4 p-4 md:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <button type="button" onClick={() => navigate(`/buyer-pos/${id}`)} className="mt-1 rounded p-1 text-slate-500 hover:bg-slate-100" aria-label="Back to the Buyer PO">
            <ArrowLeft className="size-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-slate-500 uppercase">Step 5 · Lots &amp; shipping</div>
            <h1 className="text-xl font-semibold text-slate-900">
              PO {f.order.buyerPoRef ?? f.order.number} <span className="font-normal text-slate-500">· {f.order.buyer}</span>
            </h1>
          </div>
        </div>

        {!lots.length ? (
          <Card className="p-6 text-center text-[13px] text-slate-600">
            No lots yet.{' '}
            <Link to={`/buyer-pos/${id}/plan`} className="font-medium text-emerald-700 underline">
              Make the plan first
            </Link>
            .
          </Card>
        ) : (
          <>
            {/* the whole PO */}
            <Card className="space-y-3 p-4">
              <div className="flex flex-wrap items-baseline gap-3">
                <div className="text-3xl font-semibold text-slate-900 tabular-nums">{Math.round(overall)}%</div>
                <div className="text-[13px] text-slate-600">of this PO is done · {Math.round(100 - overall)}% still to do</div>
              </div>
              <Bar pct={overall} />
              <div className="grid grid-cols-2 gap-3 pt-1 md:grid-cols-4">
                <div>
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Lots shipped</div>
                  <div className="text-[15px] font-semibold">
                    {stepCount('Bill of lading')} / {lots.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Shipped</div>
                  <div className="text-[15px] font-semibold">
                    {mt(shippedMt)} / {mt(plannedMt)} MT
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Documents</div>
                  <div className="text-[15px] font-semibold">
                    {p.docsDone} / {p.docsNeeded}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium text-slate-500 uppercase">Payment received</div>
                  <div className="text-[15px] font-semibold">
                    {f.order.currency} {formatAmount(String(p.received), 2)} <span className="text-[12px] font-normal text-slate-500">of {formatAmount(String(p.invoiced), 2)} invoiced</span>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {STEPS.map((k) => (
                  <span key={k} className="rounded-full bg-slate-100 px-2.5 py-1 text-[12px] text-slate-700">
                    {k}: <b>{stepCount(k)}</b>/{lots.length}
                  </span>
                ))}
              </div>
              {p.alerts.length > 0 && (
                <ul className="list-disc rounded-md bg-amber-50 py-2 pr-3 pl-7 text-[12.5px] text-amber-800">
                  {p.alerts.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              )}
            </Card>

            {/* every lot */}
            <Card className="overflow-x-auto p-0">
              <table className="w-full text-[13px]">
                <thead className="bg-slate-50 text-[12px] text-slate-500">
                  <tr>
                    <th className="px-4 py-2 text-left">Lot</th>
                    <th className="px-3 py-2 text-left">What</th>
                    {STEPS.map((k) => (
                      <th key={k} className="px-2 py-2 text-center">
                        {k}
                      </th>
                    ))}
                    <th className="px-3 py-2 text-left">Done</th>
                    <th className="px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ l, s, done, pct }) => (
                    <tr key={l.id} className="border-t border-slate-100 align-top">
                      <td className="px-4 py-2 whitespace-nowrap">
                        <div className="font-semibold">Lot {l.lotNo}</div>
                        <div className="text-[12px] text-slate-500">
                          {l.containerCount} cont · {mt(num(l.quantityMt))} MT
                        </div>
                        <Badge tone={l.status === 'COMPLETED' ? 'green' : l.status === 'PLANNED' ? 'slate' : 'blue'}>{l.status}</Badge>
                      </td>
                      <td className="max-w-64 px-3 py-2 text-[12px] text-slate-600">
                        {l.lines.map((x) => `${portName(x.portName ?? '')} ${x.containers} × ${x.label.split(' · ').pop()}`).join(' · ')}
                        {l.targetShipDate ? <div className="text-slate-400">ship by {l.targetShipDate}</div> : null}
                      </td>
                      {STEPS.map((k) => (
                        <td key={k} className="px-2 py-2 text-center">
                          {s[k] ? <CheckCircle2 className="mx-auto size-4 text-emerald-600" /> : k === 'Documents' && s.docs > 0 ? <span className="text-[11px] text-sky-700">{Math.round(s.docs * 100)}%</span> : <Circle className="mx-auto size-4 text-slate-300" />}
                          {k === 'Bill of lading' && l.blNumber ? <div className="text-[11px] text-slate-500">{l.blNumber}</div> : null}
                          {k === 'Shipping bill' && l.sbNumber ? <div className="text-[11px] text-slate-500">{l.sbNumber}</div> : null}
                          {k === 'Booking' && l.bookingNo ? <div className="text-[11px] text-slate-500">{l.bookingNo}</div> : null}
                        </td>
                      ))}
                      <td className="min-w-28 px-3 py-2">
                        <div className="mb-1 text-[12px] tabular-nums">
                          {done}/{STEPS.length}
                        </div>
                        <Bar pct={pct} />
                      </td>
                      <td className="px-4 py-2 text-right text-[12px] whitespace-nowrap">
                        {s.ci ? (
                          <Link to={`/d/commercialInvoices/${s.ci.id}`} className="font-medium text-emerald-700 hover:underline">
                            Invoice {s.ci.number}
                          </Link>
                        ) : (
                          <Link to={`/d/commercialInvoices/new?shipment=${l.id}`} className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline">
                            <FilePlus2 className="size-3.5" /> Make invoice
                          </Link>
                        )}
                        <div>
                          <Link to={`/planning/orders/${id}/lots/${l.id}`} className="text-slate-500 hover:underline">
                            Open lot (booking, BL, documents)
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
