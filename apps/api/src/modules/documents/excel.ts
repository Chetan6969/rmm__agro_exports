/**
 * Commercial invoice as an Excel workbook: a "Commercial invoice" sheet and a "Packing list" sheet with
 * the same details as the printed PDFs (same data loader, same rules for what is shown). Quantities,
 * rates, amounts, bags and weights are real numbers, so the sheet can be totalled or re-used.
 */
import { formatAmount, isBreakBulk, round, sealColumnTitle, valueTerm } from '@rmm/shared';
import * as XLSX from 'xlsx';
import type { Tx } from '../../db/client.js';
import type { RequestContext } from '../../core/context.js';
import { badRequest } from '../../core/errors.js';
import { formatDate, groupLines, loadPrintData, lutRow, productTexts, saidToContain, type Party, type PrintData } from './pdf.js';

type Row = Record<string, unknown>;
type Cell = string | number | null;

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const COLS = 6; // A S.No · B description · C bags · D net MT · E rate · F amount
const MT = '#,##0.000';
const MONEY = '#,##0.00';
const COUNT = '#,##0';

/** Builds one sheet row by row; text that should span the width is merged across the columns. */
class Sheet {
  rows: Cell[][] = [];
  merges: XLSX.Range[] = [];
  formats = new Map<string, string>(); // "r,c" → number format

  private push(cells: Cell[], formats: (string | undefined)[] = []): number {
    const r = this.rows.length;
    this.rows.push(cells);
    formats.forEach((f, c) => f && this.formats.set(`${r},${c}`, f));
    return r;
  }
  blank() {
    this.push([]);
  }
  /** Text across the whole width (a title, a heading, an address line). */
  wide(text: unknown) {
    const r = this.push([str(text)]);
    this.merges.push({ s: { r, c: 0 }, e: { r, c: COLS - 1 } });
  }
  heading(text: string) {
    this.blank();
    this.wide(text.toUpperCase());
  }
  /** "Label | value" with the value across the rest of the row; empty values are skipped. */
  kv(rows: [string, unknown][]) {
    for (const [k, v] of rows) {
      const val = str(v).trim();
      if (!val) continue;
      const r = this.push([null, k, val]);
      this.merges.push({ s: { r, c: 2 }, e: { r, c: COLS - 1 } });
    }
  }
  party(title: string, p: Party | null) {
    if (!p) return;
    this.heading(title);
    this.wide(p.name);
    for (const l of p.lines) this.wide(l);
  }
  /** A goods / totals row with number formats per column. */
  cells(cells: Cell[], formats: (string | undefined)[] = []) {
    this.push(cells, formats);
  }

  toWorksheet(widths: number[]): XLSX.WorkSheet {
    const ws = XLSX.utils.aoa_to_sheet(this.rows);
    for (const [key, z] of this.formats) {
      const [r, c] = key.split(',').map(Number);
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === 'n') cell.z = z;
    }
    ws['!merges'] = this.merges;
    ws['!cols'] = widths.map((wch) => ({ wch }));
    return ws;
  }
}

function exporter(s: Sheet, data: PrintData, title: string) {
  s.heading(title);
  s.wide(str(data.company.legalName) || str(data.company.name));
  for (const l of data.companyLines) s.wide(l);
}

function bank(s: Sheet, b: Row | null) {
  s.heading('Bank details (for remittance)');
  if (!b) return s.kv([['Bank', '-']]);
  if (b.freeText) return s.kv([['Bank', b.freeText]]);
  s.kv([
    ['Beneficiary', b.accountName],
    ['Bank', [b.bankName, b.branch].filter(Boolean).join(', ')],
    ['Account no.', b.accountNumber],
    ['SWIFT', b.swiftCode],
    ['IFSC / AD code', [b.ifsc, b.adCode].filter(Boolean).join(' / ')],
    ['IBAN', b.iban],
    ['Intermediary bank', b.intermediaryBank],
  ]);
}

/** Product heading rows (name, brand, description) then one numbered row per packing. */
function goods(s: Sheet, data: PrintData, descriptions: Map<string, string>, amounts: boolean) {
  const cur = data.currency.code;
  s.blank();
  s.cells(amounts ? ['S.No', 'Description of goods', 'Bags', 'Net (MT)', `Rate ${cur}/MT`, `Amount ${cur}`] : ['S.No', 'Description of goods', 'Bags', 'Net wt (MT)']);
  for (const group of groupLines(data.doc.lines)) {
    const main = group[0];
    s.cells([null, str(main.productIdLabel)]);
    if (str(main.brand).trim()) s.cells([null, `Brand: ${str(main.brand).trim()}`]);
    for (const t of [descriptions.get(str(main.productId)), str(main.specifications), main.cropYear ? `Crop year: ${main.cropYear}` : '']) {
      for (const line of str(t).split(/\r?\n/)) if (line.trim()) s.cells([null, line.trim()]);
    }
    group.forEach((l, j) => {
      const pack = [l.packingText ? `Packing: ${str(l.packingText)}` : l.packingTypeIdLabel ? `Packing: ${str(l.packingTypeIdLabel)}` : 'Packing', str(l.packingNote)].filter(Boolean).join(' · ');
      const bags = num(l.noOfBags);
      const row: Cell[] = [j + 1, pack, bags && bags > 0 ? bags : null, num(l.quantityMt)];
      if (amounts) row.push(num(l.ratePerMt), num(l.amount));
      s.cells(row, [undefined, undefined, COUNT, MT, MONEY, MONEY]);
    });
  }
}

function terms(s: Sheet, list: Row[]) {
  if (!list.length) return;
  s.heading('Terms & conditions');
  list.forEach((t, i) => s.wide(`${i + 1}. ${str(t.content)}`));
}

function signatory(s: Sheet, data: PrintData) {
  if (data.doc.showSignature === false) return;
  s.blank();
  s.wide(`For ${str(data.company.legalName) || str(data.company.name)}`);
  s.wide([data.company.signatoryName, data.company.signatoryDesignation].filter(Boolean).join(', ') || 'Authorised signatory');
}

function invoiceSheet(data: PrintData, descriptions: Map<string, string>): XLSX.WorkSheet {
  const d = data.doc;
  const cur = data.currency.code;
  const on = (flag: string) => d[flag] !== false;
  const vessel = on('includeVessel');
  const s = new Sheet();
  s.wide(str(d.invoiceStage) === 'FINAL' ? 'COMMERCIAL INVOICE' : 'COMMERCIAL INVOICE (DRAFT)');
  exporter(s, data, 'Shipper / exporter / manufacturer');
  s.heading('Invoice details');
  s.kv([
    ['Invoice no.', d.documentNumber],
    ['Date', formatDate(d.documentDate)],
    ['IEC no.', data.company.iec],
    ['Against order', d.productionOrderIdLabel || d.orderRefText],
    ['Against PI', d.proformaInvoiceIdLabel || d.piRefText],
    ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
    ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
    ...lutRow(d, data.company),
    ['Currency', cur],
  ]);
  s.party('Consignee', data.parties.consignee ?? data.parties.buyer);
  s.party('Buyer (if other than consignee)', data.parties.consignee ? data.parties.buyer : null);
  s.party('Notify party', data.parties.notify);
  bank(s, data.bank);
  s.heading('Shipping details');
  const stc = saidToContain(d);
  s.kv([
    ['Country of origin', d.originCountryIdLabel],
    ['Port of loading', d.portOfLoadingIdLabel],
    ['Port of discharge', d.portOfDischargeIdLabel],
    ['Destination country', d.destinationCountryIdLabel],
    ['Pre-carriage by', d.preCarriageBy],
    ['Place of pre-receipt', d.placeOfPreReceipt],
    ...(vessel
      ? ([
          ['Place of receipt', d.placeOfReceipt],
          ['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')],
        ] as [string, unknown][])
      : []),
    ['Terms of delivery', d.termsOf || d.incoterm],
    ['Payment', d.paymentTerms || d.paymentTermIdLabel],
    [isBreakBulk(d) ? 'Shipment' : 'Containers', stc],
  ]);

  goods(s, data, descriptions, true);
  s.blank();
  const hs = [...new Set((d.lines as Row[]).map((l) => str(l.hsCode).trim()).filter(Boolean))];
  if (hs.length) s.kv([['HS code', hs.join(', ')]]);
  s.cells([null, 'Total bags', num(d.totalBags) ?? 0], [undefined, undefined, COUNT]);
  s.cells([null, 'Total net weight (MT)', null, num(d.totalQuantityMt)], [undefined, undefined, undefined, MT]);
  if (num(d.totalGrossWtMt)) s.cells([null, 'Total gross weight (MT)', null, num(d.totalGrossWtMt)], [undefined, undefined, undefined, MT]);

  // value summary: same rules as the printed invoice
  const freight = d.showFreight !== false && Number(d.oceanFreightAmount) > 0;
  const insurance = d.showInsurance !== false && Number(d.insuranceAmount) > 0;
  const breakup = d.showValueSummary !== false && (freight || insurance);
  const money = (label: string, v: unknown) => s.cells([null, label, null, null, null, num(v)], [undefined, undefined, undefined, undefined, undefined, MONEY]);
  if (Number(d.discountAmount)) money('Discount allowed', -Number(d.discountAmount));
  if (breakup && d.showFob !== false) money(`FOB value (${cur})`, d.fobAmount);
  if (breakup && freight) money('Freight', d.oceanFreightAmount);
  if (breakup && insurance) money('Insurance', d.insuranceAmount);
  money(`Total ${valueTerm(d)} value (${cur})`, d.invoiceTotal);
  if (d.amountInWords) {
    s.blank();
    s.wide(`AMOUNT IN WORDS: ${str(d.amountInWords)}`);
  }
  if (vessel) {
    s.blank();
    s.kv([
      ['Bill of lading no.', [d.blNumber, formatDate(d.blDate)].filter(Boolean).join(' / ')],
      ['Shipping bill no.', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')],
      ['Containers', isBreakBulk(d) ? 'BREAK BULK' : d.fcl],
    ]);
  }
  signatory(s, data);
  terms(s, d.terms);
  return s.toWorksheet([6, 48, 11, 13, 14, 16]);
}

function packingSheet(data: PrintData, descriptions: Map<string, string>): XLSX.WorkSheet {
  const d = data.doc;
  const on = (flag: string) => d[flag] !== false;
  const s = new Sheet();
  s.wide('PACKING LIST');
  exporter(s, data, 'Exporter');
  s.heading('Invoice details');
  s.kv([
    ['Invoice no.', d.documentNumber],
    ['Date', formatDate(d.documentDate)],
    ['IEC no.', data.company.iec],
    ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
    ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
  ]);
  s.party('Consignee', data.parties.consignee ?? data.parties.buyer);
  s.party('Buyer (if other than consignee)', data.parties.consignee ? data.parties.buyer : null);
  s.party('Notify party', data.parties.notify);
  s.heading('Shipping details');
  s.kv([
    ['Pre-carriage by', d.preCarriageBy],
    ['Place of pre-receipt', d.placeOfPreReceipt],
    ['Country of origin', d.originCountryIdLabel],
    ['Destination country', d.destinationCountryIdLabel],
    ...(on('includeVessel') ? ([['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
    ['Port of loading', d.portOfLoadingIdLabel],
    ['Port of discharge', d.portOfDischargeIdLabel],
    ['Terms of delivery', d.termsOf || d.incoterm],
    ['Payment', d.paymentTerms || d.paymentTermIdLabel],
  ]);

  s.heading('Marks & numbers · description of goods');
  const hs = [...new Set((d.lines as Row[]).map((x) => str(x.hsCode).trim()).filter(Boolean))];
  if (hs.length) s.wide(`HS CODE: ${hs.join(', ')}`);
  for (const l of str(d.marksNumbers).split(/\r?\n/)) if (l.trim()) s.wide(l.trim());
  const totalBags = Number(d.totalBags) || 0;
  const stc = saidToContain(d).replace(/\s*SAID TO CONTAIN$/, '');
  if (isBreakBulk(d)) s.wide('BREAK BULK SHIPMENT CONTAINING:');
  else if (stc) s.wide(`${stc} CONTAINING:`);
  if (totalBags) s.wide(`TOTAL ${formatAmount(String(totalBags), 0)} BAGS ONLY`);
  for (const l of str(d.goodsDescription).split(/\r?\n/)) if (l.trim()) s.wide(l.trim());

  goods(s, data, descriptions, false);
  if (str(d.packingListNote).trim()) s.wide(str(d.packingListNote).trim().toUpperCase());
  s.cells([null, 'TOTAL', totalBags, num(d.totalQuantityMt)], [undefined, undefined, COUNT, MT]);

  const breakBulk = isBreakBulk(d);
  const containers = breakBulk ? [] : ((d.containers as Row[]) ?? []);
  if (breakBulk) {
    s.heading('Container details');
    s.wide('BREAK BULK  (NO CONTAINERS)');
  } else if (containers.length) {
    s.heading('Container details');
    const party = data.parties.consignee ?? data.parties.buyer;
    s.cells(['S.N.', 'Container no.', 'KLIK seal', 'Line seal', 'Net wt (MT)', 'Gross wt (MT)', 'Total bags', sealColumnTitle(party?.name)]);
    containers.forEach((c, i) =>
      s.cells([i + 1, str(c.containerNumber), str(c.sealNumber), str(c.lineSealNumber), num(c.netWeightMt), num(c.grossWeightMt), num(c.totalBags), str(c.buyerSealNumber)], [undefined, undefined, undefined, undefined, MT, MT, COUNT]),
    );
    const sum = (k: string) => (containers.every((c) => num(c[k]) === null) ? null : Number(round(String(containers.reduce((a, c) => a + (num(c[k]) ?? 0), 0)), 3)));
    s.cells([`TOTAL (${containers.length} container${containers.length === 1 ? '' : 's'})`, null, null, null, sum('netWeightMt'), sum('grossWeightMt'), sum('totalBags')], [undefined, undefined, undefined, undefined, MT, MT, COUNT]);
  }

  s.heading('Totals');
  s.cells([null, 'Total bags', totalBags], [undefined, undefined, COUNT]);
  s.cells([null, 'Total net weight (MT)', null, num(d.totalQuantityMt)], [undefined, undefined, undefined, MT]);
  if (num(d.totalGrossWtMt)) s.cells([null, 'Total gross weight (MT)', null, num(d.totalGrossWtMt)], [undefined, undefined, undefined, MT]);
  s.kv([
    ['Containers', breakBulk ? 'BREAK BULK' : containers.length ? String(containers.length) : ''],
    ['Bill of lading no.', [d.blNumber, formatDate(d.blDate)].filter(Boolean).join(' / ')],
    ['Shipping bill no.', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')],
  ]);
  s.heading('Declaration');
  s.wide('We declare that this packing list shows the actual weight of the goods described and that all the particulars are true and correct.');
  signatory(s, data);
  // the container table is wider than the goods table: columns G and H hold bags and the buyer's seal
  return s.toWorksheet([16, 48, 14, 14, 14, 14, 12, 18]);
}

/**
 * The .xlsx bytes and file name for one commercial invoice: `document` = the invoice and its packing
 * list (two sheets), `packing-list` = the packing list alone.
 */
export async function documentExcel(tx: Tx, ctx: RequestContext, key: string, id: string, kind: 'document' | 'packing-list' = 'document'): Promise<{ filename: string; body: Buffer }> {
  if (key !== 'commercialInvoices') throw badRequest('Excel export is available for commercial invoices', 'Open a commercial invoice and use Excel there.');
  const data = await loadPrintData(tx, ctx, key, id);
  const descriptions = await productTexts(tx, data.doc.lines);
  const wb = XLSX.utils.book_new();
  if (kind === 'document') XLSX.utils.book_append_sheet(wb, invoiceSheet(data, descriptions), 'Commercial invoice');
  XLSX.utils.book_append_sheet(wb, packingSheet(data, descriptions), 'Packing list');
  const body = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
  const safe = str(data.doc.documentNumber).replace(/[^A-Za-z0-9-]+/g, '_');
  return { filename: `${kind === 'document' ? 'Commercial_Invoice' : 'Packing_List'}_${safe}.xlsx`, body };
}
