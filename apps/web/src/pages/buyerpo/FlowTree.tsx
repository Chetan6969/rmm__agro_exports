/**
 * Everything that hangs off one buyer PO, as a tree: the LC, the plan and its lots (with the invoice,
 * packing list, certificates and shipping papers of each lot), and the packaging bought for it.
 */
import { formatAmount } from '@rmm/shared';
import { CheckCircle2, ChevronDown, ChevronRight, Circle, ExternalLink, FilePlus2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Card } from '../../components/ui';
import type { OrderFile, OrderLot } from '../flow/orderTypes';
import { fileUrl, mt, num, portName } from './common';

const DOC_PATH: Record<string, string> = {
  commercialInvoices: 'commercialInvoices',
  productionOrders: 'productionOrders',
  oceanBills: 'oceanBills',
  certificates: 'certificates',
  selfSealings: 'selfSealings',
};

function Node({ done, title, sub, children, actions, open: initial = false }: { done: boolean | null; title: React.ReactNode; sub?: React.ReactNode; children?: React.ReactNode; actions?: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  const has = !!children;
  return (
    <li className="relative">
      <div className="flex items-start gap-2 rounded-md px-1.5 py-1 hover:bg-slate-50">
        <button type="button" onClick={() => has && setOpen((o) => !o)} className={`mt-0.5 ${has ? 'text-slate-500' : 'invisible'}`} aria-label={open ? 'Collapse' : 'Expand'}>
          {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
        {done === null ? null : done ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <Circle className="mt-0.5 size-4 shrink-0 text-slate-300" />}
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-slate-800">{title}</div>
          {sub && <div className="text-[12px] text-slate-500">{sub}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 text-[12px]">{actions}</div>}
      </div>
      {has && open && <ul className="ml-5 border-l border-slate-200 pl-2">{children}</ul>}
    </li>
  );
}

const linkCls = 'inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline';

function LotNode({ lot, orderId }: { lot: OrderLot; orderId: string }) {
  const ci = lot.documents.find((d) => d.key === 'commercialInvoices');
  const docsDone = lot.checklist.filter((c) => c.status !== 'PENDING').length;
  const ports = lot.lines.map((l) => `${portName(l.portName ?? '')} ${l.containers}`).join(' · ');
  const shipped = !!lot.blNumber || lot.status === 'SHIPPED' || lot.status === 'COMPLETED';
  return (
    <Node
      done={shipped}
      title={
        <>
          Lot {lot.lotNo} <span className="font-normal text-slate-500">· {lot.containerCount} containers · {mt(num(lot.quantityMt))} MT</span>{' '}
          <Badge tone={shipped ? 'green' : lot.status === 'PLANNED' ? 'slate' : 'blue'}>{lot.status}</Badge>
        </>
      }
      sub={`${ports}${lot.lines.length ? ` · ${[...new Set(lot.lines.map((l) => l.label.split(' · ').pop()))].join(', ')}` : ''}`}
      actions={
        <>
          {ci ? (
            <Link to={`/d/commercialInvoices/${ci.id}`} className={linkCls}>
              Invoice {ci.number}
            </Link>
          ) : (
            <Link to={`/d/commercialInvoices/new?shipment=${lot.id}`} className={linkCls}>
              <FilePlus2 className="size-3.5" /> Make invoice
            </Link>
          )}
          <Link to={`/planning/orders/${orderId}/lots/${lot.id}`} className="text-slate-500 hover:underline">
            Open lot
          </Link>
        </>
      }
    >
      {lot.lines.map((l) => (
        <Node key={l.id} done={null} title={`${portName(l.portName ?? '')} · ${l.containers} containers · ${mt(num(l.quantityMt))} MT · ${l.bags.toLocaleString('en-IN')} bags`} sub={l.label} />
      ))}
      {lot.documents.map((doc) => (
        <Node
          key={doc.id}
          done={doc.status !== 'DRAFT'}
          title={`${doc.label} ${doc.number}`}
          sub={`${doc.date} · ${doc.status}`}
          actions={
            <Link to={`/d/${DOC_PATH[doc.key] ?? doc.key}/${doc.id}`} className={linkCls}>
              Open
            </Link>
          }
        />
      ))}
      <Node
        done={docsDone === lot.checklist.length && lot.checklist.length > 0}
        title={`Shipping documents ${docsDone}/${lot.checklist.length}`}
        sub={[lot.bookingNo && `Booking ${lot.bookingNo}`, lot.sbNumber && `SB ${lot.sbNumber}`, lot.blNumber && `BL ${lot.blNumber} (${lot.blStatus})`].filter(Boolean).join(' · ') || 'Booking, shipping bill, BL, certificates — upload them into the lot'}
      >
        {lot.checklist.map((c) => (
          <Node
            key={c.kind}
            done={c.status !== 'PENDING'}
            title={c.label}
            sub={c.status === 'NOT_NEEDED' ? 'Not needed' : c.refNo ? `${c.refNo}${c.docDate ? ` · ${c.docDate}` : ''}` : c.status === 'PENDING' ? 'Awaited' : 'Received'}
            actions={
              c.fileId ? (
                <a href={fileUrl(c.fileId)} target="_blank" rel="noreferrer" className={linkCls}>
                  See <ExternalLink className="size-3" />
                </a>
              ) : null
            }
          />
        ))}
      </Node>
    </Node>
  );
}

export function FlowTree({ file, orderId, poFileId, lcFileId, lcNumber }: { file: OrderFile; orderId: string; poFileId: string | null; lcFileId: string | null; lcNumber: string | null }) {
  const lots = file.lots.filter((l) => l.status !== 'CANCELLED');
  const p = file.progress;
  return (
    <Card className="p-0">
      <div className="border-b border-slate-200 px-4 py-2.5 text-[13px] font-semibold text-slate-800">Everything for this PO</div>
      <ul className="p-2">
        <Node
          open
          done
          title={`Buyer PO ${file.order.buyerPoRef ?? file.order.number}`}
          sub={`${file.order.buyer ?? ''} · ${mt(num(file.order.totalMt))} MT · ${file.order.currency ?? ''} ${formatAmount(file.order.amount, 2)}`}
          actions={
            poFileId ? (
              <a href={fileUrl(poFileId)} target="_blank" rel="noreferrer" className={linkCls}>
                Original PO <ExternalLink className="size-3" />
              </a>
            ) : null
          }
        >
          <Node
            done={!!lcNumber}
            title={lcNumber ? `LC ${lcNumber}` : 'LC — awaited'}
            actions={
              lcFileId ? (
                <a href={fileUrl(lcFileId)} target="_blank" rel="noreferrer" className={linkCls}>
                  Original LC <ExternalLink className="size-3" />
                </a>
              ) : null
            }
          />
          <Node
            open
            done={lots.length > 0}
            title={lots.length ? `Plan — ${lots.length} lots · ${p.containers} containers · ${mt(p.plannedMt)} MT` : 'Plan — not made yet'}
            sub={lots.length ? `${p.shipped}/${lots.length} lots shipped${p.nextShipDate ? ` · next ship by ${p.nextShipDate}` : ''}` : undefined}
            actions={
              <Link to={`/buyer-pos/${orderId}/plan`} className={linkCls}>
                {lots.length ? 'Planning' : 'Make the plan'}
              </Link>
            }
          >
            {lots.length ? lots.map((l) => <LotNode key={l.id} lot={l} orderId={orderId} />) : null}
          </Node>
          <Node
            done={p.packagingLines > 0 && p.packagingToOrder === 0}
            title={p.packagingLines ? `Packaging — ${p.packagingLines} items · ${file.vendorPos.length} purchase order(s)` : 'Packaging — not worked out yet'}
            sub={p.packagingLines ? `${p.packagingToOrder} item(s) still to order` : undefined}
            actions={
              <Link to={`/buyer-pos/${orderId}/packaging`} className={linkCls}>
                Packaging
              </Link>
            }
          >
            {file.vendorPos.length
              ? file.vendorPos.map((v) => {
                  const bills = file.purchaseInvoices.filter((b) => b.vendorPoId === v.id);
                  return (
                    <Node
                      key={v.id}
                      done={num(v.billedAmount) > 0}
                      title={`${v.number} · ${v.supplierName ?? ''}`}
                      sub={`${v.poDate} · Rs. ${formatAmount(v.totalAmount, 2)} · ${v.status}${num(v.billedAmount) ? ` · billed Rs. ${formatAmount(v.billedAmount, 2)}` : ''}`}
                      actions={
                        <a href={`/api/vendor-pos/${v.id}/pdf`} target="_blank" rel="noreferrer" className={linkCls}>
                          PDF <ExternalLink className="size-3" />
                        </a>
                      }
                    >
                      {bills.length ? bills.map((b) => <Node key={b.id} done title={`Bill ${b.invoiceNo}`} sub={`${b.invoiceDate} · Rs. ${formatAmount(String((b as unknown as { totalAmount?: string }).totalAmount ?? '0'), 2)}`} />) : null}
                    </Node>
                  );
                })
              : null}
          </Node>
        </Node>
      </ul>
    </Card>
  );
}
