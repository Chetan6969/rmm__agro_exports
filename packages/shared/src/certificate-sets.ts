/**
 * Certificate set: all the certificates of one commercial invoice in one place, printed as one PDF.
 *
 * Every value a certificate prints is a field. Most come from the invoice (and its OBL, the company,
 * the bank account) — "invoice" fields; the rest are typed once on the set — "extra" fields. The set keeps
 * one shared list of values, so a value typed (or changed) for one certificate fills every other
 * certificate that prints it. Each certificate's wording is a text with {{field}} boxes, editable per set.
 */

export type CertFieldType = 'text' | 'textarea' | 'date' | 'select';
export type CertFieldGroup = 'References' | 'Parties' | 'Shipment' | 'Goods' | 'LC & bank' | 'Annexure 1';

export interface CertField {
  key: string;
  label: string;
  type: CertFieldType;
  group: CertFieldGroup;
  /** invoice = worked out from the invoice / OBL / company / bank (can be changed); extra = typed on the set. */
  source: 'invoice' | 'extra';
  options?: string[];
  /** Value an extra field starts with. */
  default?: string;
  help?: string;
}

const f = (key: string, label: string, group: CertFieldGroup, source: 'invoice' | 'extra', type: CertFieldType = 'text', more: Partial<CertField> = {}): CertField => ({ key, label, group, source, type, ...more });

export const CERT_FIELDS: CertField[] = [
  // references
  f('invoice_no', 'Invoice no.', 'References', 'invoice'),
  f('invoice_date', 'Invoice date', 'References', 'invoice'),
  f('invoice_no_date', 'Invoice no. & date', 'References', 'invoice'),
  f('po_no', 'Buyer PO no.', 'References', 'invoice'),
  f('po_date', 'PO date', 'References', 'invoice'),
  f('po_no_date', 'PO no. & date', 'References', 'invoice'),
  f('bl_no', 'Bill of lading no.', 'References', 'invoice'),
  f('bl_date', 'BL date', 'References', 'invoice'),
  f('shipping_bill_no', 'Shipping bill no.', 'References', 'invoice'),
  f('shipping_bill_date', 'Shipping bill date', 'References', 'invoice'),
  f('port_code', 'Port code (shipping bill)', 'References', 'extra', 'text', { help: 'e.g. INMUN1 for Mundra' }),
  // parties
  f('exporter', 'Exporter / beneficiary (with address)', 'Parties', 'invoice', 'textarea'),
  f('exporter_name', 'Exporter name', 'Parties', 'invoice'),
  f('iec', 'IEC', 'Parties', 'invoice'),
  f('lei_code', 'LEI code', 'Parties', 'extra', 'text', { help: 'Needed for remittances above INR 50 crore' }),
  f('consignee', 'Consignee', 'Parties', 'invoice', 'textarea'),
  f('notify', 'Notify / applicant (with address)', 'Parties', 'invoice', 'textarea'),
  f('buyer', 'Buyer (with address)', 'Parties', 'invoice', 'textarea'),
  f('applicant_name', 'Applicant name', 'Parties', 'invoice'),
  f('buyer_consignee', 'Buyer / consignee (one line)', 'Parties', 'invoice', 'textarea'),
  f('country', 'Buyer country', 'Parties', 'invoice'),
  f('applicant_emails', "L/C applicant's email IDs", 'Parties', 'invoice', 'textarea', { help: 'From the OBL; type them if the OBL has none' }),
  // shipment
  f('vessel', 'Vessel name / voyage', 'Shipment', 'invoice'),
  f('port_loading', 'Port of loading', 'Shipment', 'invoice'),
  f('port_discharge', 'Port of discharge', 'Shipment', 'invoice'),
  f('place_delivery', 'Place of delivery', 'Shipment', 'invoice'),
  f('containers', 'Containers', 'Shipment', 'invoice', 'text', { help: 'e.g. 24X20 FEET CONTAINER' }),
  f('shipping_line', 'Shipping line', 'Shipment', 'invoice'),
  f('destination_agent', 'Agent at destination (name & address)', 'Shipment', 'invoice', 'textarea'),
  f('destination_agent_name', 'Agent at destination (name)', 'Shipment', 'invoice'),
  // goods
  f('brand', 'Brand / shipping mark', 'Goods', 'invoice'),
  f('product_name', 'Product (short)', 'Goods', 'invoice', 'text', { help: 'e.g. INDIAN BASMATI RICE' }),
  f('description', 'Description of goods', 'Goods', 'invoice', 'textarea'),
  f('packing', 'Packing', 'Goods', 'invoice', 'textarea'),
  f('total_bags', 'Total bags', 'Goods', 'invoice'),
  f('net_weight', 'Net weight', 'Goods', 'invoice'),
  f('gross_weight', 'Gross weight', 'Goods', 'invoice'),
  // LC & bank
  f('lc_no', 'LC no.', 'LC & bank', 'invoice'),
  f('lc_date', 'LC date', 'LC & bank', 'invoice'),
  f('lc_no_date', 'LC no. & date', 'LC & bank', 'invoice'),
  f('lc_amount', 'LC currency & amount', 'LC & bank', 'extra', 'text', { help: 'e.g. US DOLLAR USD 555,400.00' }),
  f('issuing_bank', 'LC issuing bank & country', 'LC & bank', 'extra', 'text', { help: 'e.g. AL INMA BANK, RIYADH SAUDI ARABIA' }),
  f('dispatch_address', 'Issuing bank — name & address for documents', 'LC & bank', 'extra', 'textarea', { help: 'Where the documents are sent; printed on the Annexure and the bill of exchange' }),
  f('drawee', 'Drawee (bill of exchange)', 'LC & bank', 'extra', 'textarea', { help: 'e.g. THE AL INMA BANK, (SNB) / RIYADH / SAUDI ARABIA' }),
  f('tenor', 'Tenor', 'LC & bank', 'extra', 'text', { default: 'AT SIGHT' }),
  f('boe_date', 'Bill of exchange date', 'LC & bank', 'extra', 'date'),
  f('currency', 'Currency', 'LC & bank', 'invoice'),
  f('currency_symbol', 'Currency sign', 'LC & bank', 'invoice'),
  f('invoice_amount', 'Invoice amount', 'LC & bank', 'invoice'),
  f('invoice_value', 'Invoice value (with currency)', 'LC & bank', 'invoice'),
  f('amount_words', 'Amount in words', 'LC & bank', 'invoice', 'textarea'),
  f('bank_name', 'Our bank', 'LC & bank', 'invoice'),
  f('bank_short', 'Our bank (short)', 'LC & bank', 'invoice'),
  f('bank_address', 'Our bank address', 'LC & bank', 'invoice', 'textarea'),
  f('account_no', 'Our account no.', 'LC & bank', 'invoice'),
  f('ifsc', 'IFSC', 'LC & bank', 'invoice'),
  f('swift', 'SWIFT', 'LC & bank', 'invoice'),
  // Annexure 1 (bank lodgement form)
  f('ann_lodgement', 'Type of lodgement', 'Annexure 1', 'extra', 'select', { options: ['Collection (URC 522 – Non LC)', 'Under LC', 'Purchase / Discount', 'Regularisation of Advance', 'Regularisation of Inward Remittance'], default: 'Under LC' }),
  f('ann_release', 'Release of documents', 'Annexure 1', 'extra', 'select', { options: ['Payment', 'On approval basis'], default: 'On approval basis' }),
  f('ann_scrutiny', 'With scrutiny', 'Annexure 1', 'extra', 'select', { options: ['No', 'Yes'], default: 'No' }),
  f('ann_dispatch', 'Direct dispatch', 'Annexure 1', 'extra', 'select', { options: ['Direct to Bank', 'Direct to Buyer'], default: 'Direct to Bank' }),
  f('ann_discrepant', 'Send discrepant docs on approval basis', 'Annexure 1', 'extra', 'select', { options: ['Yes', 'No'], default: 'Yes' }),
  f('ann_docs', 'Documents submitted (document | originals | copies, one per line)', 'Annexure 1', 'extra', 'textarea', {
    default: 'Draft | | \nCommercial Invoice | 1 | 3\nBill of Lading / Airway Bill | 1 | \nInsurance Policy | | \nCertificate of origin | 1 | \nPacking List | 1 | 3\nShipping Bill/EDF | 1 | \nInspection Certificate | 1 | \nOthers | | ',
  }),
  f('ann_adjust_pc', 'Adjust packing credit', 'Annexure 1', 'extra', 'select', { options: ['', 'Yes', 'No'], default: '' }),
  f('ann_epc_ref', 'Export packing credit (EPC) ref no.', 'Annexure 1', 'extra'),
  f('ann_firc', 'Adjust against FIR/FIRC', 'Annexure 1', 'extra'),
  f('ann_charges_from', 'Charges to be recovered from', 'Annexure 1', 'extra', 'select', { options: ['Exporter', 'Buyer'], default: 'Exporter' }),
  f('ann_interest', 'Interest to be collected', 'Annexure 1', 'extra', 'select', { options: ['', 'Yes', 'No'], default: '' }),
  f('ann_interest_rate', 'Interest rate & period', 'Annexure 1', 'extra'),
  f('ann_delay', 'Delay in submission', 'Annexure 1', 'extra', 'select', { options: ['', 'Yes', 'No'], default: '' }),
  f('ann_delay_reason', 'Reason for delay', 'Annexure 1', 'extra'),
  f('ann_protest', 'Protest instructions', 'Annexure 1', 'extra', 'select', { options: ['', 'Protest', 'Do not protest'], default: '' }),
  f('ann_tp_buyer', 'Third party — name & address of buyer', 'Annexure 1', 'extra'),
  f('ann_tp_remitter', 'Third party — name & country of the remitter', 'Annexure 1', 'extra'),
  f('ann_tp_reason', 'Third party — reason for the payment', 'Annexure 1', 'extra'),
  f('ann_date', 'Annexure date', 'Annexure 1', 'extra', 'date'),
];

export const CERT_FIELD_MAP: Record<string, CertField> = Object.fromEntries(CERT_FIELDS.map((x) => [x.key, x]));

export type CertLayout = 'beneficiary' | 'advice' | 'email' | 'weight' | 'annexure' | 'boe';

export interface CertSection {
  key: string;
  /** Name in the list of sections. */
  name: string;
  /** Title printed at the top of the page. */
  title: string;
  layout: CertLayout;
  /** pdf = goes into the one combined PDF; word = downloaded as its own editable Word (.docx) file. */
  output: 'pdf' | 'word';
  /** Standard wording ({{field}} boxes); empty for the fixed-layout pages. */
  body: string;
  /** Fields the page prints (its "uses"). */
  uses: string[];
}

const BENEFICIARY = ['exporter', 'consignee', 'notify', 'bl_no', 'vessel', 'port_loading', 'port_discharge', 'place_delivery', 'description', 'packing', 'net_weight', 'gross_weight', 'lc_no_date'];
const EMAIL = ['lc_no_date', 'bl_no', 'vessel', 'destination_agent_name', 'port_loading', 'port_discharge', 'place_delivery', 'packing', 'invoice_value', 'net_weight', 'gross_weight', 'applicant_emails'];

export const CERT_SECTIONS: CertSection[] = [
  {
    key: 'inner_bags',
    name: '2% inner bags free',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CERTIFY THAT 2% OF INNER PACKAGES/ BAGS HAVE BEEN SHIPPED ALONG WITH CARGO FREE OF CHARGES.',
    uses: BENEFICIARY,
  },
  {
    key: 'container_inspected',
    name: 'Empty & fully loaded container',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CONFIRM THAT EACH EMPTY AND FULLY LOADED FOOD GRADE CONTAINER WAS INSPECTED AND FOUND FREE OF DAMAGE/ DENTS AND HOLES.',
    uses: BENEFICIARY,
  },
  {
    key: 'health_30_days',
    name: 'Health certificate within 30 days',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CERTIFY THAT ORIGINAL HEALTH CERTIFICATE ISSUED BY COMPETENT AUTHORITY WILL BE SENT DIRECTLY TO L/C APPLICANT VIA COURIER WITHIN 30 DAYS FROM DATE OF BILL OF LADING.',
    uses: BENEFICIARY,
  },
  {
    key: 'label_arabic',
    name: 'Label in Arabic & English (GMO free)',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CERTIFY THAT EACH PACKAGE BEAR AN UNDETACHABLE LABEL IN ARABIC AND ENGLISH STATING “PRODUCT FREE FROM SUBSTANCES GENETICALLY MODIFIED” AS PER SPECIMEN PROVIDED BY L/C APPLICANT TO BENEFICIARY.',
    uses: BENEFICIARY,
  },
  {
    key: 'label_inside',
    name: 'Applicant label & packing list inside container',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CERTIFY THAT A LABEL WITH THE NAME AND FAX NUMBER, CABLE ADDRESS AND TELEX OF THE APPLICANT ALONG WITH COPY OF PACKING LIST (S) OF CONTENTS HAS BEEN AFFIXED TO THE INSIDE OF EACH CONTAINER.',
    uses: BENEFICIARY,
  },
  {
    key: 'rice_specification',
    name: 'Specification of rice',
    title: 'BENEFICIARY CERTIFICATE',
    layout: 'beneficiary',
    output: 'pdf',
    body: 'WE CERTIFY THAT THE SPECIFICATION OF RICE AND PRINTING ON EACH BAG IS AS PER PURCHASE ORDER NO. {{po_no}} AND AGREEMENT BETWEEN APPLICANT AND BENEFICIARY, NET WEIGHT, YEAR OF PRODUCTION AND NAME OF IMPORTER (L/C APPLICANT) ARE CLEARLY INDICATED ON EACH BAG.',
    uses: [...BENEFICIARY, 'po_no'],
  },
  {
    key: 'shipment_advice',
    name: 'Shipment advice',
    title: 'SHIPMENT ADVICE',
    layout: 'advice',
    output: 'pdf',
    body: 'We hereby furnish you the shipment details of {{containers}} CONTAINING {{net_weight}} {{brand}} {{product_name}}.',
    uses: ['notify', 'containers', 'net_weight', 'brand', 'product_name', 'lc_no_date', 'consignee', 'description', 'packing', 'total_bags', 'vessel', 'destination_agent', 'shipping_line', 'port_loading', 'port_discharge', 'place_delivery', 'bl_no', 'gross_weight', 'invoice_value'],
  },
  {
    key: 'email_report_1',
    name: 'Original email transmission report (46A:11)',
    title: 'ORIGINAL EMAIL TRANSMISSION REPORT',
    layout: 'email',
    output: 'pdf',
    body: "AS PER 46A: 11 ORIGINAL EMAIL CONFIRMATION EVIDENCING COPIES OF COMMERCIAL INVOICE, CERTIFICATE OF ORIGIN AND BILL OF LADING HAVE BEEN EMAILED TO L/C APPLICANT'S EMAIL ID: {{applicant_emails}} WITHIN 3 DAYS FROM DATE OF BILL OF LADING.",
    uses: EMAIL,
  },
  {
    key: 'email_report_2',
    name: 'Original email transmission report (46A:10)',
    title: 'ORIGINAL EMAIL TRANSMISSION REPORT',
    layout: 'email',
    output: 'pdf',
    body: 'AS PER 46A: 10 IT IS HEREBY CERTIFIED THAT DETAILS OF SHIPMENT CONTAINING NAME OF VESSEL AND HER AGENT AT THE DESTINATION PORT, BILL OF LADING NUMBER AND DATE, TOTAL NUMBER OF BAGS, TOTAL INVOICE VALUE, TOTAL METRIC TONS, GROSS/NET WEIGHT AND LETTER OF CREDIT NUMBER HAVE BEEN EMAILED TO L/C APPLICANT EMAIL ID: {{applicant_emails}} AND ORIGINAL EMAIL HAS BEEN PRESENTED WITH THE SHIPPING DOCUMENTS FOR NEGOTIATION.',
    uses: EMAIL,
  },
  {
    key: 'weight',
    name: 'Certificate of weight',
    title: 'CERTIFICATE OF WEIGHT',
    layout: 'weight',
    output: 'pdf',
    body: 'WE CERTIFY THAT ABOVE STATED DETAILS ARE TRUE TO OUR KNOWLEDGE.',
    uses: ['consignee', 'buyer', 'notify', 'net_weight', 'gross_weight', 'invoice_no_date', 'po_no_date', 'bl_no', 'lc_no_date', 'description', 'packing', 'total_bags'],
  },
  {
    key: 'annexure_1',
    name: 'Annexure 1 — bank lodgement',
    title: 'ANNEXURE 1',
    layout: 'annexure',
    output: 'word',
    body: '',
    uses: [
      'dispatch_address', 'exporter_name', 'iec', 'lei_code', 'buyer_consignee', 'country', 'currency', 'invoice_amount', 'tenor', 'lc_no', 'lc_date', 'issuing_bank', 'lc_amount', 'invoice_no',
      'shipping_bill_no', 'shipping_bill_date', 'port_code', 'account_no', 'bank_short',
      'ann_lodgement', 'ann_release', 'ann_scrutiny', 'ann_dispatch', 'ann_discrepant', 'ann_docs', 'ann_adjust_pc', 'ann_epc_ref', 'ann_firc', 'ann_charges_from', 'ann_interest', 'ann_interest_rate',
      'ann_delay', 'ann_delay_reason', 'ann_protest', 'ann_tp_buyer', 'ann_tp_remitter', 'ann_tp_reason', 'ann_date',
    ],
  },
  {
    key: 'bill_of_exchange',
    name: 'Bill of exchange',
    title: 'BILL OF EXCHANGE',
    layout: 'boe',
    output: 'word',
    body:
      'PLEASE PAY {{currency_symbol}} {{invoice_amount}} (IN WORDS) {{amount_words}}, {{tenor}}, THE FIRST/SECOND OF EXCHANGE (SECOND/FIRST OF THE SAME TENOR AND DATE BEING UNPAID) TO THE ORDER OF {{bank_name}}, ADDRESS : {{bank_address}}, A/C NO. {{account_no}}, IFSC CODE {{ifsc}}, SWIFT CODE: {{swift}} FOR {{currency_symbol}} {{invoice_amount}}, VIDE OUR INVOICE NO. {{invoice_no}} DATED : {{invoice_date}} PERTAINING TO SHIPMENT OF {{net_weight}} {{product_name}} SHIPPED VIDE BILL OF LADING NO:- {{bl_no}}',
    uses: ['lc_no', 'lc_date', 'dispatch_address', 'currency_symbol', 'invoice_amount', 'invoice_no', 'boe_date', 'amount_words', 'tenor', 'bank_name', 'bank_address', 'account_no', 'ifsc', 'swift', 'invoice_date', 'net_weight', 'product_name', 'bl_no', 'drawee'],
  },
];

export const CERT_SECTION_MAP: Record<string, CertSection> = Object.fromEntries(CERT_SECTIONS.map((s) => [s.key, s]));

/** One section's own settings on a set. */
export interface CertSectionState {
  included: boolean;
  /** Date printed on the page (blank = the set's date). */
  date?: string | null;
  /** Wording changed for this set (blank = the standard wording). */
  body?: string | null;
  /** Print the signature on this certificate (default false — unsigned; set true to print the signature & seal). */
  signature?: boolean;
}

/** {{field}} boxes in a wording, with their values (unknown boxes are left as they are). */
export const fillCert = (text: string, values: Record<string, string>) => text.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (m, k: string) => (k in values ? values[k] : m));

/**
 * Lines made of two fields ("LC NO. X DATE : D"): they are always built from their parts, so the LC number
 * typed once (on any certificate) prints everywhere — in the combined line and on its own.
 */
export const CERT_COMPOSITES: Record<string, { parts: [string, string]; make: (no: string, date: string) => string }> = {
  lc_no_date: { parts: ['lc_no', 'lc_date'], make: (no, date) => (no ? `LC NO. ${no}${date ? ` DATE : ${date}` : ''}` : '') },
  po_no_date: { parts: ['po_no', 'po_date'], make: (no, date) => [no, date ? `DATE- ${date}` : ''].filter(Boolean).join(' ') },
  invoice_no_date: { parts: ['invoice_no', 'invoice_date'], make: (no, date) => (no ? `${no}${date ? ` DATE : ${date}` : ''}` : '') },
};

/** Fields a section prints, as they are filled in: its own list plus the {{boxes}} of its wording; combined lines as their parts. */
export function certSectionFields(section: CertSection, body?: string | null): string[] {
  const inBody = [...(body ?? section.body).matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)].map((m) => m[1]);
  const keys = [...section.uses, ...inBody].flatMap((k) => CERT_COMPOSITES[k]?.parts ?? [k]);
  return [...new Set(keys)].filter((k) => k in CERT_FIELD_MAP);
}

/** Starting values of the extra fields (the rest come from the invoice). */
export const certExtraDefaults = (): Record<string, string> => Object.fromEntries(CERT_FIELDS.filter((x) => x.source === 'extra' && x.default !== undefined).map((x) => [x.key, x.default!]));

/** "Draft | 1 | 3" lines of the Annexure's document list. */
export function parseAnnexureDocs(text: string): { name: string; originals: string; copies: string }[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.split('|').map((x) => x.trim()))
    .filter((p) => p[0])
    .map((p) => ({ name: p[0], originals: p[1] ?? '', copies: p[2] ?? '' }));
}
