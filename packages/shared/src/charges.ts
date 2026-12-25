/**
 * Shipment expenses: the rice-export charge master (13 categories) and the one rule for how much of a
 * charge counts as cost. Shared by the API (authoritative `amount` on every charge row), the web app
 * (live preview in the charge form) and the migration that seeds the charge heads, so all three agree.
 */
import { add, round, type DecimalInput } from './money.js';

/** Basis a charge head is quoted on (same options as Masters → Charge heads). */
export const CHARGE_BASES = ['Per 20ft container', 'Per MT', 'Per shipment', 'Lumpsum'] as const;
export type ChargeBasis = (typeof CHARGE_BASES)[number];

/** The 13 cost categories, in the order they are shown. `prefix` builds seeded head codes (TRN-01 …). */
export const CHARGE_CATEGORIES = [
  { key: 'Transportation & Logistics', prefix: 'TRN', basis: 'Per 20ft container' },
  { key: 'Container & Shipping Line', prefix: 'SHP', basis: 'Per 20ft container' },
  { key: 'Customs Clearance & CHA', prefix: 'CHA', basis: 'Per shipment' },
  { key: 'Government Certificates & Regulatory', prefix: 'GOV', basis: 'Per shipment' },
  { key: 'Rice Processing & Quality Control', prefix: 'QC', basis: 'Per MT' },
  { key: 'Packaging & Labelling', prefix: 'PKG', basis: 'Per MT' },
  { key: 'Warehouse & Storage', prefix: 'WHS', basis: 'Per MT' },
  { key: 'Banking & Financial', prefix: 'BNK', basis: 'Lumpsum' },
  { key: 'Insurance', prefix: 'INS', basis: 'Lumpsum' },
  { key: 'Documentation & Professional', prefix: 'DOC', basis: 'Per shipment' },
  { key: 'Taxes, Duties & Levies', prefix: 'TAX', basis: 'Lumpsum' },
  { key: 'Destination Country', prefix: 'DST', basis: 'Per shipment' },
  { key: 'Miscellaneous & Operational', prefix: 'MSC', basis: 'Lumpsum' },
] as const satisfies readonly { key: string; prefix: string; basis: ChargeBasis }[];
export type ChargeCategory = (typeof CHARGE_CATEGORIES)[number]['key'];
export const CHARGE_CATEGORY_KEYS = CHARGE_CATEGORIES.map((c) => c.key) as [ChargeCategory, ...ChargeCategory[]];
export const OTHER_CHARGE_CATEGORY: ChargeCategory = 'Miscellaneous & Operational';
/** Sort position of a category (unknown / blank last). */
export const chargeCategoryOrder = (c: string | null | undefined) => {
  const i = CHARGE_CATEGORY_KEYS.indexOf((c ?? '') as ChargeCategory);
  return i < 0 ? CHARGE_CATEGORY_KEYS.length : i;
};

/** The full charge list, per category. Seeded into Masters → Charge heads for every company. */
export const CHARGE_MASTER: Record<ChargeCategory, readonly string[]> = {
  'Transportation & Logistics': [
    'Factory to Warehouse Transportation',
    'Factory to Port Transportation',
    'Warehouse to Port Transportation',
    'Truck Freight Charges',
    'Trailer Charges',
    'Container Transportation Charges',
    'Loading Charges',
    'Unloading Charges',
    'Labour Charges',
    'Weighbridge Charges',
    'Weighment Charges',
    'Transit Insurance',
    'Detention Charges',
    'Vehicle Waiting Charges',
    'Route Permit Charges',
    'Toll Charges',
    'Fuel Surcharge',
    'Empty Container Pickup Charges',
    'Empty Container Return Charges',
    'Local Transportation Charges',
  ],
  'Container & Shipping Line': [
    'Container Booking Charges',
    'Ocean Freight',
    'Basic Ocean Freight (BOF)',
    'Container Freight Station (CFS) Charges',
    'Terminal Handling Charges (THC)',
    'Container Stuffing Charges',
    'Container Unstuffing Charges',
    'Container Lift-on / Lift-off Charges',
    'VGM Charges',
    'Seal Charges',
    'Shipping Line Documentation Charges',
    'Bill of Lading (BL) Charges',
    'Telex Release Charges',
    'Container Survey Charges',
    'Container Inspection Charges',
    'Container Cleaning Charges',
    'Container Damage Charges',
    'Reefer Charges',
    'Port Congestion Surcharge',
    'Peak Season Surcharge',
    'Emergency Bunker Surcharge',
    'Currency Adjustment Factor',
    'Equipment Imbalance Surcharge',
    'Detention Charges',
    'Demurrage Charges',
    'Port Storage Charges',
    'Roll-over Charges',
    'Amendment Charges',
    'Switch BL Charges',
    'Destination Handling Charges (seller bears)',
  ],
  'Customs Clearance & CHA': [
    'CHA Service Charges',
    'Customs Clearance Charges',
    'Shipping Bill Filing Charges',
    'Customs Examination Charges',
    'Customs Assessment Charges',
    'Customs Documentation Charges',
    'Let Export Order (LEO) Processing Assistance',
    'Customs Inspection Charges',
    'Customs Sampling Charges',
    'Customs Seal Charges',
    'EDI Charges',
    'Amendment of Shipping Bill Charges',
    'Examination Labour Charges',
    'Customs Broker Transportation Charges',
    'Additional Documentation Charges',
  ],
  'Government Certificates & Regulatory': [
    'Phytosanitary Certificate Fees',
    'Fumigation Certificate Fees',
    'Certificate of Origin (COO) Charges',
    'APEDA RCAC Charges',
    'APEDA Registration / RCMC Charges',
    'Plant Quarantine Inspection Charges',
    'Health Certificate Charges',
    'Non-GMO Certificate Charges',
    'Certificate of Analysis (COA)',
    'Quality Certificate Charges',
    'Radiation / Contamination Testing Charges',
    'Pesticide Residue Testing Charges',
    'Heavy Metal Testing Charges',
    'Aflatoxin Testing Charges',
    'Organic Certification Charges',
    'Halal Certification Charges',
    'Country-Specific Compliance Certificate Charges',
    'Certificate Attestation Charges',
  ],
  'Rice Processing & Quality Control': [
    'Rice Milling Charges',
    'Paddy Processing Charges',
    'Sorting Charges',
    'Grading Charges',
    'Colour Sorting Charges',
    'Polishing Charges',
    'Silky Polishing Charges',
    'Broken Rice Separation Charges',
    'Length Grading Charges',
    'Moisture Testing Charges',
    'Quality Inspection Charges',
    'Lab Testing Charges',
    'Sample Testing Charges',
    'Third-Party Inspection Charges',
    'Pest Control Charges',
    'Quality Rejection / Reprocessing Charges',
    'Weight Loss / Handling Loss',
    'Batch Testing Charges',
  ],
  'Packaging & Labelling': [
    'PP Bag Charges',
    'BOPP Bag Charges',
    'Jute Bag Charges',
    'Non-Woven Bag Charges',
    'Vacuum Packaging Charges',
    'Printed Bag Charges',
    'Inner Liner Charges',
    'Poly Bag Charges',
    'Stitching Charges',
    'Bag Printing Charges',
    'Label Printing Charges',
    'Barcode / QR Code Charges',
    'Brand Label Charges',
    'Pallet Charges',
    'Wooden Pallet Treatment Charges',
    'Shrink Wrapping Charges',
    'Stretch Film Charges',
    'Strapping Charges',
    'Carton Charges',
    'Packaging Labour Charges',
  ],
  'Warehouse & Storage': [
    'Warehouse Rent',
    'Godown Charges',
    'Storage Charges',
    'Inventory Handling Charges',
    'Loading / Unloading Charges',
    'Pallet Storage Charges',
    'Forklift Charges',
    'Crane Charges',
    'Warehouse Labour Charges',
    'Stock Inspection Charges',
    'Pest Control Charges',
    'Warehouse Insurance',
    'Inventory Damage Charges',
    'Stock Rehandling Charges',
    'Port Warehouse Storage Charges',
  ],
  'Banking & Financial': [
    'Bank Remittance Charges',
    'SWIFT Charges',
    'Foreign Currency Conversion Charges',
    'Forex Spread Charges',
    'Letter of Credit (LC) Opening Charges',
    'LC Advising Charges',
    'LC Confirmation Charges',
    'LC Amendment Charges',
    'LC Negotiation Charges',
    'LC Discounting Charges',
    'Bank Commission',
    'Export Bill Collection Charges',
    'Document Handling Charges',
    'eBRC (Bank Realisation Certificate) Charges',
    'Packing Credit Interest',
    'Export Credit Interest',
    'Overdraft Interest',
    'Bank Guarantee Charges',
    'ECGC Premium',
    'Export Credit Insurance Charges',
    'Payment Gateway Charges',
  ],
  Insurance: [
    'Marine Cargo Insurance',
    'Transit Insurance',
    'Warehouse Insurance',
    'Fire Insurance',
    'Theft Insurance',
    'Container Insurance',
    'Export Credit Insurance',
    'Product Liability Insurance',
  ],
  'Documentation & Professional': [
    'Commercial Invoice Preparation',
    'Packing List Preparation',
    'Shipping Instruction Charges',
    'Certificate of Origin Documentation',
    'Export Documentation Service Charges',
    'Legal Consultancy Charges',
    'Export Consultant Fees',
    'Customs Consultant Fees',
    'Accounting Fees',
    'GST Return Filing Charges',
    'Audit Fees',
    'Digital Signature Certificate Charges',
    'Document Courier Charges',
    'Document Attestation Charges',
    'Translation Charges',
    'Document Amendment Charges',
  ],
  'Taxes, Duties & Levies': [
    'GST on Applicable Services',
    'Customs Duty',
    'Export Duty',
    'Cess / Applicable Levies',
    'Port-related Government Charges',
    'Local Municipal / Warehouse Levies',
    'TDS on Applicable Services',
    'Reverse Charge GST',
    'GST on Freight / Logistics Services',
  ],
  'Destination Country': [
    'Destination Port Handling',
    'Destination THC',
    'Destination Customs Clearance',
    'Destination Customs Duty',
    'Destination Import Tax',
    'Destination Inspection Charges',
    'Destination Phytosanitary Inspection',
    'Destination Storage Charges',
    'Destination Container Unloading',
    'Destination Transportation',
    'Destination Documentation',
    'Container Detention',
    'Container Demurrage',
    'Destination Agent Charges',
  ],
  'Miscellaneous & Operational': [
    'Communication Expenses',
    'Internet Expenses',
    'Export Staff Salary Allocation',
    'Office Expenses',
    'Printing & Stationery',
    'Sample Dispatch Charges',
    'International Courier Charges',
    'Buyer Meeting Expenses',
    'Business Travel Expenses',
    'Inspection Visit Expenses',
    'Product Photography',
    'Marketing Expenses',
    'Export Commission',
    'Overseas Agent Commission',
    'Sales Agent Charges',
    'Port Visit Expenses',
    'Miscellaneous Operational Expenses',
  ],
};

/** Heads that are interest — also tracked on Directors → Export interest, so enter them in one place only. */
export const INTEREST_CHARGE_NAMES = ['Packing Credit Interest', 'Export Credit Interest', 'Overdraft Interest'] as const;
export const isInterestCharge = (label: string | null | undefined) =>
  INTEREST_CHARGE_NAMES.some((n) => n.toLowerCase() === String(label ?? '').trim().toLowerCase());

/** ESTIMATE = expected, no bill yet · BILLED = bill received · PAID = bill paid. */
export const CHARGE_STATUSES = [
  { key: 'ESTIMATE', label: 'Estimate', help: 'Expected cost — no bill yet' },
  { key: 'BILLED', label: 'Bill received', help: 'The vendor’s bill is in' },
  { key: 'PAID', label: 'Paid', help: 'The bill has been paid' },
] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number]['key'];
export const CHARGE_STATUS_KEYS = CHARGE_STATUSES.map((s) => s.key) as [ChargeStatus, ...ChargeStatus[]];
export const chargeStatusLabel = (k: string | null | undefined) => CHARGE_STATUSES.find((s) => s.key === k)?.label ?? String(k ?? '');

const blank = (v: DecimalInput | null | undefined) => v == null || String(v).trim() === '';

export interface ChargeCostInput {
  /** Estimate = qty × rate. */
  planned: DecimalInput;
  /** The bill's taxable amount once known (blank = not billed yet → the estimate stands). */
  actual?: DecimalInput | null;
  /** GST on the bill. */
  gst?: DecimalInput | null;
  /** true = GST comes back as input tax credit, so it is not a cost. */
  gstClaimable?: boolean | null;
}

/** Amount before GST that the costing uses: the bill if known, else the estimate. */
export function chargeBase(c: ChargeCostInput): string {
  return round(blank(c.actual) ? c.planned : (c.actual as DecimalInput), 2);
}

/** What the charge costs the shipment: base, plus GST only when GST cannot be claimed back. */
export function chargeCost(c: ChargeCostInput): string {
  const base = chargeBase(c);
  if (c.gstClaimable !== false || blank(c.gst)) return base;
  return add([base, c.gst as DecimalInput], 2);
}
