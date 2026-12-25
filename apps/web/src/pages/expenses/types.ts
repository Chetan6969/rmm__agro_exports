/** Shapes returned by /expenses/tree, /expenses/heads and /directors/costing (see api expenses/tree.ts). */

export interface ChargeFile { id: string; name: string; mime: string; size: number }

export interface ChargeView {
  id: string;
  companyId: string;
  version: number;
  shipmentId: string | null;
  proformaInvoiceId: string | null;
  commercialInvoiceId: string | null;
  orderId: string | null;
  lotNo: number | null;
  invoiceId: string | null;
  chargeHeadId: string | null;
  headCode: string | null;
  label: string;
  category: string;
  qty: string;
  rate: string;
  planned: string;
  actual: string | null;
  gst: string;
  gstClaimable: boolean;
  amountInr: string;
  amount: string;
  status: string;
  vendorId: string | null;
  vendor: string | null;
  vendorName: string | null;
  billNo: string | null;
  billDate: string | null;
  paidDate: string | null;
  note: string | null;
  fcCurrency: string | null;
  fcAmount: string | null;
  fxRate: string | null;
  files: ChargeFile[];
  createdAt: string | null;
}

export interface Totals {
  estimate: string;
  billed: string;
  cost: string;
  gst: string;
  unpaid: string;
  count: number;
  estimateOnly: number;
  billsMissing: number;
}

export interface Measures {
  mt: string;
  containers: number;
  value: string;
  costPerMt: string | null;
  costPerContainer: string | null;
  costPct: string | null;
  margin: string | null;
  tentative: boolean;
}

export interface InvoiceRef { id: string; number: string; date: string | null; currency: string; valueFc: string; value: string; mt: string; containers: number }

export interface InvoiceNode extends Measures, InvoiceRef {
  kind: 'invoice';
  companyId: string;
  company: string;
  buyer: string;
  buyerPoRef: string | null;
  orderId: string | null;
  charges: ChargeView[];
  totals: Totals;
}

export interface LotNode extends Measures {
  kind: 'lot';
  id: string;
  companyId: string;
  orderId: string;
  lotNo: number;
  status: string;
  market: string | null;
  targetShipDate: string | null;
  invoice: InvoiceRef | null;
  charges: ChargeView[];
  totals: Totals;
}

export interface OrderNode extends Measures {
  kind: 'order';
  id: string;
  companyId: string;
  company: string;
  number: string;
  date: string | null;
  status: string;
  buyer: string;
  buyerPoRef: string | null;
  currency: string;
  orderMt: string;
  orderValueFc: string;
  orderValue: string;
  charges: ChargeView[];
  ownTotals: Totals;
  lots: LotNode[];
  invoices: InvoiceNode[];
  totals: Totals;
}

export interface CostTree {
  currency: 'INR' | 'USD';
  orders: OrderNode[];
  looseInvoices: InvoiceNode[];
  totals: Totals & Pick<Measures, 'mt' | 'value' | 'costPerMt' | 'costPct' | 'margin'>;
  byCategory: { category: string; cost: string; count: number }[];
  byHead: { label: string; category: string; cost: string; count: number }[];
}

export interface HeadItem { id: string; code: string | null; name: string; unit: string; defaultAmount: string; used: number; spent: string }
export interface HeadsResponse { categories: { category: string; heads: HeadItem[] }[] }

/** Where a new charge goes — filled from the row its "+ Add charge" was clicked on. */
export interface ChargeTarget { orderId?: string | null; shipmentId?: string | null; invoiceId?: string | null; headId?: string | null }

/** Every charge in the tree, flattened. */
export function allCharges(tree: CostTree): ChargeView[] {
  return [
    ...tree.orders.flatMap((o) => [...o.charges, ...o.lots.flatMap((l) => l.charges), ...o.invoices.flatMap((i) => i.charges)]),
    ...tree.looseInvoices.flatMap((i) => i.charges),
  ];
}
