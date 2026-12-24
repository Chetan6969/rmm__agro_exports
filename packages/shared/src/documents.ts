/**
 * Sales document registry: Proforma Invoice → Production Order → Commercial Invoice.
 *
 * Like the master registry, one definition drives the PostgreSQL tables, API validation,
 * totals, the form screens and the PDFs. Totals are computed here with exact decimals and
 * used by both the API (authoritative, stored) and the web form (live preview).
 */
import type { FieldDef } from './entities.js';
import { add, computeShippingCharges, INCOTERMS, mul, round, sub, type DecimalInput } from './money.js';

/** "Container size" value for cargo shipped loose in the vessel's holds (no containers at all). */
export const BREAK_BULK = 'Break bulk';

/** True when a commercial invoice ships break bulk (its container size says so). */
export function isBreakBulk(doc: object | null | undefined): boolean {
  return /break\s*bulk/i.test(String((doc as { containerSize?: unknown } | null | undefined)?.containerSize ?? ''));
}

export type DocKey = 'proformaInvoices' | 'productionOrders' | 'commercialInvoices' | 'oceanBills' | 'certificates' | 'selfSealings';

export interface TotalDef {
  name: string;
  label: string;
  scale: number;
}

export interface DocDef {
  key: DocKey;
  label: string;
  plural: string;
  /** Short name used in menus and PDF file names. */
  short: string;
  table: string;
  /** Line / terms child tables — omitted for header-only documents (OBL, certificates). */
  linesTable?: string;
  termsTable?: string;
  /** Permission module ("module:action"). */
  module: string;
  /** Numbering series (DOC_TYPES key). */
  numbering: string;
  /** T&C templates of this document type are offered on the form (invoice-style docs only). */
  tcDocType?: string;
  statuses: readonly string[];
  defaultStatus: string;
  /** Header field linking to the document this one is generated against, if any. */
  parent?: { doc: DocKey; field: string };
  header: FieldDef[];
  /** Empty for header-only documents (letter/certificate style). */
  lines: FieldDef[];
  totals: TotalDef[];
  /** Commercial invoices carry the container list for the packing list. */
  containers?: boolean;
  /** Columns of this document's container list (default CONTAINER_FIELDS). */
  containerFields?: FieldDef[];
  /** A header-only letter document rendered from a certificate template (no lines/totals/terms). */
  letter?: boolean;
}

/** A document that no longer counts (balances, reports). */
export const CANCELLED = 'CANCELLED';

// ------------------------------------------------------------------ shared field blocks
const docNumber = (label: string): FieldDef => ({
  name: 'documentNumber',
  label,
  type: 'text',
  maxLength: 64,
  list: true,
  search: true,
  section: 'Document',
  help: 'The series part is fixed; type only the number, or leave it blank for the next one',
});
const docDate: FieldDef = { name: 'documentDate', label: 'Date', type: 'date', required: true, list: true };
const status = (options: readonly string[], dflt: string): FieldDef => ({
  name: 'status',
  label: 'Status',
  type: 'select',
  options,
  default: dflt,
  required: true,
  list: true,
});

// Order on the form follows the printed invoice: Consignee, then Buyer, then Notify party.
const parties = (buyerRequired: boolean): FieldDef[] => [
  { name: 'consigneeId', label: 'Consignee', type: 'ref', ref: 'customers', section: 'Parties', allowCreate: true, sameAs: 'buyerId', help: 'Leave blank if the consignee is the buyer' },
  { name: 'buyerId', label: 'Buyer', type: 'ref', ref: 'customers', required: buyerRequired, list: true, allowCreate: true, sameAs: 'consigneeId' },
  { name: 'notifyPartyId', label: 'Notify party', type: 'ref', ref: 'customers', allowCreate: true, sameAs: 'buyerId' },
];

const buyerRefs: FieldDef[] = [
  { name: 'buyerPoRef', label: "Buyer's PO / reference", type: 'text', maxLength: 128, search: true, section: 'References' },
  { name: 'poDate', label: 'PO date', type: 'date' },
  { name: 'lcNumber', label: 'LC no.', type: 'text', upper: true, maxLength: 64, search: true },
  { name: 'lcDate', label: 'LC date', type: 'date' },
];

/** Letter of credit (MT700) on an order: what the invoice, the lots and the document checklist must follow. */
const lcDetails: FieldDef[] = [
  { name: 'lcIssuingBank', label: 'LC issuing bank', type: 'text', maxLength: 160, section: 'Letter of credit' },
  { name: 'lcIssuingBankAddress', label: 'Issuing bank — name & full address', type: 'textarea', span: 3, help: 'Pasted from the LC copy; printed on the bill of exchange and annexure (the “DRAWN UNDER LC … OF …” bank)' },
  { name: 'lcDrawee', label: 'Drawee (bill of exchange)', type: 'textarea', span: 3, help: 'Field 42A — the bank the draft is drawn on, e.g. THE SAUDI NATIONAL BANK (SNB), JEDDAH, SAUDI ARABIA' },
  { name: 'lcAmount', label: 'LC amount', type: 'decimal', precision: 15, scale: 2 },
  { name: 'lcTolerancePct', label: 'LC tolerance ± %', type: 'decimal', precision: 5, scale: 2, help: 'Field 39A, e.g. 02/02 = ±2%' },
  { name: 'lcExpiryDate', label: 'LC expiry date', type: 'date' },
  { name: 'lcTenorDays', label: 'Payment tenor (days from BL)', type: 'integer', help: 'Usance days, e.g. 0 = at sight, 60 = 60 days from the BL date. Used to work out when each invoice of this order is due to be paid.' },
  { name: 'lcLatestShipmentDate', label: 'Latest shipment date', type: 'date' },
  { name: 'lcPartialShipments', label: 'Partial shipments', type: 'text', maxLength: 32 },
  { name: 'lcTranshipment', label: 'Transhipment', type: 'text', maxLength: 32 },
  { name: 'lcPortOfLoading', label: 'LC port of loading', type: 'text', maxLength: 160 },
  { name: 'lcPortOfDischarge', label: 'LC port of discharge', type: 'text', maxLength: 255 },
  { name: 'lcGoodsDescription', label: 'LC description of goods (45A)', type: 'textarea', span: 3 },
  { name: 'lcDocumentsRequired', label: 'LC documents required (46A)', type: 'textarea', span: 3 },
  { name: 'lcConditions', label: 'LC additional conditions (47A)', type: 'textarea', span: 3 },
];

const commercial: FieldDef[] = [
  { name: 'incoterm', label: 'Incoterm', type: 'select', options: INCOTERMS, required: true, default: 'FOB', list: true, section: 'Commercial terms' },
  { name: 'currencyId', label: 'Currency', type: 'ref', ref: 'currencies', required: true, list: true, noFreeText: true },
  {
    name: 'exchangeRate',
    label: 'Exchange rate (₹ per unit)',
    type: 'decimal',
    precision: 12,
    scale: 4,
    required: true,
    help: 'Filled from the live rate when you pick the currency; edit if the bank rate differs',
  },
  { name: 'paymentTermId', label: 'Payment term', type: 'ref', ref: 'paymentTerms' },
  { name: 'paymentTerms', label: 'Payment terms (printed)', type: 'textarea', span: 2, help: 'Filled from the payment term master; edit for this document' },
];

/** Container columns of the self sealing certificate (weights in MT, as printed). */
export const SELF_SEALING_CONTAINER_FIELDS: FieldDef[] = [
  { name: 'stuffingDate', label: 'Date of stuffing', type: 'date' },
  { name: 'containerNumber', label: 'Container no.', type: 'text', upper: true, required: true, maxLength: 32 },
  { name: 'sealNumber', label: 'KLIK SEAL', type: 'text', upper: true, maxLength: 32 },
  { name: 'lineSealNumber', label: 'LINE SEAL', type: 'text', upper: true, maxLength: 32 },
  { name: 'netWeightMt', label: 'Net wt (MT)', type: 'decimal', precision: 12, scale: 3 },
  { name: 'grossWeightMt', label: 'Gross wt (MT)', type: 'decimal', precision: 12, scale: 3 },
  { name: 'totalBags', label: 'Total bags', type: 'integer' },
  { name: 'buyerSealNumber', label: "Buyer's seal no.", type: 'text', upper: true, maxLength: 32 },
];

/** Buyer's seal column heading from the party name: "Al Maha For General Trading" → "AL MAHA SEAL NO.". */
export function sealColumnTitle(party: unknown): string {
  const words = String(party ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' ').toUpperCase();
  return words ? `${words} SEAL NO.` : "BUYER'S SEAL NO.";
}

/** Pre-carriage mode: ROAD / RAIL listed in the box; any other mode can be typed. */
const preCarriageBy: FieldDef = {
  name: 'preCarriageBy',
  label: 'Pre-carriage by',
  type: 'text',
  upper: true,
  maxLength: 64,
  choices: ['ROAD', 'RAIL'],
  help: 'Set from the place of pre-receipt (ICD → RAIL, Mundra / Kandla → ROAD); change it or type any other',
};

/**
 * Default pre-carriage for a place of pre-receipt: an ICD goes by RAIL, Mundra / Kandla by ROAD.
 * Null when the place says nothing (a typed place we do not know).
 */
export function preCarriageFor(place: unknown): 'ROAD' | 'RAIL' | null {
  const p = String(place ?? '').trim().toUpperCase();
  if (/^ICD\b/.test(p)) return 'RAIL';
  if (/\b(MUNDRA|KANDLA)\b/.test(p)) return 'ROAD';
  return null;
}

/** The place of pre-receipt may replace the pre-carriage only while it is blank or one of the standard modes. */
export function preCarriageReplaceable(current: unknown): boolean {
  const c = String(current ?? '').trim().toUpperCase();
  return c === '' || c === 'ROAD' || c === 'RAIL' || c === 'TRAIN';
}

/**
 * Default place of pre-receipt for a port of loading:
 *  - Nhava Sheva (JNPT) → ICD Powerkheda (goods railed from the inland container depot);
 *  - Mundra / Kandla → the port itself (goods trucked straight to the gateway port).
 * Null for any other port, so nothing is forced.
 */
export function preReceiptForPort(portName: unknown): string | null {
  const p = String(portName ?? '').trim().toUpperCase();
  if (/\bNHAVA\s*SHEVA\b/.test(p) || /\bJNP[TM]?\b/.test(p)) return 'ICD Powerkheda';
  if (/\bMUNDRA\b/.test(p)) return 'Mundra';
  if (/\bKANDLA\b/.test(p)) return 'Kandla';
  return null;
}

/**
 * The port of loading may auto-fill the place of pre-receipt only while it is blank or still
 * holds a value a port put there. A hand-picked place (e.g. ICD Mandideep for Nhava Sheva) is
 * left alone, so the box stays the user's to edit.
 */
export function preReceiptReplaceable(current: unknown): boolean {
  const c = String(current ?? '').trim();
  return c === '' || c === 'ICD Powerkheda' || c === 'Mundra' || c === 'Kandla';
}

/** Common places of pre-receipt are listed in the box; any other place can be typed. */
const placeOfPreReceipt: FieldDef = {
  name: 'placeOfPreReceipt',
  label: 'Place of pre-receipt',
  type: 'text',
  maxLength: 128,
  choices: ['ICD Mandideep', 'ICD Powerkheda', 'Mundra', 'Kandla'],
  help: 'Pick a common place or type any other',
};

const shippingRoute: FieldDef[] = [
  { name: 'originCountryId', label: 'Country of origin', type: 'ref', ref: 'countries', section: 'Shipping' },
  { name: 'portOfLoadingId', label: 'Port of loading', type: 'ref', ref: 'ports' },
  { name: 'portOfDischargeId', label: 'Port of discharge', type: 'ref', ref: 'ports', list: true },
  { name: 'destinationCountryId', label: 'Destination country', type: 'ref', ref: 'countries' },
  { name: 'finalDestination', label: 'Final destination (place)', type: 'text', maxLength: 128 },
];

const spec: FieldDef[] = [
  { name: 'specVariety', label: 'Variety & grade', type: 'text', maxLength: 128, section: 'Specification', span: 2 },
  { name: 'specAvgLengthMm', label: 'Avg. grain length (mm)', type: 'decimal', precision: 6, scale: 2 },
  { name: 'specMoisturePct', label: 'Moisture % (max)', type: 'decimal', precision: 5, scale: 2 },
  { name: 'specBrokenPct', label: 'Broken % (max)', type: 'decimal', precision: 5, scale: 2 },
  { name: 'specCropYear', label: 'Crop year', type: 'text', maxLength: 16 },
];

const gst: FieldDef[] = [
  { name: 'cgst', label: 'CGST', type: 'decimal', precision: 15, scale: 2, default: 0 },
  { name: 'sgst', label: 'SGST', type: 'decimal', precision: 15, scale: 2, default: 0 },
  { name: 'igst', label: 'IGST', type: 'decimal', precision: 15, scale: 2, default: 0, help: 'Nil for exports under LUT' },
];

const productLine = (rateRequired: boolean): FieldDef[] => [
  // Packing rows that belong to the same product card share a group number (managed
  // by the line editor); lists and PDFs print them under one product heading.
  { name: 'packGroup', label: 'Packing group', type: 'integer', default: 0, hidden: true },
  { name: 'productId', label: 'Product', type: 'ref', ref: 'products', required: true, list: true, span: 2, allowCreate: true },
  { name: 'brand', label: 'Brand', type: 'text', maxLength: 128 },
  { name: 'packingTypeId', label: 'Packing', type: 'ref', ref: 'packingTypes', list: true, allowCreate: true },
  { name: 'packingText', label: 'Packing details (printed)', type: 'textarea', span: 3, help: 'e.g. 40 KG non-woven bags, 1000 MT' },
  { name: 'packingNote', label: 'Extra printed note', type: 'textarea', span: 3, help: 'Extra line(s) printed under this packing on the invoice' },
  { name: 'hsCode', label: 'HS code', type: 'text', maxLength: 16 },
  { name: 'cropYear', label: 'Crop year', type: 'text', maxLength: 16 },
  { name: 'noOfBags', label: 'No. of bags', type: 'integer', default: 0, list: true },
  // MT one 20ft container holds in this packing (copied from the packing master); drives the
  // auto-calculated "<n> X 20' FCL SAID TO CONTAIN" line. Kept per line so reports stay exact.
  { name: 'containerCapacityMt', label: 'Container load (MT / 20ft)', type: 'decimal', precision: 12, scale: 3, hidden: true },
  { name: 'quantityMt', label: 'Net weight (MT)', type: 'decimal', precision: 12, scale: 3, required: true, list: true },
  { name: 'grossWtMt', label: 'Gross weight (MT)', type: 'decimal', precision: 12, scale: 3 },
  { name: 'ratePerMt', label: 'Rate per MT', type: 'decimal', precision: 15, scale: 2, required: rateRequired, list: true },
];

const lineExtras: FieldDef[] = [
  { name: 'brokenPct', label: 'Broken %', type: 'decimal', precision: 5, scale: 2 },
  ...gst,
  { name: 'specifications', label: 'Description / specification', type: 'textarea', span: 3 },
];

/** An order can start from our PI or straight from the buyer's PO / contract (no PI is shared then). */
export const ORDER_SOURCES = ['Our PI', 'Buyer PO / contract'] as const;
export const BUYER_PO = 'Buyer PO / contract';

/** Order lines also say where each quantity goes and when it must ship (buyer POs split by port and month). */
const orderLineExtras: FieldDef[] = [
  { name: 'destinationPortId', label: 'Deliver to (port)', type: 'ref', ref: 'ports', help: 'For orders split by destination (e.g. Riyadh / Dammam / Jeddah)' },
  { name: 'dispatchBy', label: 'Dispatch by', type: 'date', help: "From the buyer's delivery schedule; days 1–15 = priority P1, 16–end = P2" },
  { name: 'buyerItemCode', label: "Buyer's item code", type: 'text', maxLength: 64 },
];

const productionFlags: FieldDef[] = [
  { name: 'brokenBelow', label: 'Broken below spec', type: 'boolean', default: false },
  { name: 'fcl', label: 'FCL', type: 'boolean', default: false },
];

// ------------------------------------------------------------------ documents
export const DOC_LIST: DocDef[] = [
  {
    key: 'proformaInvoices',
    label: 'Proforma invoice',
    plural: 'Proforma invoices',
    short: 'PI',
    table: 'proforma_invoices',
    linesTable: 'proforma_invoice_lines',
    termsTable: 'proforma_invoice_terms',
    module: 'sales.proformaInvoices',
    numbering: 'proforma_invoice',
    tcDocType: 'Proforma Invoice',
    statuses: ['DRAFT', 'CONFIRMED', 'FULFILLED', CANCELLED],
    defaultStatus: 'CONFIRMED',
    header: [
      docNumber('Order / PI no.'),
      docDate,
      status(['DRAFT', 'CONFIRMED', 'FULFILLED', CANCELLED], 'CONFIRMED'),
      {
        name: 'orderSource',
        label: 'Order came as',
        type: 'select',
        options: ORDER_SOURCES,
        default: 'Our PI',
        required: true,
        list: true,
        help: 'Buyer PO / contract: the buyer sent their own PO, so no PI is shared — plan, produce and ship straight from it',
      },
      ...parties(true),
      ...buyerRefs,
      { name: 'deliveryDate', label: 'Delivery date (buyer PO)', type: 'date', help: 'The delivery date written on the buyer PO' },
      { name: 'ourPiRef', label: 'Our PI quoted in the PO', type: 'text', maxLength: 128, help: 'e.g. "PI-PF/MF/1811-1 Date: 18.11.2026"' },
      { name: 'packagingSuppliersNote', label: 'Packaging suppliers named by the buyer', type: 'text', maxLength: 255, help: 'e.g. "Jute bags: GK Impex; seal: JIO Seals"' },
      { name: 'planPct', label: 'Ship up to (% of the PO)', type: 'decimal', precision: 6, scale: 2, default: 102, help: 'The plan fills up to this % of the PO with whole containers (102 = up to 2% extra); each packing stays within the LC tolerance' },
      ...lcDetails,
      ...commercial,
      { name: 'deliveryTimeline', label: 'Delivery / shipment period', type: 'text', maxLength: 255 },
      ...shippingRoute,
      { name: 'modeOfShipment', label: 'Mode of shipment', type: 'text', maxLength: 64, help: 'e.g. By sea, FCL container' },
      { name: 'brand', label: 'Brand', type: 'text', maxLength: 128, section: 'Goods' },
      { name: 'blend', label: 'Blend', type: 'text', maxLength: 128 },
      ...spec,
      { name: 'freightAmount', label: 'Freight', type: 'decimal', precision: 15, scale: 2, default: 0, section: 'Charges & bank' },
      { name: 'insuranceAmount', label: 'Insurance', type: 'decimal', precision: 15, scale: 2, default: 0 },
      { name: 'discountAmount', label: 'Discount', type: 'decimal', precision: 15, scale: 2, default: 0 },
      { name: 'bankAccountId', label: 'Bank account for remittance', type: 'ref', ref: 'bankAccounts', span: 2 },
      { name: 'showNotifyParty', label: 'Print notify party', type: 'boolean', default: true, section: 'Print options' },
      { name: 'showShippingDetails', label: 'Print shipping details', type: 'boolean', default: true },
      { name: 'showSpecification', label: 'Print specification', type: 'boolean', default: true },
      { name: 'showLcDetails', label: 'Print LC details', type: 'boolean', default: true },
      { name: 'showBankDetails', label: 'Print bank details', type: 'boolean', default: true },
      { name: 'showTermsConditions', label: 'Print terms & conditions', type: 'boolean', default: true },
      { name: 'showSignatureBlock', label: 'Print signature & stamp', type: 'boolean', default: true },
    ],
    lines: [...productLine(true), ...lineExtras, ...orderLineExtras],
    totals: [
      { name: 'totalQuantityMt', label: 'Total quantity (MT)', scale: 3 },
      { name: 'totalBags', label: 'Total bags', scale: 0 },
      { name: 'goodsAmount', label: 'Goods value', scale: 2 },
      { name: 'gstAmount', label: 'GST', scale: 2 },
      { name: 'grandTotal', label: 'Grand total', scale: 2 },
    ],
  },
  {
    key: 'productionOrders',
    label: 'Production order',
    plural: 'Production orders',
    short: 'Production order',
    table: 'production_orders',
    linesTable: 'production_order_lines',
    termsTable: 'production_order_terms',
    module: 'sales.productionOrders',
    numbering: 'production_order',
    tcDocType: 'Production Order',
    statuses: ['OPEN', 'IN_PRODUCTION', 'COMPLETED', CANCELLED],
    defaultStatus: 'OPEN',
    parent: { doc: 'proformaInvoices', field: 'proformaInvoiceId' },
    header: [
      docNumber('Production order no.'),
      docDate,
      status(['OPEN', 'IN_PRODUCTION', 'COMPLETED', CANCELLED], 'OPEN'),
      { name: 'proformaInvoiceId', label: 'Generated against PI', type: 'doc', ref: 'proformaInvoices', list: true },
      { name: 'supplierId', label: 'Mill / supplier', type: 'ref', ref: 'suppliers', list: true },
      { name: 'dispatchSchedule', label: 'Dispatch by', type: 'date' },
      ...parties(false),
      ...buyerRefs,
      ...commercial,
      { name: 'freightAmount', label: 'Freight', type: 'decimal', precision: 15, scale: 2, default: 0 },
      { name: 'insuranceAmount', label: 'Insurance', type: 'decimal', precision: 15, scale: 2, default: 0 },
      ...shippingRoute,
      placeOfPreReceipt,
      preCarriageBy,
      { name: 'placeOfReceipt', label: 'Place of receipt', type: 'text', maxLength: 128 },
      { name: 'vesselFlightNo', label: 'Vessel / flight no.', type: 'text', maxLength: 128 },
      { name: 'termsOf', label: 'Terms of delivery', type: 'text', maxLength: 128 },
      { name: 'fcl', label: 'Containers (FCL)', type: 'text', maxLength: 32, help: 'e.g. 5 × 20FT' },
      { name: 'brand', label: 'Brand', type: 'text', maxLength: 128, section: 'Production' },
      { name: 'transport', label: 'Transport', type: 'text', maxLength: 128 },
      { name: 'vehicleNo', label: 'Vehicle no.', type: 'text', upper: true, maxLength: 64 },
      { name: 'millingInstructions', label: 'Milling instructions', type: 'textarea', span: 3 },
      { name: 'packagingInstructions', label: 'Packaging instructions', type: 'textarea', span: 3 },
      { name: 'orderRemark', label: 'Remarks', type: 'textarea', span: 3 },
      ...spec,
      { name: 'showSignature', label: 'Print signature & stamp', type: 'boolean', default: true, section: 'Print options' },
    ],
    lines: [...productLine(false), ...productionFlags, ...lineExtras],
    totals: [
      { name: 'totalQuantityMt', label: 'Total quantity (MT)', scale: 3 },
      { name: 'totalBags', label: 'Total bags', scale: 0 },
      { name: 'totalGrossWtMt', label: 'Total gross weight (MT)', scale: 3 },
      { name: 'goodsAmount', label: 'Goods value', scale: 2 },
      { name: 'gstAmount', label: 'GST', scale: 2 },
    ],
  },
  {
    key: 'commercialInvoices',
    label: 'Commercial invoice',
    plural: 'Commercial invoices',
    short: 'Invoice',
    table: 'commercial_invoices',
    linesTable: 'commercial_invoice_lines',
    termsTable: 'commercial_invoice_terms',
    module: 'sales.commercialInvoices',
    numbering: 'commercial_invoice',
    tcDocType: 'Commercial Invoice',
    statuses: ['ISSUED', 'NEGOTIATED', 'PAID', CANCELLED],
    defaultStatus: 'ISSUED',
    parent: { doc: 'productionOrders', field: 'productionOrderId' },
    containers: true,
    header: [
      docNumber('Commercial invoice no.'),
      docDate,
      { name: 'invoiceStage', label: 'Invoice stage', type: 'select', options: ['DRAFT', 'FINAL'], default: 'DRAFT', list: true, help: 'Draft prints a "DRAFT" mark; set to Final when the invoice is final' },
      status(['ISSUED', 'NEGOTIATED', 'PAID', CANCELLED], 'ISSUED'),
      { name: 'invoiceType', label: 'Invoice type', type: 'select', options: ['WHITE', 'CUSTOM'], default: 'WHITE', list: true },
      { name: 'showSignature', label: 'Print signature & stamp', type: 'boolean', default: true, help: 'Untick to print this invoice without the signature & stamp' },
      { name: 'productionOrderId', label: 'Generated against production order', type: 'doc', ref: 'productionOrders', list: true, help: 'Leave blank to continue without an order' },
      { name: 'orderRefText', label: 'Custom order reference', type: 'text', maxLength: 128, help: 'Use when the order is not in the system; printed in place of the linked order' },
      { name: 'proformaInvoiceId', label: 'Proforma invoice', type: 'doc', ref: 'proformaInvoices', help: 'Leave blank to continue without a PI' },
      { name: 'piRefText', label: 'Custom PI reference', type: 'text', maxLength: 128, help: 'Use when the PI is not in the system; printed in place of the linked PI' },
      ...parties(true),
      { name: 'buyerPoRef', label: "Buyer's PO / reference", type: 'text', maxLength: 128, search: true, section: 'References' },
      { name: 'poDate', label: 'PO date', type: 'date' },
      { name: 'includeLc', label: 'Include LC details', type: 'boolean', default: true, controls: ['lcNumber', 'lcDate'] },
      { name: 'lcNumber', label: 'LC no.', type: 'text', upper: true, maxLength: 64, search: true },
      { name: 'lcDate', label: 'LC date', type: 'date' },
      { name: 'paymentDueDate', label: 'Payment due date (override)', type: 'date', help: 'Leave blank to work it out automatically from the BL date + the order’s payment tenor. Fill in to override for this invoice.' },
      ...commercial,
      {
        name: 'includeLut',
        label: 'Include LUT',
        type: 'boolean',
        default: true,
        controls: ['lutNumber', 'lutDate'],
        help: 'Tick to print the LUT no. & date on the invoice',
      },
      { name: 'lutNumber', label: 'LUT / bond no.', type: 'text', upper: true, maxLength: 64, help: 'Blank = the LUT in the company master' },
      { name: 'lutDate', label: 'LUT date', type: 'date', help: 'Blank = the LUT date in the company master' },
      ...shippingRoute.map((f) => (f.name === 'finalDestination' ? { ...f, hidden: true } : f)),
      placeOfPreReceipt,
      preCarriageBy,
      { name: 'noOfContainers', label: 'No. of containers', type: 'integer', help: "Auto-filled from each packing's container load and net weight — change it if the count should differ" },
      {
        name: 'containerSize',
        label: 'Container size',
        type: 'select',
        options: ['20 FT', '40 FT', BREAK_BULK],
        default: '20 FT',
        help: `Printed as "<no. of containers> X 20' FCL SAID TO CONTAIN". Break bulk: no containers — "BREAK BULK" is printed instead`,
        hides: { when: BREAK_BULK, fields: ['noOfContainers', 'fcl'] },
      },
      {
        name: 'includeVessel',
        label: 'Include vessel & shipping bill',
        type: 'boolean',
        default: true,
        section: 'Vessel & shipping bill',
        controls: ['shippingLineId', 'vesselFlightName', 'voyageNumber', 'placeOfReceipt', 'termsOf', 'blNumber', 'blDate', 'shippingBillNumber', 'shippingBillDate', 'fcl'],
      },
      { name: 'shippingLineId', label: 'Shipping line', type: 'ref', ref: 'shippingLines' },
      { name: 'vesselFlightName', label: 'Vessel / flight', type: 'text', maxLength: 128 },
      { name: 'voyageNumber', label: 'Voyage no.', type: 'text', upper: true, maxLength: 64 },
      { name: 'placeOfReceipt', label: 'Place of receipt', type: 'text', maxLength: 128 },
      { name: 'termsOf', label: 'Terms of delivery', type: 'text', maxLength: 128 },
      { name: 'blNumber', label: 'Bill of lading no.', type: 'text', upper: true, maxLength: 64, search: true },
      { name: 'blDate', label: 'B/L date', type: 'date' },
      { name: 'shippingBillNumber', label: 'Shipping bill no.', type: 'text', upper: true, maxLength: 64, search: true },
      { name: 'shippingBillDate', label: 'Shipping bill date', type: 'date' },
      { name: 'fcl', label: 'Containers (FCL)', type: 'text', maxLength: 32, help: 'e.g. 5 × 20FT' },
      // Export life cycle (shown on the Directors board): customs manifest, dispatch and courier.
      { name: 'egmNumber', label: 'EGM no.', type: 'text', upper: true, maxLength: 64, section: 'Export cycle (EGM · dispatch · courier)', search: true, help: 'Export General Manifest number' },
      { name: 'egmDate', label: 'EGM date', type: 'date' },
      { name: 'gatewayEgm', label: 'Gateway EGM', type: 'text', upper: true, maxLength: 64, help: 'Gateway-port EGM number' },
      { name: 'leoDate', label: 'LEO date', type: 'date', help: "Customs 'Let Export Order' date" },
      { name: 'factoryDispatchDate', label: 'Factory dispatch / stuffing date', type: 'date', help: 'When the last container was stuffed / trucked from the factory' },
      { name: 'docDispatchDate', label: 'Document dispatch date', type: 'date', help: 'When the export documents were couriered' },
      { name: 'dhlDetails', label: 'DHL / courier details', type: 'text', maxLength: 200, help: 'Courier AWB / tracking' },
      { name: 'brand', label: 'Brand', type: 'text', maxLength: 128, section: 'Goods', hidden: true },
      { name: 'marksNumbers', label: 'Marks & numbers', type: 'textarea', hidden: true },
      { name: 'goodsDescription', label: 'Goods description (printed above the lines)', type: 'textarea', span: 2, hidden: true },
      {
        name: 'packingListNote',
        label: 'Packing list note',
        type: 'textarea',
        span: 2,
        help: 'Printed on the packing list under the goods, e.g. "2% of inner and outer packages / bags shipped free of charge"',
      },
      {
        name: 'includeShippingCharges',
        label: 'Include shipping charges',
        type: 'boolean',
        default: true,
        section: 'Shipping charges (by incoterm)',
        controls: ['thcCharge', 'blCharge', 'sealCharge', 'mucCharge', 'riskCharge', 'repositionCharge'],
      },
      { name: 'thcCharge', label: 'THC', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'blCharge', label: 'BL charges', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'sealCharge', label: 'Seal charges', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'mucCharge', label: 'MUC', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'riskCharge', label: 'Risk charges', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'repositionCharge', label: 'Reposition charges', type: 'decimal', precision: 12, scale: 2, default: 0 },
      // Value summary — edited in its own section under the products (VALUE_SUMMARY_FIELDS), not in this block.
      { name: 'showValueSummary', label: 'Print value summary', type: 'boolean', default: true },
      { name: 'oceanFreightCharge', label: 'Freight', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'showFreight', label: 'Include freight', type: 'boolean', default: true },
      { name: 'insuranceCharge', label: 'Insurance', type: 'decimal', precision: 12, scale: 2, default: 0 },
      { name: 'showInsurance', label: 'Include insurance', type: 'boolean', default: true },
      { name: 'showFob', label: 'Print FOB value', type: 'boolean', default: true },
      { name: 'discountAmount', label: 'Discount', type: 'decimal', precision: 15, scale: 2, default: 0, section: 'Discount', help: 'Deducted from the FOB value; printed above the invoice total' },
      { name: 'bankAccountId', label: 'Bank account for remittance', type: 'ref', ref: 'bankAccounts', span: 2, section: 'Bank & print' },
    ],
    lines: [...productLine(true), ...productionFlags, ...lineExtras],
    totals: [
      { name: 'totalQuantityMt', label: 'Total net weight (MT)', scale: 3 },
      { name: 'totalBags', label: 'Total bags', scale: 0 },
      { name: 'totalGrossWtMt', label: 'Total gross weight (MT)', scale: 3 },
      { name: 'fobAmount', label: 'FOB value', scale: 2 },
      { name: 'gstAmount', label: 'GST', scale: 2 },
      { name: 'oceanFreightAmount', label: 'Ocean freight', scale: 2 },
      { name: 'insuranceAmount', label: 'Insurance', scale: 2 },
      { name: 'totalShippingCharge', label: 'Shipping charges (all)', scale: 2 },
      { name: 'invoiceTotal', label: 'Invoice total', scale: 2 },
    ],
  },
  // -------------------------------------------------------------- Ocean bill of lading (shipment details)
  // Header-only record created against a commercial invoice; the single source of vessel / BL / agent
  // data that every certificate reads from.
  {
    key: 'oceanBills',
    label: 'Ocean bill of lading',
    plural: 'Ocean bills of lading',
    short: 'OBL',
    table: 'ocean_bills',
    module: 'sales.oceanBills',
    numbering: 'ocean_bill',
    statuses: ['DRAFT', 'ISSUED', CANCELLED],
    defaultStatus: 'DRAFT',
    parent: { doc: 'commercialInvoices', field: 'commercialInvoiceId' },
    letter: true,
    header: [
      docNumber('OBL reference'),
      docDate,
      status(['DRAFT', 'ISSUED', CANCELLED], 'DRAFT'),
      { name: 'commercialInvoiceId', label: 'Against commercial invoice', type: 'doc', ref: 'commercialInvoices', required: true, list: true, help: 'Buyer, LC, ports and cargo are copied from this invoice' },
      ...parties(true),
      { name: 'blNumber', label: 'Bill of lading no.', type: 'text', upper: true, maxLength: 64, list: true, search: true, section: 'Bill of lading' },
      { name: 'blDate', label: 'B/L date', type: 'date', list: true },
      { name: 'shippingBillNumber', label: 'Shipping bill no.', type: 'text', upper: true, maxLength: 64, search: true },
      { name: 'shippingBillDate', label: 'Shipping bill date', type: 'date' },
      { name: 'vesselName', label: 'Vessel / flight', type: 'text', maxLength: 128, section: 'Vessel & route' },
      { name: 'voyageNo', label: 'Voyage no.', type: 'text', upper: true, maxLength: 64 },
      { name: 'shippingLineId', label: 'Shipping line', type: 'ref', ref: 'shippingLines', allowCreate: true },
      { name: 'portOfLoadingId', label: 'Port of loading', type: 'ref', ref: 'ports' },
      { name: 'portOfDischargeId', label: 'Port of discharge', type: 'ref', ref: 'ports' },
      { name: 'placeOfReceipt', label: 'Place of receipt', type: 'text', maxLength: 128 },
      { name: 'placeOfDelivery', label: 'Place of delivery', type: 'text', maxLength: 128 },
      { name: 'finalDestination', label: 'Final destination', type: 'text', maxLength: 128 },
      { name: 'destinationAgentId', label: 'Agent at destination', type: 'ref', ref: 'serviceProviders', allowCreate: true, section: 'Agent & applicant' },
      { name: 'destinationAgentAddress', label: "Agent's address", type: 'textarea', span: 2 },
      { name: 'lcNumber', label: 'LC no.', type: 'text', upper: true, maxLength: 64 },
      { name: 'lcDate', label: 'LC date', type: 'date' },
      { name: 'lcApplicantEmails', label: 'LC applicant email(s)', type: 'textarea', span: 2, help: 'Buyer email(s) the certificates must be sent to' },
      { name: 'shippingMarks', label: 'Shipping marks', type: 'textarea', span: 2, section: 'Cargo summary' },
      { name: 'goodsDescription', label: 'Description of goods', type: 'textarea', span: 2 },
      { name: 'packing', label: 'Packing', type: 'textarea', span: 2 },
      { name: 'brand', label: 'Brand', type: 'text', maxLength: 128 },
      { name: 'cropYear', label: 'Crop year', type: 'text', maxLength: 16 },
      { name: 'yearOfProduction', label: 'Year of production', type: 'text', maxLength: 16 },
      { name: 'netWeightMt', label: 'Net weight (MT)', type: 'decimal', precision: 12, scale: 3 },
      { name: 'grossWeightMt', label: 'Gross weight (MT)', type: 'decimal', precision: 12, scale: 3 },
      { name: 'totalBags', label: 'Total bags', type: 'integer' },
      { name: 'noOfContainers', label: 'No. of containers', type: 'integer' },
      { name: 'invoiceValue', label: 'Invoice value (printed)', type: 'text', maxLength: 64, help: 'e.g. USD 4,97,398.00' },
    ],
    lines: [],
    totals: [],
  },
  // -------------------------------------------------------------- Certificates (template-driven letters)
  {
    key: 'certificates',
    label: 'Certificate',
    plural: 'Certificates',
    short: 'Certificate',
    table: 'certificates',
    module: 'sales.certificates',
    numbering: 'certificate',
    statuses: ['ISSUED', CANCELLED],
    defaultStatus: 'ISSUED',
    parent: { doc: 'commercialInvoices', field: 'commercialInvoiceId' },
    letter: true,
    header: [
      docNumber('Certificate no.'),
      docDate,
      status(['ISSUED', CANCELLED], 'ISSUED'),
      { name: 'commercialInvoiceId', label: 'Against commercial invoice', type: 'doc', ref: 'commercialInvoices', required: true, list: true },
      { name: 'oceanBillId', label: 'Ocean bill of lading', type: 'doc', ref: 'oceanBills', list: true, help: 'Vessel / BL / agent details are read from this OBL' },
      { name: 'certificateTemplateId', label: 'Certificate template', type: 'ref', ref: 'certificateTemplates', required: true, allowCreate: true, list: true, span: 2, noFreeText: true },
      // Retired: certificates now print the company logo like the invoice. Kept hidden so the column (and old data) stays.
      { name: 'letterheadId', label: 'Letterhead', type: 'ref', ref: 'letterheads', hidden: true, noFreeText: true },
      { name: 'signatureId', label: 'Signature', type: 'ref', ref: 'signatures', allowCreate: true, noFreeText: true, help: 'Signature block at the bottom (company logo prints top-right, like the invoice)' },
      ...parties(true),
      { name: 'remark', label: 'Remark (printed under the body)', type: 'textarea', span: 2 },
    ],
    lines: [],
    totals: [],
  },
  // -------------------------------------------------------------- Self sealing of export goods (per container)
  // A declaration against a commercial invoice listing every container sealed under self-sealing
  // (stuffing date, KLIK seal, weights, bags, buyer's seal). Containers come from the invoice,
  // can be typed, or read from an Excel sheet.
  {
    key: 'selfSealings',
    label: 'Self sealing certificate',
    plural: 'Self sealing certificates',
    short: 'Self sealing',
    table: 'self_sealings',
    module: 'sales.selfSealings',
    numbering: 'self_sealing',
    statuses: ['ISSUED', CANCELLED],
    defaultStatus: 'ISSUED',
    parent: { doc: 'commercialInvoices', field: 'commercialInvoiceId' },
    letter: true,
    containers: true,
    containerFields: SELF_SEALING_CONTAINER_FIELDS,
    header: [
      docNumber('Self sealing ref.'),
      docDate,
      status(['ISSUED', CANCELLED], 'ISSUED'),
      { name: 'commercialInvoiceId', label: 'Against commercial invoice', type: 'doc', ref: 'commercialInvoices', required: true, list: true, help: 'Invoice no. & date and the containers are taken from this invoice' },
      { name: 'circularNo', label: 'Customs circular no.', type: 'text', maxLength: 64, section: 'Declaration', help: 'Blank prints "........" to fill by hand' },
      { name: 'circularDate', label: 'Circular date', type: 'date' },
      { name: 'sealColumnTitle', label: "Buyer's seal column heading", type: 'text', upper: true, maxLength: 40, help: 'e.g. AL MAHA SEAL NO. — filled from the buyer' },
      { name: 'signatureId', label: 'Signature', type: 'ref', ref: 'signatures', allowCreate: true, noFreeText: true },
      { name: 'remark', label: 'Remark (printed under the table)', type: 'textarea', span: 2 },
    ],
    lines: [],
    totals: [],
  },
];

/** Name of the hidden free-text companion of a document 'ref' field ("buyerId" → "buyerIdText"). */
export const freeTextName = (refField: string) => `${refField}Text`;

/**
 * Every document 'ref' field (unless `noFreeText` or hidden) gets a hidden text companion so the user
 * can type a value that is not in the dropdown. It is stored only on that document (no master record).
 */
function withFreeText(fields: FieldDef[]): FieldDef[] {
  const out: FieldDef[] = [];
  for (const f of fields) {
    out.push(f);
    if (f.type === 'ref' && !f.noFreeText && !f.hidden) {
      out.push({ name: freeTextName(f.name), label: f.label, type: 'text', maxLength: 300, hidden: true, freeTextOf: f.name });
    }
  }
  return out;
}
for (const d of DOC_LIST) {
  d.header = withFreeText(d.header);
  d.lines = withFreeText(d.lines);
}

export const DOCS: Record<DocKey, DocDef> = Object.fromEntries(DOC_LIST.map((d) => [d.key, d])) as Record<DocKey, DocDef>;

export function getDoc(key: string): DocDef | undefined {
  return Object.prototype.hasOwnProperty.call(DOCS, key) ? DOCS[key as DocKey] : undefined;
}

/** Child documents generated against this one (e.g. production orders of a PI). */
export const childDocs = (key: DocKey) => DOC_LIST.filter((d) => d.parent?.doc === key);

/** Container columns of a document (its own list, else the invoice's packing-list columns). */
export const containerFieldsOf = (def: DocDef): FieldDef[] => def.containerFields ?? CONTAINER_FIELDS;

/** The invoice's packing-list columns: the self sealing columns without the stuffing date. */
export const CONTAINER_FIELDS: FieldDef[] = [
  ...SELF_SEALING_CONTAINER_FIELDS.filter((f) => f.name !== 'stuffingDate'),
];

export const statusLabel = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

/**
 * Fill a certificate template's body by replacing {{placeholder}} tokens with values from `ctx`.
 * Plain string substitution only — template text is never evaluated as code. Unknown or empty
 * values print as "____" so a missing figure is obvious on the certificate.
 */
export function fillTemplate(body: string, ctx: Record<string, unknown>): string {
  return String(body ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const v = ctx[key.toLowerCase()];
    return v === null || v === undefined || v === '' ? '____' : String(v);
  });
}

/** Placeholders a certificate template may use, shown as help on the template editor. */
export const CERTIFICATE_PLACEHOLDERS = [
  'exporter', 'consignee', 'applicant', 'buyer', 'notify',
  'invoice_no', 'invoice_date', 'bl_no', 'bl_date', 'shipping_bill_no', 'shipping_bill_date',
  'vessel', 'voyage', 'shipping_line', 'port_loading', 'port_discharge', 'place_pre_receipt', 'place_receipt', 'place_delivery', 'final_destination',
  'destination_agent', 'destination_agent_address',
  'net_weight', 'gross_weight', 'total_bags', 'no_of_containers',
  'lc_no', 'lc_date', 'lc_applicant_emails', 'po_no', 'po_date',
  'brand', 'description', 'packing', 'shipping_marks', 'crop_year', 'year_of_production', 'invoice_value',
] as const;

/**
 * Number of 20ft containers for the "SAID TO CONTAIN" line, from each packing's net weight
 * and its per-container capacity (set on the packing master). Sums fractional containers across
 * packings and rounds up. Returns 0 when no line has a capacity (then the count is unknown).
 */
export function containerCount(lines: Record<string, unknown>[]): number {
  let sum = 0;
  let any = false;
  for (const l of lines) {
    const cap = Number(l.containerCapacityMt);
    const qty = Number(l.quantityMt);
    if (cap > 0 && qty > 0) {
      sum += qty / cap;
      any = true;
    }
  }
  return any ? Math.ceil(sum - 1e-6) : 0;
}

// ------------------------------------------------------------------ totals
type Values = Record<string, unknown>;
const v = (x: unknown): DecimalInput => (x === null || x === undefined || x === '' ? '0' : (x as string));

/** Amount of one line: net weight × rate, rounded half-up to 2 decimals. */
export const lineAmount = (line: Values) => mul(v(line.quantityMt), v(line.ratePerMt), 2);

/**
 * Authoritative document totals (exact decimals). Returns every TotalDef of the document.
 * Commercial invoices also return the incoterm-adjusted charge fields.
 */
export function computeTotals(def: DocDef, header: Values, lines: Values[]): Record<string, string> {
  if (!def.totals.length) return {}; // header-only letter documents (OBL, certificates)
  const amounts = lines.map(lineAmount);
  const totalQuantityMt = add(lines.map((l) => v(l.quantityMt)), 3);
  const totalBags = add(lines.map((l) => v(l.noOfBags)), 0);
  const totalGrossWtMt = add(lines.map((l) => v(l.grossWtMt)), 3);
  const goods = add(amounts, 2);
  const gstAmount = add(lines.flatMap((l) => [v(l.cgst), v(l.sgst), v(l.igst)]), 2);

  if (def.key === 'proformaInvoices') {
    const grandTotal = sub(add([goods, v(header.freightAmount), v(header.insuranceAmount)], 2), v(header.discountAmount), 2);
    return { totalQuantityMt, totalBags, goodsAmount: goods, gstAmount, grandTotal };
  }
  if (def.key === 'productionOrders') {
    return { totalQuantityMt, totalBags, totalGrossWtMt, goodsAmount: goods, gstAmount };
  }
  // The line rates are already the CFR / CIF price, so the products' total IS the invoice value.
  // Worked bottom-up: FOB value = total − freight (CFR, CIF) − insurance (CIF). The ticks only decide
  // whether those rows are printed; they never change the figures.
  const need = chargesRequired(header.incoterm);
  const freight = need.freight ? round(v(header.oceanFreightCharge)) : '0.00';
  const insurance = need.insurance ? round(v(header.insuranceCharge)) : '0.00';
  const other = header.includeShippingCharges === false ? {} : (header as Record<string, DecimalInput>);
  const charges = computeShippingCharges('CIF', { ...other, oceanFreightCharge: freight, insuranceCharge: insurance });
  const invoiceTotal = sub(goods, v(header.discountAmount), 2);
  return {
    ...charges,
    totalQuantityMt,
    totalBags,
    totalGrossWtMt,
    fobAmount: sub(invoiceTotal, add([freight, insurance], 2), 2),
    gstAmount,
    oceanFreightAmount: freight,
    insuranceAmount: insurance,
    invoiceTotal,
  };
}

/** Which charges a commercial invoice must state for its terms of delivery (they are inside the price). */
export function chargesRequired(incoterm: unknown): { freight: boolean; insurance: boolean } {
  const t = String(incoterm ?? '').toUpperCase();
  return { freight: t === 'CFR' || t === 'CNF' || t === 'CIF', insurance: t === 'CIF' };
}

/** Commercial-invoice fields edited in the "Value summary" section under the products. */
export const VALUE_SUMMARY_FIELDS = ['showValueSummary', 'oceanFreightCharge', 'showFreight', 'insuranceCharge', 'showInsurance', 'showFob'] as const;

/** The delivery term the invoice total is printed as: the chosen terms of delivery (CNF prints as CFR). */
export function valueTerm(header: Values): string {
  const t = String(header.incoterm ?? 'FOB').toUpperCase();
  return t === 'CNF' ? 'CFR' : t;
}

/** The amount printed in words / used in reports for a document. */
export const documentValue = (def: DocDef, totals: Record<string, unknown>) =>
  round(v(def.key === 'proformaInvoices' ? totals.grandTotal : def.key === 'commercialInvoices' ? totals.invoiceTotal : totals.goodsAmount), 2);

/** Fields of the parent document copied into a new child document (same name on both). */
export function inheritedFields(child: DocDef): string[] {
  if (!child.parent) return [];
  const parent = DOCS[child.parent.doc];
  const skip = new Set(['documentNumber', 'documentDate', 'status', child.parent.field]);
  const names = new Set(parent.header.map((f) => f.name));
  return child.header.filter((f) => names.has(f.name) && !skip.has(f.name)).map((f) => f.name);
}

/** PI fields that can be grouped in the "field usage" report. */
export const PI_REPORT_FIELDS = [
  { name: 'incoterm', label: 'Incoterm' },
  { name: 'currencyId', label: 'Currency' },
  { name: 'paymentTermId', label: 'Payment term' },
  { name: 'buyerId', label: 'Buyer' },
  { name: 'portOfLoadingId', label: 'Port of loading' },
  { name: 'portOfDischargeId', label: 'Port of discharge' },
  { name: 'destinationCountryId', label: 'Destination country' },
  { name: 'brand', label: 'Brand' },
  { name: 'status', label: 'Status' },
  { name: 'specCropYear', label: 'Crop year' },
] as const;
