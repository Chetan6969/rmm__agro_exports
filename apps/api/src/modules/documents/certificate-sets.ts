/**
 * Certificate sets: every certificate of one commercial invoice, filled from the invoice (its OBL, the
 * company, the bank account) plus the values typed once on the set, printed as ONE PDF in the formats
 * the export team uses — with the invoice's logo header and company footer.
 *
 *  GET    /certificate-sets                 list (search by invoice / buyer)
 *  POST   /certificate-sets                 open the set of an invoice (made on first use)
 *  GET    /certificate-sets/:id             the set, what the invoice gives, and the values used
 *  PUT    /certificate-sets/:id             date, typed values, each section's settings
 *  DELETE /certificate-sets/:id             to the recycle bin
 *  GET    /certificate-sets/:id/pdf         all printed sections in one PDF (?only=<section> for one)
 */
import {
  businessDate,
  CERT_COMPOSITES,
  CERT_FIELD_MAP,
  CERT_SECTION_MAP,
  CERT_SECTIONS,
  certExtraDefaults,
  fillCert,
  integerToWords,
  isBreakBulk,
  parseAnnexureDocs,
  round,
  type CertSection,
  type CertSectionState,
} from '@rmm/shared';
import { and, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { inTenantTx, requireCompany, requireCtx, requirePerm, type RequestContext } from '../../core/context.js';
import { conflict, notFound } from '../../core/errors.js';
import type { Tx } from '../../db/client.js';
import { certificateSets, docTables, masterTables } from '../../db/schema/index.js';
import { annexureDocx, billOfExchangeDocx } from './certificate-word.js';
import { getDocument } from './documents.service.js';
import { BOTTOM, DARK, GRAY, LEFT, loadPrintData, MIDX, productTexts, renderSections, RIGHT, RULE, str, type Party, type PrintData, type Writer } from './pdf.js';

type Row = Record<string, unknown>;
const MODULE = 'sales.certificates';

// ------------------------------------------------------------------ values from the invoice
const ymd = /^(\d{4})-(\d{2})-(\d{2})/;
/** "2026-10-06" → "06-10-2026". */
export const dmyDash = (v: unknown) => {
  const m = ymd.exec(str(v));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : str(v);
};
/** Upper case, with runs of spaces inside a line made one ("AL WALIMAH  BRAND" → "AL WALIMAH BRAND"). */
const up = (v: unknown) => str(v).toUpperCase().replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim();
const partyText = (p: Party | null) => (p ? [p.name, ...p.lines].filter((x) => x.trim()).join('\n') : '');
/** 555281.62 → "5,55,281.62" (as the bank papers write it). */
const indian = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MAJOR: Record<string, [string, string]> = { USD: ['DOLLARS', 'CENTS'], EUR: ['EUROS', 'CENTS'], GBP: ['POUNDS', 'PENCE'], INR: ['RUPEES', 'PAISE'], AED: ['DIRHAMS', 'FILS'], SAR: ['RIYALS', 'HALALAS'] };
/** "FIVE HUNDRED FIFTY-FIVE THOUSAND TWO HUNDRED EIGHTY-ONE DOLLARS AND SIXTY-TWO CENTS ONLY". */
function wordsOf(amount: string, code: string): string {
  const [i, f = '00'] = round(amount || '0', 2).replace('-', '').split('.');
  const [major, minor] = MAJOR[code] ?? [code, 'CENTS'];
  const whole = `${integerToWords(BigInt(i))} ${major}`;
  return `${Number(f) > 0 ? `${whole} AND ${integerToWords(BigInt(f))} ${minor}` : whole} ONLY`.toUpperCase();
}

interface Source {
  data: PrintData;
  derived: Record<string, string>;
  invoice: { id: string; number: string; date: string; buyer: string | null };
}

/** Everything the invoice (its OBL, the company and the bank account) gives the certificates. */
export async function certificateSource(tx: Tx, ctx: RequestContext, invoiceId: string): Promise<Source> {
  const data = await loadPrintData(tx, ctx, 'commercialInvoices', invoiceId);
  const ci = data.doc;
  const ob = docTables.oceanBills.header;
  const [oblRow] = await tx.select({ id: ob.id }).from(ob).where(and(eq(ob.commercialInvoiceId, invoiceId), isNull(ob.deletedAt))).orderBy(desc(ob.createdAt)).limit(1);
  const obl = (oblRow ? await getDocument(tx, ctx, 'oceanBills', oblRow.id as string, 'view').catch(() => null) : null) as Row | null;
  // the order (proforma invoice) behind this invoice: its LC details flow to every certificate of the order.
  // Linked by proforma_invoice_id when set; otherwise matched by the buyer's PO reference the invoice carries,
  // so invoices created standalone (not from the order) still inherit the order's LC bank details.
  const pih = docTables.proformaInvoices.header;
  const orderCols = { lcNumber: pih.lcNumber, lcDate: pih.lcDate, lcIssuingBank: pih.lcIssuingBank, lcIssuingBankAddress: pih.lcIssuingBankAddress, lcDrawee: pih.lcDrawee, buyerPoRef: pih.buyerPoRef, poDate: pih.poDate };
  const piId = str(ci.proformaInvoiceId);
  const poRef = str(ci.buyerPoRef).trim();
  // the tenant transaction is already RLS-scoped to this company, so the PO-ref match stays within it
  const orderWhere = piId
    ? and(eq(pih.id, piId), isNull(pih.deletedAt))
    : poRef
      ? and(eq(sql`upper(replace(${pih.buyerPoRef}, ' ', ''))`, poRef.replace(/\s+/g, '').toUpperCase()), isNull(pih.deletedAt))
      : null;
  const [ord] = (orderWhere ? ((await tx.select(orderCols).from(pih).where(orderWhere).orderBy(desc(pih.createdAt)).limit(1)) as Row[]) : []) as [Row?];
  const order = ord ?? {};
  const texts = await productTexts(tx, ci.lines);
  const c = data.company;
  const lines = ci.lines;
  const first = lines[0] ?? {};
  const brand = up(obl?.brand) || up(first.brand) || up(ci.brand);
  const productName = up(first.productIdLabel ?? first.productIdText);
  // description: brand, then each product's text (master "description on documents", else its name), crop year
  const seen = new Set<string>();
  const descParts: string[] = [];
  for (const l of lines) {
    const key = str(l.productId ?? l.productIdText);
    if (seen.has(key)) continue;
    seen.add(key);
    descParts.push(up(texts.get(str(l.productId)) ?? l.productIdLabel ?? l.productIdText));
    if (str(l.cropYear).trim()) descParts.push(`CROP YEAR : ${up(l.cropYear)}`);
  }
  const description = up(obl?.goodsDescription) || [brand, ...descParts].filter(Boolean).join('\n');
  // packing: one numbered line per packing with its bags
  const packLines = lines
    .filter((l) => Number(l.noOfBags) > 0 || str(l.packingTypeIdLabel ?? l.packingText ?? l.packingTypeIdText).trim())
    .map((l) => `${up(l.packingTypeIdLabel ?? l.packingText ?? l.packingTypeIdText)}${Number(l.noOfBags) > 0 ? ` (${Number(l.noOfBags).toLocaleString('en-IN')} BAGS)` : ''}`);
  const packing = up(obl?.packing) || (packLines.length > 1 ? packLines.map((p, i) => `${i + 1}. ${p}`).join('\n') : (packLines[0] ?? ''));
  const totalBags = Number(obl?.totalBags ?? ci.totalBags ?? 0);
  const net = str(obl?.netWeightMt) || str(ci.totalQuantityMt);
  const gross = str(obl?.grossWeightMt) || str(ci.totalGrossWtMt);
  const code = data.currency.code || 'USD';
  const total = str(ci.invoiceTotal) || '0';
  const lcNo = str(obl?.lcNumber) || str(ci.lcNumber) || str(order.lcNumber);
  const lcDate = dmyDash(obl?.lcDate ?? ci.lcDate ?? order.lcDate);
  const port = (p: unknown, country: unknown) => [up(p), up(country)].filter(Boolean).join(', ');
  const pol = port(obl?.portOfLoadingIdLabel ?? ci.portOfLoadingIdLabel ?? ci.portOfLoadingIdText, ci.originCountryIdLabel);
  const pod = port(obl?.portOfDischargeIdLabel ?? ci.portOfDischargeIdLabel ?? ci.portOfDischargeIdText, ci.destinationCountryIdLabel);
  const containers = isBreakBulk(ci) ? 'BREAK BULK' : Number(ci.noOfContainers) > 0 ? `${Number(ci.noOfContainers)}X${/40/.test(str(ci.containerSize)) ? 40 : 20} FEET CONTAINER` : '';
  const agentName = up(obl?.destinationAgentIdLabel ?? obl?.destinationAgentIdText);
  const bank = data.bank ?? {};
  const bankName = up(bank.bankName);
  const blNo = str(obl?.blNumber) || str(ci.blNumber);
  const applicant = data.parties.notify ?? data.parties.buyer;
  const derived: Record<string, string> = {
    invoice_no: str(ci.documentNumber),
    invoice_date: dmyDash(ci.documentDate),
    invoice_no_date: `${str(ci.documentNumber)} DATE : ${dmyDash(ci.documentDate)}`,
    po_no: str(ci.buyerPoRef) || str(order.buyerPoRef),
    po_date: dmyDash(ci.poDate ?? order.poDate),
    po_no_date: [str(ci.buyerPoRef) || str(order.buyerPoRef), (ci.poDate ?? order.poDate) ? `DATE- ${dmyDash(ci.poDate ?? order.poDate)}` : ''].filter(Boolean).join(' '),
    bl_no: blNo,
    bl_date: dmyDash(obl?.blDate ?? ci.blDate),
    shipping_bill_no: str(obl?.shippingBillNumber) || str(ci.shippingBillNumber),
    shipping_bill_date: dmyDash(obl?.shippingBillDate ?? ci.shippingBillDate),
    exporter: [up(c.legalName || c.name), ...data.companyLines.map(up), c.phone ? `TEL: ${str(c.phone)}` : ''].filter(Boolean).join('\n'),
    exporter_name: up(c.legalName || c.name),
    iec: str(c.iec),
    consignee: up(partyText(data.parties.consignee ?? data.parties.buyer)),
    notify: up(partyText(applicant)),
    buyer: up(partyText(data.parties.buyer)),
    applicant_name: up(applicant?.name),
    buyer_consignee: [up(data.parties.buyer?.name), up(data.parties.consignee?.name)].filter(Boolean).join(' / '),
    country: up(ci.destinationCountryIdLabel ?? ci.destinationCountryIdText),
    applicant_emails: up(obl?.lcApplicantEmails),
    vessel: up([obl?.vesselName ?? ci.vesselFlightName, obl?.voyageNo ?? ci.voyageNumber].map(str).filter((x) => x.trim()).join(' ')),
    port_loading: pol,
    port_discharge: pod,
    place_delivery: up(obl?.placeOfDelivery) || up(obl?.finalDestination) || pod,
    containers,
    shipping_line: up(obl?.shippingLineIdLabel ?? obl?.shippingLineIdText ?? ci.shippingLineIdLabel ?? ci.shippingLineIdText),
    destination_agent: [agentName, up(obl?.destinationAgentAddress)].filter(Boolean).join('\n'),
    destination_agent_name: agentName,
    brand,
    product_name: productName,
    description,
    packing,
    total_bags: totalBags ? `TOTAL ${totalBags.toLocaleString('en-IN')} BAGS ONLY` : '',
    net_weight: net ? `${round(net, 3)} MTS` : '',
    gross_weight: gross ? `${round(gross, 3)} MTS` : '',
    lc_no: lcNo,
    lc_date: lcDate,
    lc_no_date: lcNo ? `LC NO. ${lcNo}${lcDate ? ` DATE : ${lcDate}` : ''}` : '',
    // LC bank details captured once on the order, flowing to every certificate (set fields still override)
    issuing_bank: up(order.lcIssuingBank),
    dispatch_address: up(order.lcIssuingBankAddress) || up(order.lcIssuingBank),
    drawee: up(order.lcDrawee),
    currency: code,
    currency_symbol: code === 'USD' ? 'US$' : code,
    invoice_amount: indian(Number(total)),
    invoice_value: `${code} ${round(total, 2)}/-`,
    amount_words: wordsOf(total, code),
    bank_name: bankName,
    bank_short: up(str(bank.bankName).split(',')[0]),
    bank_address: up(bank.bankAddress) || up(bank.branch),
    account_no: str(bank.accountNumber),
    ifsc: up(bank.ifsc),
    swift: up(bank.swiftCode),
  };
  return { data, derived, invoice: { id: invoiceId, number: str(ci.documentNumber), date: str(ci.documentDate), buyer: data.parties.buyer?.name ?? null } };
}

/** The values the pages print: what the invoice gives, the extra fields' defaults, then what was typed on the set. */
export function certValues(derived: Record<string, string>, set: { setDate: string; fields: Record<string, string> }): Record<string, string> {
  const out: Record<string, string> = { ...derived, ...certExtraDefaults(), boe_date: set.setDate, ann_date: set.setDate };
  for (const [k, v] of Object.entries(set.fields ?? {})) if (typeof v === 'string' && v.trim() !== '') out[k] = v;
  // dates typed on the set are printed as DD-MM-YYYY
  for (const [k, def] of Object.entries(CERT_FIELD_MAP)) if (def.type === 'date' && out[k]) out[k] = dmyDash(out[k]);
  // combined lines ("LC NO. X DATE : D") from their parts, so a number typed once prints everywhere
  for (const [k, c] of Object.entries(CERT_COMPOSITES)) out[k] = c.make(out[c.parts[0]] ?? '', out[c.parts[1]] ?? '');
  return out;
}

/** A section's settings; a section never touched is printed. */
const sectionState = (sections: Record<string, CertSectionState>, key: string): CertSectionState => {
  const s = sections?.[key];
  return { ...s, included: s?.included ?? true };
};

// ------------------------------------------------------------------ pages
/** "LABEL  :  value" rows; values may run over several lines. Returns the y below the last row. */
function rows(w: Writer, items: [string, string][], y: number, labelW = 150, size = 9.2): number {
  const { pdf } = w;
  let ry = y;
  for (const [k, v] of items) {
    const valueW = RIGHT - LEFT - labelW - 14;
    const text = v.trim() ? v : '-';
    const h = Math.max(pdf.font('Helvetica-Bold').fontSize(size).heightOfString(k, { width: labelW }), pdf.font('Helvetica').fontSize(size).heightOfString(text, { width: valueW, lineGap: 1 }));
    if (ry + h > BOTTOM - 10) {
      w.y = ry;
      w.ensure(h + 20);
      ry = w.y;
    }
    pdf.font('Helvetica-Bold').fontSize(size).fillColor(DARK).text(k, LEFT, ry, { width: labelW });
    pdf.font('Helvetica-Bold').fontSize(size).text(':', LEFT + labelW + 2, ry, { width: 8 });
    pdf.font('Helvetica').fontSize(size).fillColor(DARK).text(text, LEFT + labelW + 14, ry, { width: valueW, lineGap: 1 });
    ry += h + 5;
  }
  return ry;
}

function dated(w: Writer, date: string) {
  w.pdf.font('Helvetica-Bold').fontSize(9.5).fillColor(DARK).text(`DATED: ${date}`, LEFT, w.y, { width: RIGHT - LEFT, align: 'right' });
  w.y = w.pdf.y + 10;
}

function bodyText(w: Writer, text: string, size = 10) {
  if (!text.trim()) return;
  w.ensure(60);
  w.pdf.font('Helvetica-Bold').fontSize(size).fillColor(DARK).text(text, LEFT, w.y, { width: RIGHT - LEFT, lineGap: 3, align: 'justify' });
  w.y = w.pdf.y + 14;
}

function sign(w: Writer) {
  w.ensure(110);
  // the signature block sits on the right, against the right margin (every certificate, every company)
  w.y = w.signature(RIGHT - 230, 230, w.y + 4) + 6;
}

function beneficiary(w: Writer, v: Record<string, string>, body: string, date: string) {
  dated(w, date);
  w.y = rows(
    w,
    [
      ['EXPORTER / BENEFICIARY', v.exporter],
      ['CONSIGNEE', v.consignee],
      ['NOTIFY / APPLICANT', v.notify],
      ['BILL OF LADING NO.', v.bl_no],
      ['VESSEL NAME', v.vessel],
      ['PORT OF LOADING', v.port_loading],
      ['PORT OF DISCHARGE', v.port_discharge],
      ['PLACE OF DELIVERY', v.place_delivery],
      ['DESCRIPTION OF GOODS', v.description],
      ['PACKING', v.packing],
      ['NET WEIGHT', v.net_weight],
      ['GROSS WEIGHT', v.gross_weight],
      ['L/C NUMBER', v.lc_no_date],
    ],
    w.y,
  ) + 8;
  bodyText(w, body);
  sign(w);
}

function advice(w: Writer, v: Record<string, string>, body: string, date: string) {
  const { pdf } = w;
  const top = w.y;
  pdf.font('Helvetica-Bold').fontSize(9.5).fillColor(DARK).text('TO,', LEFT, top);
  pdf.font('Helvetica').fontSize(9.2).text(v.notify || '-', LEFT, pdf.y + 2, { width: MIDX - LEFT, lineGap: 1 });
  const left = pdf.y;
  pdf.font('Helvetica-Bold').fontSize(9.5).text(`DATED: ${date}`, MIDX, top, { width: RIGHT - MIDX, align: 'right' });
  w.y = Math.max(left, pdf.y) + 10;
  pdf.font('Helvetica').fontSize(9.5).text('Dear Sir/ Madam,', LEFT, w.y);
  w.y = pdf.y + 6;
  pdf.font('Helvetica').fontSize(9.5).text(body, LEFT, w.y, { width: RIGHT - LEFT, lineGap: 2 });
  w.y = pdf.y + 8;
  w.y = rows(
    w,
    [
      ['REF. LC NO.', v.lc_no_date],
      ['CONSIGNEE', v.consignee],
      ['NOTIFY PARTY', v.notify],
      ['DESCRIPTION OF GOODS', v.description],
      ['SHIPPING MARK', v.brand],
      ['PACKING', v.packing],
      ['NUMBER OF BAGS', v.total_bags],
      ['NAME OF VESSEL', v.vessel],
      ['DESTINATION AGENT', v.destination_agent],
      ['SHIPPING LINE', v.shipping_line],
      ['PORT OF LOADING', v.port_loading],
      ['PORT OF DISCHARGE', v.port_discharge],
      ['PLACE OF DELIVERY', v.place_delivery],
      ['BILL OF LADING NO.', v.bl_no],
      ['NET WEIGHT', v.net_weight],
      ['GROSS WEIGHT', v.gross_weight],
      ['INVOICE VALUE', v.invoice_value],
    ],
    w.y,
    140,
    8.8,
  ) + 6;
  // closing lines on the left, the signature beside them (keeps the advice on one page)
  w.ensure(110);
  const top2 = w.y;
  pdf.font('Helvetica').fontSize(9.5).fillColor(DARK).text('Kindly find above details in order and acknowledge the receipt of the same.\nThanking you,\nYours faithfully,', LEFT, top2, { width: MIDX - LEFT - 10, lineGap: 2 });
  const left2 = pdf.y;
  w.y = Math.max(w.signature(MIDX, RIGHT - MIDX, top2), left2) + 6;
}

function email(w: Writer, v: Record<string, string>, body: string, date: string) {
  dated(w, date);
  w.y = rows(
    w,
    [
      ['LETTER OF CREDIT NUMBER', v.lc_no_date],
      ['BILL OF LADING NUMBER', v.bl_no],
      ['VESSEL NAME', v.vessel],
      ['AGENT AT THE DESTINATION', v.destination_agent_name],
      ['PORT OF LOADING', v.port_loading],
      ['PORT OF DISCHARGE', v.port_discharge],
      ['PLACE OF DELIVERY', v.place_delivery],
      ['PACKING', v.packing],
      ['TOTAL INVOICE VALUE', v.invoice_value],
      ['TOTAL METRIC TONS', v.net_weight],
      ['NET WEIGHT', v.net_weight],
      ['GROSS WEIGHT', v.gross_weight],
    ],
    w.y,
    170,
  ) + 10;
  bodyText(w, body, 9.8);
  sign(w);
}

function weight(w: Writer, v: Record<string, string>, body: string, date: string) {
  const { pdf } = w;
  dated(w, date);
  const half = (RIGHT - LEFT) / 2 - 10;
  const top = w.y;
  const block = (title: string, text: string, x: number, y: number) => {
    pdf.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text(title, x, y, { width: half });
    pdf.font('Helvetica').fontSize(9).text(text || '-', x, pdf.y + 1, { width: half, lineGap: 1 });
    return pdf.y;
  };
  const l = block('CONSIGNEE:', v.consignee, LEFT, top);
  let r = block('BUYER (IF OTHER THAN CONSIGNEE):', v.buyer, LEFT + half + 20, top);
  r = block('NOTIFY PARTY:', v.notify, LEFT + half + 20, r + 6);
  w.y = Math.max(l, r) + 10;
  pdf.moveTo(LEFT, w.y).lineTo(RIGHT, w.y).lineWidth(0.6).stroke(RULE);
  w.y += 6;
  w.y = rows(
    w,
    [
      ['NET WT.', v.net_weight],
      ['GROSS WT.', v.gross_weight],
      ['INVOICE NO.', v.invoice_no_date],
      ['PO. NO.', v.po_no_date],
      ['BL NO.', v.bl_no],
      ['LC NO.', v.lc_no_date],
    ],
    w.y,
    110,
  ) + 4;
  pdf.moveTo(LEFT, w.y).lineTo(RIGHT, w.y).lineWidth(0.6).stroke(RULE);
  w.y += 6;
  pdf.font('Helvetica-Bold').fontSize(9.5).fillColor(DARK).text('PACKING & DESCRIPTION', LEFT, w.y);
  pdf.font('Helvetica-Bold').fontSize(9.5).text(v.net_weight, LEFT, w.y, { width: RIGHT - LEFT, align: 'right' });
  w.y = pdf.y + 4;
  pdf.font('Helvetica').fontSize(9.2).text([v.description, v.packing].filter((x) => x.trim()).join('\n'), LEFT, w.y, { width: RIGHT - LEFT - 110, lineGap: 1 });
  w.y = pdf.y + 12;
  w.y = rows(
    w,
    [
      ['WE CERTIFY THAT THE NET WT. OF RICE IS', v.net_weight],
      ['AND GROSS WT. IS', v.gross_weight],
      ['TOTAL BAGS', v.total_bags],
    ],
    w.y,
    230,
  ) + 6;
  bodyText(w, body);
  sign(w);
}

// ---- Annexure 1: a bank form with ticks and tables
function box(pdf: PDFKit.PDFDocument, x: number, y: number, on: boolean) {
  pdf.rect(x, y + 1, 7.5, 7.5).lineWidth(0.7).stroke(DARK);
  if (on) pdf.moveTo(x + 1.5, y + 5).lineTo(x + 3.4, y + 7.3).lineTo(x + 6.6, y + 2.2).lineWidth(1.1).stroke(DARK);
}
type TickCell = { ticks: { label: string; on: boolean }[] };
type Cell = string | TickCell;
const tick = (options: string[], value: string): TickCell => ({ ticks: options.map((o) => ({ label: o, on: o.toLowerCase() === value.trim().toLowerCase() })) });

/** A bordered table; the first row is a bold header when `head` is set. */
function grid(w: Writer, widths: number[], body: Cell[][], opts: { head?: boolean; size?: number } = {}) {
  const { pdf } = w;
  const size = opts.size ?? 8.4;
  const pad = 3;
  const cellH = (c: Cell, width: number, bold: boolean) =>
    typeof c === 'string' ? pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).heightOfString(c || ' ', { width: width - pad * 2 }) : c.ticks.length * (size + 4);
  body.forEach((row, ri) => {
    const bold = !!opts.head && ri === 0;
    const h = Math.max(...row.map((c, ci) => cellH(c, widths[ci], bold))) + pad * 2;
    w.ensure(h + 4);
    let x = LEFT;
    row.forEach((c, ci) => {
      const width = widths[ci];
      if (bold) pdf.rect(x, w.y, width, h).fill('#eef2f7');
      pdf.rect(x, w.y, width, h).lineWidth(0.5).stroke('#8c9bb0');
      if (typeof c === 'string') {
        pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(DARK).text(c, x + pad, w.y + pad, { width: width - pad * 2 });
      } else {
        c.ticks.forEach((t, i) => {
          const ty = w.y + pad + i * (size + 4);
          box(pdf, x + pad, ty, t.on);
          pdf.font(t.on ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(DARK).text(t.label, x + pad + 11, ty, { width: width - pad * 2 - 11, lineBreak: false });
        });
      }
      x += width;
    });
    w.y += h;
  });
  w.y += 6;
}

function annexHeading(w: Writer, text: string) {
  w.ensure(40);
  w.pdf.font('Helvetica-Bold').fontSize(9.2).fillColor(DARK).text(text, LEFT, w.y);
  w.y = w.pdf.y + 3;
}

function annexure(w: Writer, v: Record<string, string>) {
  const { pdf } = w;
  const full = RIGHT - LEFT;
  pdf.font('Helvetica-Bold').fontSize(10.5).fillColor(DARK).text('Lodgement (Non-LC/LC Bills)/Purchase/Discounting/Regularisation of Exports Documents', LEFT, w.y, { width: full, align: 'center' });
  w.y = pdf.y + 2;
  pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(GRAY).text('[Please fill details if applicable]', LEFT, w.y, { width: full, align: 'center' });
  w.y = pdf.y + 6;
  annexHeading(w, '1. INSTRUCTIONS (Tick as applicable)');
  const lodge = v.ann_lodgement ?? '';
  grid(
    w,
    [full / 2, full / 2],
    [
      ['A. Type of Lodgement', 'B. Release of Documents'],
      [
        tick(['Collection (URC 522 – Non LC)', 'Under LC', 'Purchase / Discount', 'Regularisation of Advance', 'Regularisation of Inward Remittance'], lodge),
        { ticks: [...tick(['Payment', 'On approval basis'], v.ann_release ?? '').ticks, { label: 'With Scrutiny', on: /yes/i.test(v.ann_scrutiny ?? '') }, ...tick(['Direct to Buyer', 'Direct to Bank'], v.ann_dispatch ?? '').ticks] },
      ],
    ],
    { head: true },
  );
  w.ensure(60);
  pdf.font('Helvetica-Bold').fontSize(8.8).fillColor(DARK).text('Name & Address for Dispatch:', LEFT, w.y);
  pdf.font('Helvetica-Bold').fontSize(8.8).text(v.dispatch_address || '-', LEFT, pdf.y + 1, { width: full });
  w.y = pdf.y + 8;
  annexHeading(w, '2. EXPORTER & BILL DETAILS');
  const lc = /under lc/i.test(lodge);
  grid(
    w,
    [full * 0.4, full * 0.6],
    [
      ['Particulars', 'Details'],
      ['Exporter (Drawer)', v.exporter_name],
      ['IEC/IEPAN Code', v.iec],
      ['LEI Code (mandatory for remittance value above INR 50 Crs)', v.lei_code ?? ''],
      ['Buyer/Consignee', v.buyer_consignee],
      ['Drawee (if different)', ''],
      ['Country', v.country],
      ['Nature of Transaction', { ticks: [{ label: 'LC', on: lc }, { label: 'Non LC', on: !lc }] }],
      ['Bill Currency & Amount', `${v.currency} - ${v.invoice_amount}`],
      ['Tenor', v.tenor ?? ''],
    ],
    { head: true },
  );
  annexHeading(w, '3. LC DETAILS (IF APPLICABLE):');
  grid(
    w,
    [full * 0.4, full * 0.6],
    [
      ['Particulars', 'Details'],
      ['LC Number & Date', [v.lc_no, v.lc_date && `DATE ${v.lc_date}`].filter(Boolean).join(' ')],
      ['Issuing Bank & Country', v.issuing_bank ?? ''],
      ['LC Currency & Amount', v.lc_amount ?? ''],
      ['Bill Ref No. & Due Date', [v.invoice_no, v.tenor].filter(Boolean).join(' – ')],
      ['Send discrepant docs on approval basis', tick(['Yes', 'No'], v.ann_discrepant ?? '')],
    ],
    { head: true },
  );
  annexHeading(w, '4. TRANSACTION DETAILS');
  grid(
    w,
    [full / 3, full / 3, full / 3],
    [
      ['Shipping Bill/EDF No.', 'Shipping Bill/EDF Date', 'Port Code'],
      [v.shipping_bill_no, v.shipping_bill_date, v.port_code ?? ''],
    ],
    { head: true },
  );
  pdf.font('Helvetica').fontSize(7.6).fillColor(GRAY).text('Above details are applicable for EDI ports; for non-EDI please submit the EDF form.', LEFT, w.y - 3);
  w.y = pdf.y + 6;
  annexHeading(w, '5. DOCUMENTS SUBMITTED — we enclose herewith the following export documents:');
  const docs = parseAnnexureDocs(v.ann_docs ?? '');
  const halfDocs = Math.ceil(docs.length / 2);
  const docRows: Cell[][] = [['Document List', 'No. of Original', 'No. of Copies', 'Document List', 'No. of Original', 'No. of Copies']];
  for (let i = 0; i < halfDocs; i++) {
    const a = docs[i];
    const b = docs[i + halfDocs];
    docRows.push([a?.name ?? '', a?.originals || '—', a?.copies || '—', b?.name ?? '', b ? b.originals || '—' : '', b ? b.copies || '—' : '']);
  }
  w.ensure(docRows.length * 18 + 10); // the document list stays on one page
  grid(w, [full * 0.22, full * 0.14, full * 0.14, full * 0.22, full * 0.14, full * 0.14], docRows, { head: true });
  annexHeading(w, '6. FINANCIAL INSTRUCTIONS');
  grid(
    w,
    [full * 0.4, full * 0.6],
    [
      ['Particulars', 'Details'],
      ['Credit Account No.', v.account_no],
      ['Adjust Packing Credit', tick(['Yes', 'No'], v.ann_adjust_pc ?? '')],
      ['Export Packing Credit (EPC) Ref No.', v.ann_epc_ref ?? ''],
      ['Adjust against FIR/FIRC', v.ann_firc ?? ''],
      ['Charges to be recovered from', tick(['Buyer', 'Exporter'], v.ann_charges_from ?? '')],
      ['Interest to be collected', tick(['Yes', 'No'], v.ann_interest ?? '')],
      ['Interest Rate & Period', v.ann_interest_rate ?? ''],
    ],
    { head: true },
  );
  annexHeading(w, '7. EXCEPTION HANDLING');
  grid(
    w,
    [full * 0.4, full * 0.6],
    [
      ['Particulars', 'Details'],
      ['Delay in submission (>21 days for goods / >30 days for services)', tick(['Yes', 'No'], v.ann_delay ?? '')],
      ['Reason for delay', v.ann_delay_reason ?? ''],
      ['Protest instructions', tick(['Protest', 'Do not protest'], v.ann_protest ?? '')],
    ],
    { head: true },
  );
  annexHeading(w, '8. THIRD PARTY TRANSACTION (IF APPLICABLE):');
  grid(
    w,
    [full * 0.08, full * 0.42, full * 0.5],
    [
      ['Sr No.', 'Particulars', 'Details'],
      ['1', 'Name & address of Buyer', v.ann_tp_buyer ?? ''],
      ['2', 'Name & country of the Remitter (third party details)', v.ann_tp_remitter ?? ''],
      ['3', 'Reason for receiving the payment from Third Party', v.ann_tp_reason ?? ''],
    ],
    { head: true },
  );
  const bank = v.bank_short || 'the Bank';
  const para = (t: string, bold = false) => {
    // the whole paragraph must fit above the footer, or it starts on the next page
    w.ensure(pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.2).heightOfString(t, { width: full, lineGap: 1 }) + 6);
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.2).fillColor(DARK).text(t, LEFT, w.y, { width: full, align: 'justify', lineGap: 1 });
    w.y = pdf.y + 4;
  };
  para(`We hereby authorise you to debit applicable charges for this request to our Account No. ${v.account_no} maintained with ${bank}.`);
  para('Declarations', true);
  para('We hereby declare and undertake that:');
  for (const t of [
    `We shall provide ${bank} with such information, documents, clarifications and declarations as may be required for processing the transaction or for regulatory purposes.`,
    `We authorize ${bank} to disclose transaction-related information and documents to RBI or any regulatory, statutory, supervisory or enforcement authority, wherever required under applicable laws.`,
    `We agree to indemnify and keep ${bank} indemnified against any loss, claim, penalty, cost or expense arising from any incorrect information furnished by us or non-compliance relating to the transaction.`,
    `We understand that any non-compliance with applicable regulatory requirements may result in rejection, discontinuation, reporting or such other action as deemed appropriate by ${bank}.`,
    'The third-party remittance is being received from an FATF-compliant country and relates directly to the underlying export transaction. (If applicable)',
  ])
    para(`•  ${t}`);
  para('FEMA DECLARATION: The declaration-cum-undertaking under Sec 10(5), Chapter III of FEMA, 1999 is enclosed as under:', true);
  para('I/We declare that the captioned transaction does not involve and is not designed for the purpose of any contravention or evasion of the provision of the Foreign Exchange Management Act 1999 or any rule, regulations, notification, direction or order issued there under.');
  para('I/We also hereby agree and undertake to give such information/documents as will reasonably satisfy you about this transaction in terms of the above declaration. I/We also understand that if I/We refuse to comply with any such requirement or make only unsatisfactory compliance therewith, the bank shall refuse in writing to undertake the transaction and shall if it has reason to believe that any contravention/evasion is contemplated by me/us report the matter to Reserve Bank of India.');
  para('I/We declare and also understand that the foreign exchange to be acquired by me/us pursuant to this application shall be used by me/us only for the purpose for which it is acquired and that the conditions subject to which the exchange is granted will be complied with.');
  para('Sanctions Compliance Declaration', true);
  para(`I/We confirm that I/we are aware of ${bank}'s Sanctions Policy and that ${bank}, including its subsidiaries and affiliates (the "Group"), is firmly committed to complying with all applicable sanctions laws (as imposed by UN, US, UK, EU or any other Government and/or Regulatory authorities) that are legally binding upon the Group and its businesses.`);
  para('I/We understand that the Bank may decline, reject, suspend, delay or return any transaction which directly or indirectly involves sanctioned countries, territories, regions, persons, entities, vessels, ports or goods restricted under applicable sanctions laws / regulations.');
  para(`I/We confirm that the shipment, goods, services, parties involved and any transhipment arrangements relating to this transaction do not involve any country, territory, region, person or entity that is subject to sanctions or restrictions under the sanctions laws/ regulations followed by ${bank} from time to time.`);
  para('We further confirm that the undersigned is duly authorized to execute this Declaration-cum-Undertaking on behalf of the Company/Firm, and the Bank may rely upon the same for processing the subject transaction(s).');
  para('Thanking You,\nYours Faithfully');
  sign(w);
  pdf.font('Helvetica').fontSize(9).fillColor(DARK).text(`Date: ${v.ann_date ?? ''}`, LEFT, w.y);
  w.y = pdf.y + 6;
}

function billOfExchange(w: Writer, v: Record<string, string>, body: string) {
  const { pdf } = w;
  const full = RIGHT - LEFT;
  const oneLine = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(' ');
  pdf.font('Helvetica').fontSize(10).fillColor(DARK);
  pdf.text('DRAWN UNDER LC NO.: ', LEFT, w.y, { continued: true }).font('Helvetica-Bold').text(`${v.lc_no} `, { continued: true }).font('Helvetica').text('DATED ', { continued: true }).font('Helvetica-Bold').text(`${v.lc_date} `, { continued: true }).font('Helvetica').text(`OF ${oneLine(v.dispatch_address ?? '')}.`, { width: full, lineGap: 2 });
  w.y = pdf.y + 12;
  pdf.font('Helvetica').fontSize(10).text(`EXCHANGE FOR ${v.currency_symbol}  :  `, LEFT, w.y, { continued: true }).font('Helvetica-Bold').text(v.invoice_amount);
  w.y = pdf.y + 8;
  pdf.font('Helvetica').fontSize(10).text('NO. ', LEFT, w.y, { continued: true }).font('Helvetica-Bold').text(v.invoice_no);
  pdf.font('Helvetica').fontSize(10).text('DATED: ', MIDX + 60, w.y, { continued: true }).font('Helvetica-Bold').text(v.boe_date ?? '');
  w.y = pdf.y + 14;
  pdf.font('Helvetica').fontSize(10).fillColor(DARK).text(body, LEFT, w.y, { width: full, align: 'justify', lineGap: 3 });
  w.y = pdf.y + 18;
  const half = full / 2 - 10;
  const top = w.y;
  pdf.font('Helvetica-Bold').fontSize(10).text('DRAWEE', LEFT, top);
  pdf.font('Helvetica').fontSize(9.6).text(v.drawee || '-', LEFT, pdf.y + 2, { width: half, lineGap: 1 });
  let y = pdf.y + 12;
  pdf.font('Helvetica-Bold').fontSize(10).text('TO', LEFT, y);
  pdf.font('Helvetica').fontSize(9.6).text(v.dispatch_address || '-', LEFT, pdf.y + 2, { width: half, lineGap: 1 });
  y = pdf.y;
  w.y = Math.max(y, top) + 4;
  w.y = w.signature(LEFT + half + 20, half, Math.max(top, w.y - 120)) + 6;
  w.y = Math.max(w.y, y) + 6;
}

/** All the printed sections of a set (or one), as one PDF. */
async function setPdf(tx: Tx, ctx: RequestContext, set: Row, only?: string) {
  const src = await certificateSource(tx, ctx, set.commercialInvoiceId as string);
  const values = certValues(src.derived, { setDate: set.setDate as string, fields: (set.fields as Record<string, string>) ?? {} });
  const states = (set.sections as Record<string, CertSectionState>) ?? {};
  // the combined PDF holds only the PDF certificates; Annexure and Bill of exchange are their own Word files
  const chosen = CERT_SECTIONS.filter((s) => s.output === 'pdf' && (only ? s.key === only : sectionState(states, s.key).included));
  if (!chosen.length) throw notFound('No section is ticked for printing', 'Tick at least one certificate on the set.');
  const pages = chosen.map((s: CertSection) => {
    const st = sectionState(states, s.key);
    const body = fillCert(str(st.body).trim() ? str(st.body) : s.body, values);
    const date = dmyDash(st.date || set.setDate);
    const build = (w: Writer) => {
      if (s.layout === 'beneficiary') beneficiary(w, values, body, date);
      else if (s.layout === 'advice') advice(w, values, body, date);
      else if (s.layout === 'email') email(w, values, body, date);
      else if (s.layout === 'weight') weight(w, values, body, date);
      else if (s.layout === 'annexure') annexure(w, { ...values, ann_date: st.date ? dmyDash(st.date) : values.ann_date });
      else billOfExchange(w, { ...values, boe_date: st.date ? dmyDash(st.date) : values.boe_date }, body);
    };
    return { title: s.title, build, signature: st.signature !== false };
  });
  // certificates print the company logo, never a full-width letterhead (like the invoice)
  src.data.images = { ...src.data.images, letterhead: null };
  const body = await renderSections(src.data, pages, `Certificates ${src.invoice.number}`);
  const safe = src.invoice.number.replace(/[^A-Za-z0-9-]+/g, '_');
  return { filename: only ? `${chosen[0].name.replace(/[^A-Za-z0-9-]+/g, '_')}_${safe}.pdf` : `Certificates_${safe}.pdf`, body };
}

/** Annexure 1 or the Bill of exchange as an editable Word (.docx), filled from the same set values. */
async function setWord(tx: Tx, ctx: RequestContext, set: Row, kind: 'annexure' | 'boe') {
  const src = await certificateSource(tx, ctx, set.commercialInvoiceId as string);
  const values = certValues(src.derived, { setDate: set.setDate as string, fields: (set.fields as Record<string, string>) ?? {} });
  const states = (set.sections as Record<string, CertSectionState>) ?? {};
  const company = values.exporter_name || 'EXPORTER';
  const sig = src.data.images.signature ?? null;
  const c = src.data.company as Record<string, unknown>;
  // the bill of exchange shows only the logo on top; the company details sit in a footer, like the invoices
  const footer = {
    name: str(c.legalName) || str(c.name) || company,
    address: [...src.data.companyLines].map((l) => l.trim()).filter(Boolean).join(', '),
    contacts: [
      c.email ? `Email: ${str(c.email)}` : '',
      c.website ? `Web: ${str(c.website).replace(/^https?:\/\//i, '').replace(/\/+$/, '')}` : '',
      c.phone ? `Phone: ${str(c.phone)}` : '',
      c.gstin ? `GSTIN: ${str(c.gstin)}` : '',
      c.iec ? `IEC: ${str(c.iec)}` : '',
    ]
      .filter(Boolean)
      .join('    |    '),
  };
  const header = { logo: src.data.images.logo ?? null, name: company, lines: src.data.companyLines, footer };
  const safe = src.invoice.number.replace(/[^A-Za-z0-9-]+/g, '_');
  if (kind === 'annexure') {
    const st = sectionState(states, 'annexure_1');
    // the Annexure is content only — no company letterhead, logo or footer (header = null)
    const body = await annexureDocx({ ...values, ann_date: st.date ? dmyDash(st.date) : values.ann_date }, company, st.signature === false ? null : sig, null);
    return { filename: `Annexure_1_${safe}.docx`, body };
  }
  const st = sectionState(states, 'bill_of_exchange');
  const body = await billOfExchangeDocx({ ...values, boe_date: st.date ? dmyDash(st.date) : values.boe_date }, company, st.signature === false ? null : sig, header);
  return { filename: `Bill_of_exchange_${safe}.docx`, body };
}

// ------------------------------------------------------------------ routes
const sectionSchema = z.object({ included: z.boolean(), date: z.string().regex(ymd).nullable().optional(), body: z.string().max(8000).nullable().optional(), signature: z.boolean().optional() });
const updateSchema = z.object({
  setDate: z.string().regex(ymd).optional(),
  fields: z.record(z.string().max(60), z.string().max(8000)).optional(),
  sections: z.record(z.string().max(60), sectionSchema).optional(),
  version: z.number().int(),
});

async function loadSet(tx: Tx, id: string) {
  const [row] = (await tx.select().from(certificateSets).where(and(eq(certificateSets.id, id), isNull(certificateSets.deletedAt)))) as Row[];
  if (!row) throw notFound('Certificate set not found', 'It may have been deleted; open it again from its invoice.');
  return row;
}

export async function certificateSetRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { search?: string } }>('/certificate-sets', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, MODULE, 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const ci = docTables.commercialInvoices.header;
      const cu = masterTables.customers;
      const conds = [isNull(certificateSets.deletedAt)];
      if (req.query.search?.trim()) {
        const s = `%${req.query.search.trim()}%`;
        conds.push(or(ilike(ci.documentNumber, s), ilike(cu.name, s), ilike(ci.buyerIdText, s), ilike(ci.blNumber, s), ilike(ci.lcNumber, s))!);
      }
      const rows = await tx
        .select({ id: certificateSets.id, setDate: certificateSets.setDate, sections: certificateSets.sections, updatedAt: certificateSets.updatedAt, invoiceId: ci.id, invoiceNumber: ci.documentNumber, invoiceDate: ci.documentDate, buyer: sql<string>`coalesce(${cu.name}, ${ci.buyerIdText})`, lcNumber: ci.lcNumber, blNumber: ci.blNumber })
        .from(certificateSets)
        .innerJoin(ci, eq(ci.id, certificateSets.commercialInvoiceId))
        .leftJoin(cu, eq(cu.id, ci.buyerId))
        .where(and(...conds))
        .orderBy(desc(certificateSets.updatedAt))
        .limit(500);
      return rows.map((r) => ({ ...r, printed: CERT_SECTIONS.filter((s) => s.output === 'pdf' && sectionState((r.sections as Record<string, CertSectionState>) ?? {}, s.key).included).length, sections: undefined }));
    });
  });

  /** Open the set of an invoice: the existing one, or a new one (dated today). */
  app.post('/certificate-sets', async (req) => {
    const ctx = requireCtx(req);
    const companyId = requireCompany(ctx);
    const body = z.object({ commercialInvoiceId: z.uuid() }).parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const [found] = await tx.select({ id: certificateSets.id }).from(certificateSets).where(and(eq(certificateSets.commercialInvoiceId, body.commercialInvoiceId), isNull(certificateSets.deletedAt)));
      if (found) {
        requirePerm(ctx, MODULE, 'view');
        return { id: found.id, created: false };
      }
      requirePerm(ctx, MODULE, 'create');
      await getDocument(tx, ctx, 'commercialInvoices', body.commercialInvoiceId, 'view');
      const [row] = await tx
        .insert(certificateSets)
        .values({ companyId, commercialInvoiceId: body.commercialInvoiceId, setDate: businessDate(), fields: {}, sections: {}, createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning({ id: certificateSets.id });
      await audit(tx, ctx, { entity: 'certificateSets', recordId: row.id, action: 'create', meta: { commercialInvoiceId: body.commercialInvoiceId } });
      return { id: row.id, created: true };
    });
  });

  app.get<{ Params: { id: string } }>('/certificate-sets/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, MODULE, 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const set = await loadSet(tx, req.params.id);
      const src = await certificateSource(tx, ctx, set.commercialInvoiceId as string);
      const values = certValues(src.derived, { setDate: set.setDate as string, fields: (set.fields as Record<string, string>) ?? {} });
      return { set, invoice: src.invoice, derived: src.derived, values };
    });
  });

  app.put<{ Params: { id: string } }>('/certificate-sets/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, MODULE, 'edit');
    requireCompany(ctx);
    const body = updateSchema.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const before = await loadSet(tx, req.params.id);
      if (Number(before.version) !== body.version) throw conflict('Someone else saved this certificate set first', 'Reload the page to see their changes, then make yours again.');
      // only known fields and sections are kept
      const fields = body.fields ? Object.fromEntries(Object.entries(body.fields).filter(([k]) => k in CERT_FIELD_MAP)) : (before.fields as Record<string, string>);
      const sections = body.sections ? Object.fromEntries(Object.entries(body.sections).filter(([k]) => k in CERT_SECTION_MAP)) : (before.sections as Record<string, CertSectionState>);
      const [after] = await tx
        .update(certificateSets)
        .set({ setDate: body.setDate ?? (before.setDate as string), fields, sections, version: sql`${certificateSets.version} + 1`, updatedAt: new Date(), updatedBy: ctx.userId })
        .where(eq(certificateSets.id, req.params.id))
        .returning();
      await audit(tx, ctx, { entity: 'certificateSets', recordId: req.params.id, action: 'update', before, after });
      return after;
    });
  });

  app.delete<{ Params: { id: string } }>('/certificate-sets/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, MODULE, 'delete');
    requireCompany(ctx);
    const reason = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {}).reason ?? null;
    return inTenantTx(ctx, async (tx) => {
      await loadSet(tx, req.params.id);
      await tx.update(certificateSets).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: reason }).where(eq(certificateSets.id, req.params.id));
      await audit(tx, ctx, { entity: 'certificateSets', recordId: req.params.id, action: 'delete', meta: { reason } });
      return { ok: true };
    });
  });

  app.get<{ Params: { id: string }; Querystring: { only?: string; download?: string } }>('/certificate-sets/:id/pdf', async (req, reply) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, MODULE, 'print');
    requireCompany(ctx);
    const { filename, body } = await inTenantTx(ctx, async (tx) => setPdf(tx, ctx, await loadSet(tx, req.params.id), req.query.only));
    return reply
      .header('content-type', 'application/pdf')
      .header('cache-control', 'private, no-store')
      .header('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${filename}"`)
      .send(body);
  });

  const wordRoute = (path: string, kind: 'annexure' | 'boe') =>
    app.get<{ Params: { id: string } }>(path, async (req, reply) => {
      const ctx = requireCtx(req);
      requirePerm(ctx, MODULE, 'print');
      requireCompany(ctx);
      const { filename, body } = await inTenantTx(ctx, async (tx) => setWord(tx, ctx, await loadSet(tx, req.params.id), kind));
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
        .header('cache-control', 'private, no-store')
        .header('content-disposition', `attachment; filename="${filename}"`)
        .send(body);
    });
  wordRoute('/certificate-sets/:id/annexure.docx', 'annexure');
  wordRoute('/certificate-sets/:id/bill-of-exchange.docx', 'boe');
}
