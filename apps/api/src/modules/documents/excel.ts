/**
 * Commercial invoice and packing list as formatted Excel sheets (A4, print-ready): a title bar, two-column
 * boxes like the printed PDF (exporter | invoice details, consignee | buyer, ...), a bordered goods table
 * with totals, the value summary, amount in words, signature and terms. Same data loader and the same
 * show / hide rules as the PDFs; bags, weights, rates and amounts stay real numbers.
 */
import { isBreakBulk, sealColumnTitle, valueTerm } from '@rmm/shared';
import type { Tx } from '../../db/client.js';
import type { RequestContext } from '../../core/context.js';
import { badRequest } from '../../core/errors.js';
import { formatDate, groupLines, loadPrintData, lutRow, productTexts, saidToContain, type Party, type PrintData } from './pdf.js';
import { StyledBook, type CellStyle, type Edge, type StyledSheet, type Value } from './xlsx-styled.js';

type Row = Record<string, unknown>;

/** Text for print: tabs, stray carriage returns and control characters (from pasted Excel text) become spaces. */
const str = (v: unknown) =>
  v === null || v === undefined ? '' : String(v).replace(/\r\n?/g, '\n').replace(/[\t\v\f\u00a0\u0000-\u0008\u000e-\u001f]/g, ' ');
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const sum = (rows: Row[], k: string, dp: number): number | null => {
  if (rows.every((r) => num(r[k]) === null)) return null;
  const f = 10 ** dp;
  return Math.round(rows.reduce((a, r) => a + (num(r[k]) ?? 0) * f, 0)) / f;
};

const BLUE = '#13529C';
const BAND = '#E8EEF7';
const SOFT = '#F5F8FC';
const LINE = '#8C9BB0';
const GRAY = '#4B5563';
const WHITE = '#FFFFFF';
const MT = '#,##0.000';
const MONEY = '#,##0.00';
const COUNT = '#,##0';

/** 8 columns (A–H): the left half is A–D, the right half E–H. */
const WIDTHS = [5, 25, 12, 14, 18, 13, 13, 16];
const L = { c1: 0, c2: 3, label: 1 }; // label A:B, value C:D
const R = { c1: 4, c2: 7, label: 4 }; // label E, value F:H

type Entry = { text: string; bold?: boolean; italic?: boolean } | { k: string; v: Value; fmt?: string; bold?: boolean } | null;
interface Col {
  c1: number;
  c2: number;
  title: string;
  h?: 'left' | 'center' | 'right';
  fmt?: string;
}

class Layout {
  r = 0;
  constructor(readonly s: StyledSheet) {}

  gap(pt = 7) {
    this.s.height(this.r, pt);
    this.r++;
  }

  title(text: string, draft: boolean) {
    this.s.put(this.r, 0, 7, text, { bold: true, size: 16, color: WHITE, fill: BLUE, h: 'center', v: 'center' });
    this.s.height(this.r, 30);
    this.r++;
    if (draft) {
      this.s.put(this.r, 0, 7, 'DRAFT  ·  not the final invoice', { bold: true, color: '#B91C1C', h: 'center', v: 'center' });
      this.r++;
    }
    this.gap();
  }

  /** A section heading bar across c1..c2 on the current row. */
  band(text: string, c1 = 0, c2 = 7) {
    this.s.put(this.r, c1, c2, text.toUpperCase(), { bold: true, size: 9, color: BLUE, fill: BAND, v: 'center', border: { l: 'thin', r: 'thin', t: 'thin', b: 'thin', color: LINE } });
  }

  private entry(side: typeof L, e: Entry, last: boolean) {
    const border = { l: 'thin' as Edge, r: 'thin' as Edge, b: last ? ('thin' as Edge) : undefined, color: LINE };
    if (!e) return this.s.put(this.r, side.c1, side.c2, null, { border });
    if ('text' in e) return this.s.put(this.r, side.c1, side.c2, e.text, { wrap: true, bold: e.bold, italic: e.italic, size: e.bold ? 10 : undefined, border });
    this.s.put(this.r, side.c1, side.label, e.k, { color: GRAY, wrap: true, border: { l: 'thin', b: border.b, color: LINE } });
    const numeric = typeof e.v === 'number';
    this.s.put(this.r, side.label + 1, side.c2, e.v, { bold: e.bold, wrap: !numeric, numFmt: e.fmt, h: 'left', border: { r: 'thin', b: border.b, color: LINE } });
  }

  /** Two boxes side by side, each with a heading bar; a box with no title still draws its bar. */
  twoUp(left: { title: string; entries: Entry[] }, right: { title: string; entries: Entry[] }) {
    const clean = (es: Entry[]) => es.filter((e) => e === null || ('text' in e ? e.text.trim() !== '' : str(e.v).trim() !== ''));
    const a = clean(left.entries);
    const b = clean(right.entries);
    const n = Math.max(1, a.length, b.length);
    this.band(left.title, L.c1, L.c2);
    this.band(right.title, R.c1, R.c2);
    this.s.height(this.r, 17);
    this.r++;
    for (let i = 0; i < n; i++) {
      this.entry(L, a[i] ?? null, i === n - 1);
      this.entry(R, b[i] ?? null, i === n - 1);
      this.r++;
    }
    this.gap();
  }

  head(cols: Col[]) {
    for (const c of cols) this.s.put(this.r, c.c1, c.c2, c.title, { bold: true, color: WHITE, fill: BLUE, h: 'center', v: 'center', wrap: true, border: { l: 'thin', r: 'thin', t: 'thin', b: 'thin', color: BLUE } });
    this.s.height(this.r, 26);
    this.r++;
  }

  /** Bold TOTAL row: the label across columns 0..labelTo, then the figures of the columns after it. */
  total(cols: Col[], labelTo: number, label: string, values: Value[]) {
    const style: CellStyle = { bold: true, fill: BAND };
    const border = { l: 'thin' as Edge, r: 'thin' as Edge, t: 'medium' as Edge, b: 'medium' as Edge, color: LINE };
    this.s.put(this.r, 0, labelTo, label, { ...style, h: 'right', v: 'center', border });
    cols.forEach((c, i) => {
      if (c.c1 <= labelTo) return;
      const v = values[i];
      this.s.put(this.r, c.c1, c.c2, v ?? null, { ...style, h: c.h ?? 'right', numFmt: c.fmt, v: 'center', border });
    });
    this.s.height(this.r, 18);
    this.r++;
  }

  /** One table row; `cell` styles override per column (bold product names, grey descriptions). */
  row(cols: Col[], values: Value[], opts: { style?: CellStyle; cell?: (CellStyle | undefined)[]; top?: Edge; bottom?: Edge } = {}) {
    cols.forEach((c, i) => {
      const v = values[i];
      const style: CellStyle = {
        h: c.h ?? (typeof v === 'number' ? 'right' : 'left'),
        numFmt: c.fmt,
        wrap: typeof v === 'string',
        ...opts.style,
        ...opts.cell?.[i],
        border: { l: 'thin', r: 'thin', t: opts.top, b: opts.bottom, color: LINE },
      };
      this.s.put(this.r, c.c1, c.c2, v ?? null, style);
    });
    this.r++;
  }
}

const partyEntries = (p: Party | null): Entry[] => (p ? [{ text: p.name, bold: true }, ...p.lines.map((text) => ({ text }))] : [{ text: '-' }]);

function exporterEntries(data: PrintData): Entry[] {
  const c = data.company;
  return [
    { text: str(c.legalName) || str(c.name), bold: true },
    ...data.companyLines.map((text) => ({ text })),
    { text: [c.phone ? `Tel: ${str(c.phone)}` : '', c.email ? `Email: ${str(c.email)}` : ''].filter(Boolean).join('   ') },
    { text: [c.gstin ? `GSTIN: ${str(c.gstin)}` : '', c.iec ? `IEC: ${str(c.iec)}` : ''].filter(Boolean).join('   ') },
  ];
}

function bankEntries(b: Row | null): Entry[] {
  if (!b) return [{ k: 'Bank', v: '-' }];
  if (b.freeText) return [{ k: 'Bank', v: str(b.freeText) }];
  return [
    { k: 'Beneficiary', v: str(b.accountName) },
    { k: 'Bank', v: [b.bankName, b.branch].filter(Boolean).join(', ') },
    { k: 'Account no.', v: str(b.accountNumber) },
    { k: 'SWIFT', v: str(b.swiftCode) },
    { k: 'IFSC / AD code', v: [b.ifsc, b.adCode].filter(Boolean).join(' / ') },
    { k: 'IBAN', v: str(b.iban) },
    { k: 'Intermediary bank', v: str(b.intermediaryBank) },
  ];
}

const kv = (rows: [string, unknown][]): Entry[] => rows.map(([k, v]) => ({ k, v: str(v) }));

/** Goods grouped by product: a bold product heading, its description lines, then one numbered row per packing. */
function goodsTable(x: Layout, data: PrintData, descriptions: Map<string, string>, cols: Col[], figures: (l: Row) => Value[]) {
  x.head(cols);
  const descCol = 1;
  const blanks = cols.map(() => null as Value);
  for (const group of groupLines(data.doc.lines)) {
    const main = group[0];
    const heading = [...blanks];
    heading[descCol] = str(main.productIdLabel);
    x.row(cols, heading, { cell: cols.map((_, i) => (i === descCol ? { bold: true, size: 10 } : undefined)) });
    const notes = [str(main.brand).trim() ? `Brand: ${str(main.brand).trim()}` : '', descriptions.get(str(main.productId)) ?? '', str(main.specifications), main.cropYear ? `Crop year: ${main.cropYear}` : '']
      .flatMap((t) => t.split(/\r?\n/))
      .map((t) => t.trim())
      .filter(Boolean);
    if (notes.length) {
      const n = [...blanks];
      n[descCol] = notes.join('\n');
      x.row(cols, n, { cell: cols.map((_, i) => (i === descCol ? { italic: true, color: GRAY } : undefined)) });
    }
    group.forEach((l, j) => {
      const pack = [l.packingText ? `Packing: ${str(l.packingText)}` : l.packingTypeIdLabel ? `Packing: ${str(l.packingTypeIdLabel)}` : 'Packing', str(l.packingNote)].filter(Boolean).join('\n');
      x.row(cols, [j + 1, pack, ...figures(l)], { cell: [{ h: 'center' }] });
    });
  }
}

function signatureBox(x: Layout, data: PrintData, startRow: number) {
  const s = x.s;
  const co = str(data.company.legalName) || str(data.company.name);
  s.put(startRow, R.c1, R.c2, `For ${co}`, { bold: true, h: 'center', wrap: true });
  for (let i = 1; i <= 3; i++) s.height(startRow + i, 18); // room to sign and stamp
  s.put(startRow + 4, R.c1, R.c2, str(data.company.signatoryName) || 'Authorised signatory', { bold: true, h: 'center', border: { t: 'thin', color: LINE } });
  if (data.company.signatoryDesignation) s.put(startRow + 5, R.c1, R.c2, str(data.company.signatoryDesignation), { color: GRAY, h: 'center' });
  return startRow + 6;
}

function terms(x: Layout, list: Row[]) {
  if (!list.length) return;
  x.band('Terms & conditions');
  x.r++;
  list.forEach((t, i) => {
    x.s.put(x.r, 0, 7, `${i + 1}. ${str(t.content)}`, { wrap: true });
    x.r++;
  });
}

function invoiceSheet(book: StyledBook, data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  const cur = data.currency.code;
  const on = (flag: string) => d[flag] !== false;
  const vessel = on('includeVessel');
  const x = new Layout(book.sheet('Commercial invoice', WIDTHS));
  x.title('COMMERCIAL INVOICE', str(d.invoiceStage) !== 'FINAL');

  x.twoUp(
    { title: 'Shipper / exporter / manufacturer', entries: exporterEntries(data) },
    {
      title: 'Invoice details',
      entries: kv([
        ['Invoice no.', d.documentNumber],
        ['Date', formatDate(d.documentDate)],
        ['IEC no.', data.company.iec],
        ['Against order', d.productionOrderIdLabel || d.orderRefText],
        ['Against PI', d.proformaInvoiceIdLabel || d.piRefText],
        ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
        ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
        ...lutRow(d, data.company),
        ['Currency', cur],
      ]),
    },
  );
  x.twoUp(
    { title: 'Consignee', entries: partyEntries(data.parties.consignee ?? data.parties.buyer) },
    { title: 'Buyer (if other than consignee)', entries: data.parties.consignee && data.parties.buyer ? partyEntries(data.parties.buyer) : [{ text: 'Same as consignee', italic: true }] },
  );
  x.twoUp({ title: 'Notify party', entries: partyEntries(data.parties.notify) }, { title: 'Bank details (for remittance)', entries: bankEntries(data.bank) });
  const stc = saidToContain(d);
  x.twoUp(
    {
      title: 'Shipping details',
      entries: kv([
        ['Country of origin', d.originCountryIdLabel],
        ['Port of loading', d.portOfLoadingIdLabel],
        ['Port of discharge', d.portOfDischargeIdLabel],
        ['Destination country', d.destinationCountryIdLabel],
        ['Place of pre-receipt', d.placeOfPreReceipt],
        ['Pre-carriage by', d.preCarriageBy],
      ]),
    },
    {
      title: '',
      entries: kv([
        ...(vessel
          ? ([
              ['Place of receipt', d.placeOfReceipt],
              ['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')],
            ] as [string, unknown][])
          : []),
        ['Terms of delivery', d.termsOf || d.incoterm],
        ['Payment', d.paymentTerms || d.paymentTermIdLabel],
        [isBreakBulk(d) ? 'Shipment' : 'Containers', stc],
      ]),
    },
  );

  const cols: Col[] = [
    { c1: 0, c2: 0, title: 'S.No', h: 'center' },
    { c1: 1, c2: 3, title: 'Description of goods' },
    { c1: 4, c2: 4, title: 'Bags', fmt: COUNT },
    { c1: 5, c2: 5, title: 'Net (MT)', fmt: MT },
    { c1: 6, c2: 6, title: `Rate ${cur}/MT`, fmt: MONEY },
    { c1: 7, c2: 7, title: `Amount ${cur}`, fmt: MONEY },
  ];
  const lines = d.lines as Row[];
  goodsTable(x, data, descriptions, cols, (l) => [num(l.noOfBags) || null, num(l.quantityMt), num(l.ratePerMt), num(l.amount)]);
  x.total(cols, 3, 'TOTAL', [null, null, sum(lines, 'noOfBags', 0), sum(lines, 'quantityMt', 3), null, sum(lines, 'amount', 2)]);
  x.gap();

  // weights on the left, the value summary on the right (same rules as the printed invoice)
  const hs = [...new Set(lines.map((l) => str(l.hsCode).trim()).filter(Boolean))];
  const left: Entry[] = [
    hs.length ? { k: 'HS code', v: hs.join(', '), bold: true } : null,
    { k: 'Total bags', v: num(d.totalBags) ?? 0, fmt: COUNT, bold: true },
    { k: 'Total net weight (MT)', v: num(d.totalQuantityMt), fmt: MT, bold: true },
    num(d.totalGrossWtMt) ? { k: 'Total gross weight (MT)', v: num(d.totalGrossWtMt), fmt: MT, bold: true } : null,
  ].filter(Boolean);
  const freight = d.showFreight !== false && Number(d.oceanFreightAmount) > 0;
  const insurance = d.showInsurance !== false && Number(d.insuranceAmount) > 0;
  const breakup = d.showValueSummary !== false && (freight || insurance);
  const right: [string, number | null, boolean][] = [
    ...(Number(d.discountAmount) ? ([['Discount allowed', -Number(d.discountAmount), false]] as [string, number, boolean][]) : []),
    ...(breakup && d.showFob !== false ? ([[`FOB value (${cur})`, num(d.fobAmount), false]] as [string, number | null, boolean][]) : []),
    ...(breakup && freight ? ([['Freight', num(d.oceanFreightAmount), false]] as [string, number | null, boolean][]) : []),
    ...(breakup && insurance ? ([['Insurance', num(d.insuranceAmount), false]] as [string, number | null, boolean][]) : []),
    [`Total ${valueTerm(d)} value (${cur})`, num(d.invoiceTotal), true],
  ];
  const n = Math.max(left.length, right.length);
  x.band('Totals', L.c1, L.c2);
  x.band('Value', R.c1, R.c2);
  x.r++;
  for (let i = 0; i < n; i++) {
    const e = left[i];
    const last = i === n - 1;
    const lb = { l: 'thin' as Edge, b: last ? ('thin' as Edge) : undefined, color: LINE };
    const rb = { r: 'thin' as Edge, b: last ? ('thin' as Edge) : undefined, color: LINE };
    if (e && !('text' in e)) {
      x.s.put(x.r, L.c1, L.label, e.k, { color: GRAY, border: lb });
      x.s.put(x.r, L.label + 1, L.c2, e.v, { bold: true, numFmt: e.fmt, h: 'left', border: rb });
    } else {
      x.s.put(x.r, L.c1, L.label, null, { border: lb });
      x.s.put(x.r, L.label + 1, L.c2, null, { border: rb });
    }
    const v = right[i - (n - right.length)]; // keep the total on the last row
    if (v) {
      const [label, amount, total] = v;
      const fill = total ? BAND : undefined;
      x.s.put(x.r, R.c1, 6, label, { bold: total, color: total ? BLUE : GRAY, h: 'right', fill, size: total ? 10.5 : undefined, border: { l: 'thin', b: last ? 'thin' : undefined, color: LINE } });
      x.s.put(x.r, 7, 7, amount, { bold: total, numFmt: MONEY, h: 'right', fill, size: total ? 10.5 : undefined, border: { r: 'thin', b: last ? (total ? 'double' : 'thin') : undefined, color: LINE } });
      if (total) x.s.height(x.r, 19);
    } else {
      x.s.put(x.r, R.c1, 6, null, { border: { l: 'thin', b: last ? 'thin' : undefined, color: LINE } });
      x.s.put(x.r, 7, 7, null, { border: { r: 'thin', b: last ? 'thin' : undefined, color: LINE } });
    }
    x.r++;
  }
  x.gap();

  if (d.amountInWords) {
    x.s.put(x.r, 0, 1, 'Amount in words', { bold: true, fill: SOFT, v: 'center', border: { l: 'thin', t: 'thin', b: 'thin', color: LINE } });
    x.s.put(x.r, 2, 7, str(d.amountInWords).toUpperCase(), { bold: true, wrap: true, fill: SOFT, v: 'center', border: { r: 'thin', t: 'thin', b: 'thin', color: LINE } });
    x.r++;
    x.gap();
  }

  // references on the left, signature on the right
  const top = x.r;
  const refs = vessel
    ? kv([
        ['Bill of lading no.', [d.blNumber, formatDate(d.blDate)].filter(Boolean).join(' / ')],
        ['Shipping bill no.', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')],
        ['Containers', isBreakBulk(d) ? 'BREAK BULK' : d.fcl],
      ]).filter((e) => e && 'k' in e && str(e.v).trim())
    : [];
  refs.forEach((e, i) => {
    if (!e || 'text' in e) return;
    x.s.put(top + i, L.c1, L.label, e.k, { color: GRAY });
    x.s.put(top + i, L.label + 1, L.c2, e.v, { wrap: true });
  });
  const end = d.showSignature ? signatureBox(x, data, top) : top + refs.length;
  x.r = Math.max(end, top + refs.length);
  x.gap();
  terms(x, d.terms);
}

function packingSheet(book: StyledBook, data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  const on = (flag: string) => d[flag] !== false;
  const x = new Layout(book.sheet('Packing list', WIDTHS));
  x.title('PACKING LIST', false);
  x.twoUp(
    { title: 'Exporter', entries: exporterEntries(data) },
    {
      title: 'Invoice details',
      entries: kv([
        ['Invoice no.', d.documentNumber],
        ['Date', formatDate(d.documentDate)],
        ['IEC no.', data.company.iec],
        ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
        ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
      ]),
    },
  );
  x.twoUp(
    { title: 'Consignee', entries: partyEntries(data.parties.consignee ?? data.parties.buyer) },
    { title: 'Buyer (if other than consignee)', entries: data.parties.consignee && data.parties.buyer ? partyEntries(data.parties.buyer) : [{ text: 'Same as consignee', italic: true }] },
  );
  const hs = [...new Set((d.lines as Row[]).map((l) => str(l.hsCode).trim()).filter(Boolean))];
  x.twoUp(
    { title: 'Notify party', entries: partyEntries(data.parties.notify) },
    {
      title: 'Marks & numbers',
      entries: [hs.length ? { text: `HS CODE: ${hs.join(', ')}`, bold: true } : null, ...str(d.marksNumbers).split(/\r?\n/).filter((t) => t.trim()).map((text) => ({ text: text.trim(), bold: true }))].filter(Boolean),
    },
  );
  x.twoUp(
    {
      title: 'Shipping details',
      entries: kv([
        ['Place of pre-receipt', d.placeOfPreReceipt],
        ['Pre-carriage by', d.preCarriageBy],
        ['Country of origin', d.originCountryIdLabel],
        ['Destination country', d.destinationCountryIdLabel],
      ]),
    },
    {
      title: '',
      entries: kv([
        ...(on('includeVessel') ? ([['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
        ['Port of loading', d.portOfLoadingIdLabel],
        ['Port of discharge', d.portOfDischargeIdLabel],
        ['Terms of delivery', d.termsOf || d.incoterm],
        ['Payment', d.paymentTerms || d.paymentTermIdLabel],
      ]),
    },
  );

  // "23 X 20' FCL CONTAINING: / TOTAL 23,000 BAGS ONLY" and the free goods description
  const totalBags = Number(d.totalBags) || 0;
  const breakBulk = isBreakBulk(d);
  const stc = saidToContain(d).replace(/\s*SAID TO CONTAIN$/, '');
  const intro = [breakBulk ? 'BREAK BULK SHIPMENT CONTAINING:' : stc ? `${stc} CONTAINING:` : '', totalBags ? `TOTAL ${totalBags.toLocaleString('en-IN')} BAGS ONLY` : ''].filter(Boolean).join('\n');
  if (intro || str(d.goodsDescription).trim()) {
    x.band('Description of goods');
    x.r++;
    if (intro) {
      x.s.put(x.r, 0, 7, intro, { bold: true, underline: true, wrap: true, size: 10 });
      x.r++;
    }
    if (str(d.goodsDescription).trim()) {
      x.s.put(x.r, 0, 7, str(d.goodsDescription).trim(), { wrap: true });
      x.r++;
    }
    x.gap();
  }

  const cols: Col[] = [
    { c1: 0, c2: 0, title: 'S.No', h: 'center' },
    { c1: 1, c2: 5, title: 'Description of goods' },
    { c1: 6, c2: 6, title: 'Bags', fmt: COUNT },
    { c1: 7, c2: 7, title: 'Net wt (MT)', fmt: MT },
  ];
  goodsTable(x, data, descriptions, cols, (l) => [num(l.noOfBags) || null, num(l.quantityMt)]);
  if (str(d.packingListNote).trim()) x.row(cols, [null, str(d.packingListNote).trim().toUpperCase(), null, null], { cell: [undefined, { bold: true }] });
  x.total(cols, 5, 'TOTAL', [null, null, totalBags, num(d.totalQuantityMt)]);
  x.gap();

  const containers = breakBulk ? [] : ((d.containers as Row[]) ?? []);
  if (breakBulk) {
    x.band('Container details');
    x.r++;
    x.s.put(x.r, 0, 7, 'BREAK BULK  (NO CONTAINERS)', { bold: true, h: 'center', border: { l: 'thin', r: 'thin', b: 'thin', color: LINE } });
    x.r++;
    x.gap();
  } else if (containers.length) {
    x.band(`Container details  (${containers.length})`);
    x.r++;
    const party = data.parties.consignee ?? data.parties.buyer;
    const cc: Col[] = [
      { c1: 0, c2: 0, title: 'S.N.', h: 'center' },
      { c1: 1, c2: 1, title: 'Container no.', h: 'center' },
      { c1: 2, c2: 2, title: 'KLIK seal', h: 'center' },
      { c1: 3, c2: 3, title: 'Line seal', h: 'center' },
      { c1: 4, c2: 4, title: 'Net wt (MT)', fmt: MT },
      { c1: 5, c2: 5, title: 'Gross wt (MT)', fmt: MT },
      { c1: 6, c2: 6, title: 'Total bags', fmt: COUNT },
      { c1: 7, c2: 7, title: sealColumnTitle(party?.name), h: 'center' },
    ];
    x.head(cc);
    containers.forEach((c, i) =>
      x.row(cc, [i + 1, str(c.containerNumber), str(c.sealNumber), str(c.lineSealNumber), num(c.netWeightMt), num(c.grossWeightMt), num(c.totalBags), str(c.buyerSealNumber)], {
        style: i % 2 ? { fill: SOFT } : undefined,
      }),
    );
    x.total(cc, 3, `TOTAL  (${containers.length} container${containers.length === 1 ? '' : 's'})`, [null, null, null, null, sum(containers, 'netWeightMt', 3), sum(containers, 'grossWeightMt', 3), sum(containers, 'totalBags', 0), null]);
    x.gap();
  }

  x.twoUp(
    {
      title: 'Totals',
      entries: [
        { k: 'Total bags', v: totalBags, fmt: COUNT, bold: true },
        { k: 'Total net weight (MT)', v: num(d.totalQuantityMt), fmt: MT, bold: true },
        num(d.totalGrossWtMt) ? { k: 'Total gross weight (MT)', v: num(d.totalGrossWtMt), fmt: MT, bold: true } : null,
      ].filter(Boolean),
    },
    {
      title: 'References',
      entries: kv([
        ['Containers', breakBulk ? 'BREAK BULK' : containers.length ? String(containers.length) : ''],
        ['Bill of lading no.', [d.blNumber, formatDate(d.blDate)].filter(Boolean).join(' / ')],
        ['Shipping bill no.', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')],
      ]),
    },
  );

  const top = x.r;
  x.s.put(top, L.c1, L.c2, 'Declaration', { bold: true, underline: true });
  x.s.put(top + 1, L.c1, L.c2, 'We declare that this packing list shows the actual weight of the goods described and that all the particulars are true and correct.', { wrap: true });
  x.r = d.showSignature ? signatureBox(x, data, top) : top + 2;
}

/**
 * The .xlsx bytes and file name for one commercial invoice: `document` = the invoice and its packing
 * list (two sheets), `packing-list` = the packing list alone.
 */
export async function documentExcel(tx: Tx, ctx: RequestContext, key: string, id: string, kind: 'document' | 'packing-list' = 'document'): Promise<{ filename: string; body: Buffer }> {
  if (key !== 'commercialInvoices') throw badRequest('Excel export is available for commercial invoices', 'Open a commercial invoice and use Excel there.');
  const data = await loadPrintData(tx, ctx, key, id);
  const descriptions = await productTexts(tx, data.doc.lines);
  const book = new StyledBook();
  if (kind === 'document') invoiceSheet(book, data, descriptions);
  packingSheet(book, data, descriptions);
  const safe = str(data.doc.documentNumber).replace(/[^A-Za-z0-9-]+/g, '_');
  return { filename: `${kind === 'document' ? 'Commercial_Invoice' : 'Packing_List'}_${safe}.xlsx`, body: book.toBuffer() };
}
