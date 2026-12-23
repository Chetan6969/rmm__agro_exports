/**
 * Print-ready A4 PDFs for sales documents (layouts ported from the PR's PdfService).
 *
 * Everything printed comes from the database: the company profile (legal name, address,
 * registrations, logo or letterhead, signature, seal, signatory) and the document itself.
 * Nothing is hard-coded; a missing value prints as "-" or its block is left out.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { add, BUYER_PO, containerCount, fillTemplate, isBreakBulk, formatAmount, round, sealColumnTitle, valueTerm, type DocDef } from '@rmm/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import PDFDocument from 'pdfkit';
import { config } from '../../config.js';
import type { Tx } from '../../db/client.js';
import { files, masterTables } from '../../db/schema/index.js';
import type { RequestContext } from '../../core/context.js';
import { getDocument, resolveDoc } from './documents.service.js';

type Row = Record<string, unknown>;
type Doc = PDFKit.PDFDocument;

export const LEFT = 36;
export const RIGHT = 559;
export const MIDX = 300;
export const BOTTOM = 842 - 70; // keep clear of the footer
export const GRAY = '#555555';
export const DARK = '#111111';
export const ACCENT = '#13529c';
export const RULE = '#b7c6da';

// ------------------------------------------------------------------ data
export interface Party {
  name: string;
  lines: string[];
}

export interface Images {
  logo: Buffer | null;
  letterhead: Buffer | null;
  footer: Buffer | null;
  signature: Buffer | null;
  seal: Buffer | null;
}

export interface PrintData {
  def: DocDef;
  doc: Row & { lines: Row[]; terms: Row[]; containers: Row[] };
  company: Row;
  companyLines: string[];
  images: Images;
  parties: { buyer: Party | null; consignee: Party | null; notify: Party | null };
  bank: Row | null;
  currency: { code: string; symbol: string };
  companyCountry: string | null;
}

/** Text for print: tabs, stray carriage returns and control characters (from pasted Excel text) become spaces. */
export const str = (v: unknown) =>
  v === null || v === undefined ? '' : String(v).replace(/\r\n?/g, '\n').replace(/[\t\v\f\u00a0\u0000-\u0008\u000e-\u001f]/g, ' ');
const dash = (v: unknown) => str(v).trim() || '-';

export function formatDate(v: unknown): string {
  const s = str(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return new Date(`${s}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Image bytes for a stored file, if it is a PNG or JPEG (the formats PDFKit can embed). */
export async function image(tx: Tx, id: unknown): Promise<Buffer | null> {
  if (typeof id !== 'string') return null;
  const [f] = await tx.select().from(files).where(eq(files.id, id));
  if (!f || !['image/png', 'image/jpeg'].includes(f.mimeType)) return null;
  const abs = path.resolve(config.storageDir, f.storagePath);
  if (!abs.startsWith(config.storageDir + path.sep)) return null;
  return readFile(abs).catch(() => null);
}

async function partyOf(tx: Tx, id: unknown): Promise<Party | null> {
  if (typeof id !== 'string') return null;
  const c = masterTables.customers;
  const [p] = (await tx.select().from(c).where(eq(c.id, id))) as Row[];
  if (!p) return null;
  const country = await nameOf(tx, 'countries', p.countryId);
  return {
    name: str(p.name),
    lines: [str(p.address), [p.city, country].filter(Boolean).join(', '), p.taxId ? `VAT / Tax No.: ${p.taxId}` : '', p.phone ? `Tel: ${p.phone}` : '', p.email ? str(p.email) : '']
      .flatMap((l) => l.split(/\r?\n/))
      .map((l) => l.trim())
      .filter(Boolean),
  };
}

/** A party typed as free text on the document (no customer record): print the text as the name. */
function textParty(text: unknown): Party | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const [name, ...rest] = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return { name, lines: rest };
}

async function nameOf(tx: Tx, entity: string, id: unknown): Promise<string | null> {
  if (typeof id !== 'string') return null;
  const t = masterTables[entity];
  const [r] = await tx.select({ name: t.name }).from(t).where(eq(t.id, id));
  return (r?.name as string) ?? null;
}

export async function loadPrintData(tx: Tx, ctx: RequestContext, key: string, id: string): Promise<PrintData> {
  const { def } = resolveDoc(key);
  const doc = (await getDocument(tx, ctx, key, id, 'print')) as PrintData['doc'];
  const co = masterTables.companies;
  const [company] = (await tx.select().from(co).where(eq(co.id, ctx.companyId!))) as Row[];
  const companyCountry = await nameOf(tx, 'countries', company.countryId);
  // Exporter block shows name + address + GSTIN/Email/Phone; the footer still repeats the full contacts (IEC, website) too.
  const companyLines = [
    str(company.addressLine1),
    str(company.addressLine2),
    [company.city, company.state, company.pincode].filter(Boolean).join(', '),
    companyCountry ?? '',
    company.gstin ? `GSTIN: ${str(company.gstin)}` : '',
    company.email ? `Email: ${str(company.email)}` : '',
    company.phone ? `Phone: ${str(company.phone)}` : '',
  ].filter((l) => l.trim());

  const [logo, letterhead, footer, signature, seal] = await Promise.all(
    [company.logoFileId, company.letterheadFileId, company.footerFileId, company.signatureFileId, company.sealFileId].map((fid) => image(tx, fid)),
  );
  let bank: Row | null = null;
  if (typeof doc.bankAccountId === 'string') {
    const b = masterTables.bankAccounts;
    [bank] = (await tx.select().from(b).where(and(eq(b.id, doc.bankAccountId), isNull(b.deletedAt)))) as Row[];
  } else if (typeof doc.bankAccountIdText === 'string' && doc.bankAccountIdText.trim()) {
    bank = { freeText: doc.bankAccountIdText.trim() }; // typed on the document, not a bank-account record
  }
  const cur = masterTables.currencies;
  const [currency] = typeof doc.currencyId === 'string' ? await tx.select({ code: cur.code, symbol: cur.symbol }).from(cur).where(eq(cur.id, doc.currencyId)) : [];
  return {
    def,
    doc,
    company,
    companyLines,
    companyCountry,
    images: { logo, letterhead, footer, signature, seal },
    parties: {
      buyer: (await partyOf(tx, doc.buyerId)) ?? textParty(doc.buyerIdText),
      consignee: (await partyOf(tx, doc.consigneeId)) ?? textParty(doc.consigneeIdText),
      notify: (await partyOf(tx, doc.notifyPartyId)) ?? textParty(doc.notifyPartyIdText),
    },
    bank: bank ?? null,
    currency: { code: str(currency?.code) || '', symbol: str(currency?.symbol) || str(currency?.code) },
  };
}

/** Group the lines by product card (packGroup); unset/0 groups stay as their own single line. */
export function groupLines(lines: Row[]): Row[][] {
  const groups: Row[][] = [];
  const byKey = new Map<number, Row[]>();
  let auto = -1;
  for (const l of lines) {
    const g = Number(l.packGroup) || 0;
    const k = g > 0 ? g : auto--;
    let arr = byKey.get(k);
    if (!arr) {
      arr = [];
      byKey.set(k, arr);
      groups.push(arr);
    }
    arr.push(l);
  }
  return groups;
}

/** Product master descriptions for printed lines (name + "description on documents"). */
export async function productTexts(tx: Tx, lines: Row[]): Promise<Map<string, string>> {
  const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => typeof x === 'string'))];
  if (!ids.length) return new Map();
  const p = masterTables.products;
  const rows = await tx.select({ id: p.id, d: p.invoiceDescription }).from(p).where(inArray(p.id, ids));
  return new Map(rows.filter((r) => r.d).map((r) => [r.id as string, r.d as string]));
}

// ------------------------------------------------------------------ drawing helpers
export class Writer {
  y = 0;
  /** When false, the signature and seal images are left off (a certificate the user chose to leave unsigned). */
  showSignature = true;
  constructor(
    readonly pdf: Doc,
    readonly data: PrintData,
    /** Printed at the top of each page; a certificate set changes it per section. */
    public title: string,
  ) {}

  /** Each image is embedded once and reused on every page (a 12-page certificate set stays small). */
  private opened = new Map<Buffer, unknown>();
  private img(b: Buffer): Buffer {
    let o = this.opened.get(b);
    if (!o) {
      o = (this.pdf as Doc & { openImage(src: Buffer): unknown }).openImage(b);
      this.opened.set(b, o);
    }
    return o as Buffer;
  }

  /** Starts a new page with the header when fewer than `need` points are left. */
  ensure(need: number) {
    if (this.y + need > BOTTOM) {
      this.pdf.addPage();
      this.header(true);
    }
  }

  header(continued = false) {
    const { pdf, data } = this;
    const { letterhead, logo } = data.images;
    let y = 30;
    if (letterhead) {
      // Span the full content column (same left/right margin as the body), proportional height.
      const w = RIGHT - LEFT;
      let h = 96;
      try {
        // openImage exists in PDFKit but is missing from @types/pdfkit
        const img = (pdf as Doc & { openImage(src: Buffer): { width: number; height: number } }).openImage(letterhead);
        h = Math.min((img.height / img.width) * w, 150);
      } catch {
        /* keep the default height */
      }
      pdf.image(this.img(letterhead), LEFT, y, { fit: [w, h], align: 'center' });
      y += h + 16; // clear space under the letterhead, above the title
    } else if (logo) {
      pdf.image(this.img(logo), RIGHT - 120, y, { fit: [120, 54], align: 'right' });
    }
    // with a logo top-right the title keeps clear of it (still centred on the page)
    const inset = !letterhead && logo ? 125 : 0;
    pdf.font('Helvetica-Bold').fontSize(15).fillColor(DARK).text(this.title + (continued ? ' (continued)' : ''), LEFT + inset, letterhead ? y : 40, { width: RIGHT - LEFT - inset * 2, align: 'center' });
    // more breathing room under the title on letterhead documents (certificates)
    this.y = Math.max(pdf.y + (letterhead ? 18 : 6), letterhead ? y : 90);
    if (continued) {
      pdf.font('Helvetica').fontSize(8).fillColor(GRAY).text(`${data.def.label} ${data.doc.documentNumber}`, LEFT, this.y, { width: RIGHT - LEFT, align: 'center' });
      this.y = pdf.y + 8;
    }
  }

  heading(text: string, x: number, w: number, y = this.y): number {
    this.pdf.font('Helvetica-Bold').fontSize(8).fillColor(ACCENT).text(text, x, y, { width: w });
    const ly = this.pdf.y + 2;
    this.pdf.moveTo(x, ly).lineTo(x + w, ly).lineWidth(0.5).stroke(RULE);
    return ly + 3;
  }

  rule(color = '#999999', width = 0.6) {
    this.pdf.moveTo(LEFT, this.y).lineTo(RIGHT, this.y).lineWidth(width).stroke(color);
  }

  kv(rows: [string, unknown][], x: number, w: number, y: number, labelW = 100): number {
    let ry = y;
    for (const [k, v] of rows) {
      this.pdf.font('Helvetica').fontSize(8).fillColor(GRAY).text(k, x, ry, { width: labelW });
      this.pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text(dash(v), x + labelW + 6, ry, { width: w - labelW - 6 });
      ry = Math.max(this.pdf.y, ry + 12);
    }
    return ry;
  }

  party(title: string, p: Party | null, x: number, w: number, y: number): number {
    let py = this.heading(title, x, w, y);
    if (!p) {
      this.pdf.font('Helvetica').fontSize(8.3).fillColor(GRAY).text('-', x, py);
      return this.pdf.y;
    }
    this.pdf.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text(p.name, x, py, { width: w });
    py = this.pdf.y + 1;
    this.pdf.font('Helvetica').fontSize(8.2).fillColor(DARK).text(p.lines.join('\n'), x, py, { width: w, lineGap: 1 });
    return this.pdf.y;
  }

  exporter(x: number, w: number, y: number, title = 'EXPORTER'): number {
    const { company, companyLines } = this.data;
    let ey = this.heading(title, x, w, y);
    this.pdf.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text(str(company.legalName) || str(company.name), x, ey, { width: w });
    ey = this.pdf.y + 1;
    this.pdf.font('Helvetica').fontSize(8.2).fillColor(DARK).text(companyLines.join('\n'), x, ey, { width: w, lineGap: 1 });
    return this.pdf.y;
  }

  terms(terms: Row[], title = 'TERMS & CONDITIONS') {
    if (!terms.length) return;
    this.ensure(40);
    this.y = this.heading(title, LEFT, RIGHT - LEFT) + 1;
    this.pdf.font('Helvetica').fontSize(7.8).fillColor(DARK);
    terms.forEach((t, i) => {
      const text = `${i + 1}. ${str(t.content)}`;
      this.ensure(this.pdf.heightOfString(text, { width: RIGHT - LEFT }) + 2);
      this.pdf.font('Helvetica').fontSize(7.8).fillColor(DARK).text(text, LEFT, this.y, { width: RIGHT - LEFT });
      this.y = this.pdf.y + 2;
    });
    this.y += 6;
  }

  /** "For COMPANY" + signature and seal images + signatory name/designation. */
  signature(x: number, w: number, y: number): number {
    const { company, images } = this.data;
    const { pdf } = this;
    pdf.font('Helvetica-Bold').fontSize(8).fillColor(DARK).text(`For ${(str(company.legalName) || str(company.name)).toUpperCase()}`, x, y, { width: w, align: 'center' });
    const top = pdf.y + 4;
    const boxH = 56;
    if (this.showSignature && images.seal) pdf.image(this.img(images.seal), x + w / 2 - 75, top - 4, { fit: [64, 64] });
    if (this.showSignature && images.signature) pdf.image(this.img(images.signature), x + w / 2 - 50, top, { fit: [130, boxH - 8], align: 'center', valign: 'center' });
    let sy = top + boxH;
    if (company.signatoryName) {
      pdf.font('Helvetica-Bold').fontSize(8).fillColor(DARK).text(str(company.signatoryName), x, sy, { width: w, align: 'center' });
      sy = pdf.y;
    }
    const designation = str(company.signatoryDesignation) || 'Authorised Signatory';
    // a signatory named "Authorised Signatory" should not print the same words twice
    if (designation.trim().toLowerCase() !== str(company.signatoryName).trim().toLowerCase()) {
      pdf.font('Helvetica').fontSize(7.5).fillColor(GRAY).text(designation, x, sy, { width: w, align: 'center' });
    }
    return pdf.y;
  }

  /** Faint diagonal watermark (e.g. DRAFT) across every page. */
  watermark(text: string) {
    const { pdf } = this;
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      pdf.save();
      pdf.rotate(-45, { origin: [297, 421] });
      pdf.font('Helvetica-Bold').fontSize(90).fillColor('#e23b3b').opacity(0.1).text(text, 0, 380, { width: 594, align: 'center' });
      pdf.opacity(1).restore();
    }
  }

  /** Company footer (name, address, contacts) on every page, plus page numbers. */
  footers() {
    const { pdf, data } = this;
    const { company, companyCountry } = data;
    const name = str(company.legalName) || str(company.name);
    const address = [str(company.addressLine1), str(company.addressLine2), [company.city, company.state, company.pincode].map(str).filter(Boolean).join(', '), companyCountry ?? '']
      .map((l) => l.trim())
      .filter(Boolean)
      .join(', ');
    const contacts = [
      company.email ? `Email: ${str(company.email)}` : '',
      company.website ? `Web: ${str(company.website).replace(/^https?:\/\//i, '').replace(/\/+$/, '')}` : '',
      company.phone ? `Phone: ${str(company.phone)}` : '',
      company.gstin ? `GSTIN: ${str(company.gstin)}` : '',
      company.iec ? `IEC: ${str(company.iec)}` : '',
    ]
      .filter(Boolean)
      .join('    |    ');
    const range = pdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      pdf.switchToPage(i);
      // footers sit inside the bottom margin; without this PDFKit would start a new page
      pdf.page.margins.bottom = 0;
      const page = `Page ${i - range.start + 1} of ${range.count}`;
      if (data.images.footer) {
        pdf.image(this.img(data.images.footer), LEFT, 842 - 58, { fit: [RIGHT - LEFT, 34], align: 'center' });
        pdf.font('Helvetica').fontSize(7).fillColor(GRAY).text(page, LEFT, 842 - 18, { width: RIGHT - LEFT, align: 'right', lineBreak: false });
        continue;
      }
      let fy = 842 - 64;
      pdf.moveTo(LEFT, fy - 5).lineTo(RIGHT, fy - 5).lineWidth(0.5).stroke(RULE);
      pdf.font('Helvetica-Bold').fontSize(8).fillColor(DARK).text(name, LEFT, fy, { width: RIGHT - LEFT, align: 'center', lineBreak: false });
      fy = pdf.y + 1;
      if (address) {
        pdf.font('Helvetica').fontSize(6.6).fillColor(GRAY).text(address, LEFT, fy, { width: RIGHT - LEFT, align: 'center', lineBreak: false });
        fy = pdf.y + 1;
      }
      if (contacts) {
        // one line: shrink the type a little when email + website + phone + registrations run long
        pdf.font('Helvetica').fontSize(6.6);
        const fit = Math.max(5.4, Math.min(6.6, (6.6 * (RIGHT - LEFT)) / pdf.widthOfString(contacts)));
        pdf.fontSize(fit).fillColor(GRAY).text(contacts, LEFT, fy, { width: RIGHT - LEFT, align: 'center', lineBreak: false });
        fy = pdf.y + 1;
      }
      pdf.font('Helvetica').fontSize(6.6).fillColor(GRAY).text(page, LEFT, fy + 1, { width: RIGHT - LEFT, align: 'center', lineBreak: false });
    }
  }
}

/** Several titled sections in one PDF (a certificate set): each starts on a new page with its own title. */
export function renderSections(data: PrintData, sections: { title: string; build: (w: Writer, pdf: Doc) => void; signature?: boolean }[], docTitle: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: docTitle, Author: str(data.company.legalName) } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    try {
      const w = new Writer(pdf, data, sections[0]?.title ?? docTitle);
      sections.forEach((sec, i) => {
        if (i > 0) pdf.addPage();
        w.title = sec.title;
        w.showSignature = sec.signature !== false;
        w.header();
        sec.build(w, pdf);
      });
      w.footers();
      pdf.end();
    } catch (e) {
      reject(e);
    }
  });
}

function render(build: (w: Writer, pdf: Doc) => void, data: PrintData, title: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: `${title} ${str(data.doc.documentNumber)}`, Author: str(data.company.legalName) } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    try {
      const w = new Writer(pdf, data, title);
      w.header();
      build(w, pdf);
      w.footers();
      pdf.end();
    } catch (e) {
      reject(e);
    }
  });
}

/**
 * "AD230325026009I DATE-28/03/2025" while "Include LUT" is ticked. A blank number / date on the
 * invoice falls back to the company master's LUT; nothing is printed when neither has a number.
 */
export function lutRow(doc: Row, company: Row): [string, unknown][] {
  if (doc.includeLut === false) return [];
  const no = str(doc.lutNumber).trim() || str(company.lutNo).trim();
  if (!no) return [];
  const date = str(doc.lutDate) || (str(doc.lutNumber).trim() ? '' : str(company.lutDate));
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return [['LUT no. & date', m ? `${no.toUpperCase()} DATE-${m[3]}/${m[2]}/${m[1]}` : no.toUpperCase()]];
}

/**
 * "23 X 20' FCL SAID TO CONTAIN", from the number of containers and the container size
 * (20 or 40 ft, 20 by default).
 */
export function saidToContain(doc: Row & { containers?: Row[] }): string {
  if (isBreakBulk(doc)) return 'BREAK BULK';
  const containers = (doc.containers as Row[]) ?? [];
  // Use the editable "No. of containers" box if filled; otherwise the count worked out from
  // each packing's weight and its per-container capacity; otherwise the packing-list count.
  const manual = Number(doc.noOfContainers);
  const count = (manual > 0 ? manual : containerCount((doc.lines as Row[]) ?? [])) || containers.length;
  const feet = /40/.test(str(doc.containerSize)) ? 40 : 20;
  return count ? `${count} X ${feet}' FCL SAID TO CONTAIN` : '';
}

/**
 * Goods table shared by PI and commercial invoice. Lines are grouped by product card
 * (a product can ship in several packings); each packing prints its own HS code, bags,
 * quantity, rate and amount under the product heading.
 */
function goodsTable(w: Writer, data: PrintData, descriptions: Map<string, string>, opts: { qtyLabel: string; showBags?: boolean; amounts?: boolean }) {
  const { pdf } = w;
  const cur = data.currency.code;
  const showBags = opts.showBags !== false;
  const amounts = opts.amounts !== false; // the packing list prints bags and weight only
  // Evenly pitched columns (62 pt apart) with the HS-code column removed; the number columns
  // are right-aligned and spread across the right half instead of bunched together.
  const col = amounts ? { sno: LEFT, desc: LEFT + 22, bags: 311, qty: 373, rate: 435, amt: 497 } : { sno: LEFT, desc: LEFT + 22, bags: 405, qty: 487, rate: 0, amt: 0 };
  const NW = 58; // right-aligned number width
  const descW = col.bags - col.desc - 8;
  const packW = col.bags - (col.desc + 8) - 8;
  const head = () => {
    pdf.font('Helvetica-Bold').fontSize(7.8).fillColor(GRAY);
    pdf.text('S.No', col.sno, w.y, { width: 20 });
    pdf.text('Description of goods', col.desc, w.y, { width: descW });
    if (showBags) pdf.text('Bags', col.bags, w.y, { width: NW, align: 'right' });
    pdf.text(opts.qtyLabel, col.qty, w.y, { width: amounts ? NW : RIGHT - col.qty, align: 'right' });
    if (amounts) {
      pdf.text(`Rate ${cur}/MT`, col.rate, w.y, { width: NW, align: 'right' });
      pdf.text(`Amount ${cur}`, col.amt, w.y, { width: RIGHT - col.amt, align: 'right' });
    }
    w.y = pdf.y + 3;
    w.rule('#6f7f93', 0.7);
    w.y += 4;
  };
  const figures = (l: Row, amt: unknown, top: number) => {
    pdf.font('Helvetica').fontSize(8.3).fillColor(DARK);
    if (showBags) pdf.text(Number(l.noOfBags) > 0 ? (amounts ? String(l.noOfBags) : formatAmount(String(l.noOfBags), 0)) : '-', col.bags, top, { width: NW, align: 'right' });
    pdf.text(round(str(l.quantityMt), 3), col.qty, top, { width: amounts ? NW : RIGHT - col.qty, align: 'right' });
    if (!amounts) return;
    pdf.text(formatAmount(str(l.ratePerMt)), col.rate, top, { width: NW, align: 'right' });
    pdf.text(formatAmount(str(amt)), col.amt, top, { width: RIGHT - col.amt, align: 'right' });
  };
  const packLabel = (l: Row) => [l.packingText ? `Packing: ${str(l.packingText)}` : l.packingTypeIdLabel ? `Packing: ${str(l.packingTypeIdLabel)}` : '', str(l.packingNote)].filter(Boolean).join('\n');

  // Product heading: name (bold) → brand (bold) → master description / spec / crop year.
  // The product itself carries no serial number; each packing under it is numbered instead.
  // (HS code is printed once, just above the total net weight — not inside the table.)
  const describe = (main: Row, x: number, width: number): number => {
    pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(str(main.productIdLabel), x, pdf.y, { width });
    if (str(main.brand).trim()) pdf.font('Helvetica-Bold').fontSize(7.8).fillColor(DARK).text(`Brand: ${str(main.brand).trim()}`, x, pdf.y, { width });
    const rest = [descriptions.get(str(main.productId)), str(main.specifications), main.cropYear ? `Crop year: ${main.cropYear}` : ''].filter(Boolean).join('\n');
    if (rest) pdf.font('Helvetica').fontSize(7.5).fillColor(GRAY).text(rest, x, pdf.y, { width });
    return pdf.y;
  };
  const headingHeight = (main: Row, width: number): number => {
    let h = pdf.font('Helvetica-Bold').fontSize(8.5).heightOfString(str(main.productIdLabel), { width });
    if (str(main.brand).trim()) h += pdf.font('Helvetica-Bold').fontSize(7.8).heightOfString(`Brand: ${str(main.brand).trim()}`, { width });
    const rest = [descriptions.get(str(main.productId)), str(main.specifications), main.cropYear ? `Crop year: ${main.cropYear}` : ''].filter(Boolean).join('\n');
    if (rest) h += pdf.font('Helvetica').fontSize(7.5).heightOfString(rest, { width });
    return h;
  };

  w.ensure(60);
  head();
  for (const group of groupLines(data.doc.lines)) {
    const main = group[0];
    if (w.y + headingHeight(main, descW) + group.length * 14 + 12 > BOTTOM) {
      pdf.addPage();
      w.header(true);
      head();
    }
    pdf.y = w.y;
    w.y = describe(main, col.desc, descW) + 3;
    // one numbered row per packing (bags / net weight / rate / amount)
    for (const [j, l] of group.entries()) {
      if (w.y + 16 > BOTTOM) {
        pdf.addPage();
        w.header(true);
        head();
      }
      const ry = w.y;
      pdf.font('Helvetica-Bold').fontSize(8).fillColor(DARK).text(String(j + 1), col.sno, ry, { width: 20 });
      pdf.font('Helvetica').fontSize(8).fillColor(DARK).text(packLabel(l) || 'Packing', col.desc + 8, ry, { width: packW });
      const bottom = pdf.y;
      figures(l, l.amount, ry);
      w.y = Math.max(bottom, ry + 12) + 3;
    }
    w.y += 4;
  }
  w.rule('#6f7f93', 0.7);
  w.y += 6;
}

function totalsBlock(w: Writer, rows: [string, string, boolean?][]) {
  w.ensure(rows.length * 14 + 10);
  for (const [k, v, bold] of rows) {
    w.pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 9.5 : 8.4).fillColor(DARK).text(k, 330, w.y, { width: 150 });
    w.pdf.text(v, 470, w.y, { width: RIGHT - 470, align: 'right' });
    w.y += bold ? 16 : 13;
  }
}

function words(w: Writer, text: unknown) {
  if (!text) return;
  w.ensure(24);
  w.pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text('AMOUNT IN WORDS: ', LEFT, w.y, { continued: true, width: RIGHT - LEFT }).font('Helvetica').text(str(text));
  w.y = w.pdf.y + 8;
}

function bankBlock(w: Writer, bank: Row | null, x: number, width: number, y: number): number {
  const by = w.heading('BANK DETAILS (FOR REMITTANCE)', x, width, y);
  if (!bank) return w.kv([['Bank', '-']], x, width, by, 80);
  if (bank.freeText) return w.kv([['Bank', bank.freeText]], x, width, by, 80);
  return w.kv(
    [
      ['Beneficiary', bank.accountName],
      ['Bank', [bank.bankName, bank.branch].filter(Boolean).join(', ')],
      ['Account no.', bank.accountNumber],
      ['SWIFT', bank.swiftCode],
      ...(bank.ifsc ? ([['IFSC', bank.ifsc]] as [string, unknown][]) : []),
      ...(bank.adCode ? ([['AD code', bank.adCode]] as [string, unknown][]) : []),
      ...(bank.iban ? ([['IBAN', bank.iban]] as [string, unknown][]) : []),
      ...(bank.intermediaryBank ? ([['Intermediary bank', bank.intermediaryBank]] as [string, unknown][]) : []),
    ],
    x,
    width,
    by,
    80,
  );
}

// ------------------------------------------------------------------ documents
function proforma(data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  // an order taken from the buyer's own PO prints as an order confirmation, not a proforma invoice
  const isPo = d.orderSource === BUYER_PO;
  return render(
    (w) => {
      const ey = w.exporter(LEFT, 250, w.y);
      const dy = w.kv(
        [
          [isPo ? 'Order no.' : 'PI no.', d.documentNumber],
          [isPo ? 'Order date' : 'PI date', formatDate(d.documentDate)],
          ...(d.buyerPoRef ? ([["Buyer's PO / ref", d.buyerPoRef]] as [string, unknown][]) : []),
          ...(d.poDate ? ([['PO date', formatDate(d.poDate)]] as [string, unknown][]) : []),
          ...(d.showLcDetails ? ([['LC no.', d.lcNumber], ['LC date', formatDate(d.lcDate)]] as [string, unknown][]) : []),
          ['Currency', data.currency.code],
          ['Incoterm', d.incoterm],
          ['Payment terms', d.paymentTerms || d.paymentTermIdLabel],
        ],
        MIDX,
        RIGHT - MIDX,
        w.heading(isPo ? 'ORDER DETAILS' : 'PROFORMA INVOICE DETAILS', MIDX, RIGHT - MIDX),
        90,
      );
      w.y = Math.max(ey, dy) + 8;
      const cY = w.party('BUYER', data.parties.buyer, LEFT, 250, w.y);
      const bY = w.party('CONSIGNEE', data.parties.consignee ?? data.parties.buyer, MIDX, RIGHT - MIDX, w.y);
      w.y = Math.max(cY, bY) + 8;
      if (d.showNotifyParty && data.parties.notify) w.y = w.party('NOTIFY PARTY', data.parties.notify, LEFT, 250, w.y) + 8;
      if (d.showShippingDetails) {
        w.ensure(70);
        const sy = w.heading('SHIPPING DETAILS', LEFT, RIGHT - LEFT);
        const l = w.kv([['Country of origin', d.originCountryIdLabel], ['Port of loading', d.portOfLoadingIdLabel], ['Mode of shipment', d.modeOfShipment]], LEFT, 250, sy);
        const r = w.kv([['Destination country', d.destinationCountryIdLabel], ['Port of discharge', d.portOfDischargeIdLabel], ['Final destination', d.finalDestination], ['Shipment', d.deliveryTimeline]], MIDX, RIGHT - MIDX, sy);
        w.y = Math.max(l, r) + 8;
      }
      if (d.showSpecification && (d.specVariety || d.specAvgLengthMm || d.specMoisturePct || d.specBrokenPct || d.specCropYear || d.brand)) {
        w.ensure(60);
        const sy = w.heading('SPECIFICATION', LEFT, RIGHT - LEFT);
        const l = w.kv([['Variety & grade', d.specVariety], ['Avg. grain length', d.specAvgLengthMm ? `${d.specAvgLengthMm} mm` : ''], ['Crop year', d.specCropYear]], LEFT, 250, sy);
        const r = w.kv([['Moisture (max)', d.specMoisturePct ? `${d.specMoisturePct}%` : ''], ['Broken (max)', d.specBrokenPct ? `${d.specBrokenPct}%` : ''], ['Brand / blend', [d.brand, d.blend].filter(Boolean).join(' / ')]], MIDX, RIGHT - MIDX, sy);
        w.y = Math.max(l, r) + 8;
      }
      goodsTable(w, data, descriptions, { qtyLabel: 'Qty (MT)' });
      w.pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(`Total quantity: ${round(str(d.totalQuantityMt), 3)} MT`, LEFT, w.y, { width: 260 });
      totalsBlock(w, [
        [`${d.incoterm} goods value`, formatAmount(str(d.goodsAmount))],
        ...(Number(d.freightAmount) ? ([['Freight', formatAmount(str(d.freightAmount))]] as [string, string][]) : []),
        ...(Number(d.insuranceAmount) ? ([['Insurance', formatAmount(str(d.insuranceAmount))]] as [string, string][]) : []),
        ...(Number(d.discountAmount) ? ([['Discount (-)', formatAmount(str(d.discountAmount))]] as [string, string][]) : []),
        [`TOTAL (${data.currency.code})`, formatAmount(str(d.grandTotal)), true],
      ]);
      words(w, d.amountInWords);
      if (d.showBankDetails) {
        w.ensure(80);
        w.y = bankBlock(w, data.bank, LEFT, RIGHT - LEFT, w.y) + 8;
      }
      if (d.showTermsConditions) w.terms(d.terms);
      if (d.showSignatureBlock) {
        w.ensure(110);
        const top = w.y + 6;
        w.pdf.font('Helvetica').fontSize(8).fillColor(DARK).text(`Accepted by: ${data.parties.buyer?.name ?? ''}`, LEFT, top, { width: 250 });
        w.pdf.font('Helvetica').fontSize(7.5).fillColor(GRAY).text('Signature, name and company stamp', LEFT, top + 70, { width: 250 });
        w.y = w.signature(MIDX, RIGHT - MIDX, top) + 6;
      }
    },
    data,
    isPo ? 'ORDER CONFIRMATION' : 'PROFORMA INVOICE',
  );
}

function productionOrder(data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  return render(
    (w) => {
      const ey = w.exporter(LEFT, 250, w.y);
      const ry = w.kv(
        [
          ['Order no.', d.documentNumber],
          ['Date', formatDate(d.documentDate)],
          ['Against PI', d.proformaInvoiceIdLabel],
          ['Mill / supplier', d.supplierIdLabel],
          ['Buyer', d.buyerIdLabel],
          ["Buyer's PO", d.buyerPoRef],
          ['Dispatch by', formatDate(d.dispatchSchedule)],
        ],
        MIDX,
        RIGHT - MIDX,
        w.heading('PRODUCTION ORDER DETAILS', MIDX, RIGHT - MIDX),
        90,
      );
      w.y = Math.max(ey, ry) + 8;
      w.ensure(60);
      const sy = w.heading('SPECIFICATION', LEFT, RIGHT - LEFT);
      const l = w.kv([['Variety & grade', d.specVariety], ['Avg. grain length', d.specAvgLengthMm ? `${d.specAvgLengthMm} mm` : ''], ['Crop year', d.specCropYear]], LEFT, 250, sy);
      const r = w.kv([['Moisture (max)', d.specMoisturePct ? `${d.specMoisturePct}%` : ''], ['Broken (max)', d.specBrokenPct ? `${d.specBrokenPct}%` : ''], ['Brand', d.brand]], MIDX, RIGHT - MIDX, sy);
      w.y = Math.max(l, r) + 8;

      const { pdf } = w;
      const col = { sno: LEFT, desc: LEFT + 24, pack: 330, bags: 430, qty: 490 };
      const head = () => {
        pdf.font('Helvetica-Bold').fontSize(8).fillColor(GRAY);
        pdf.text('S.No', col.sno, w.y, { width: 22 });
        pdf.text('Variety / description', col.desc, w.y);
        pdf.text('Packing', col.pack, w.y, { width: 96 });
        pdf.text('Bags', col.bags, w.y, { width: 55, align: 'right' });
        pdf.text('Net (MT)', col.qty, w.y, { width: RIGHT - col.qty, align: 'right' });
        w.y = pdf.y + 3;
        w.rule('#777777');
        w.y += 4;
      };
      w.ensure(50);
      head();
      for (const [i, it] of d.lines.entries()) {
        const extra = [descriptions.get(str(it.productId)), str(it.specifications), it.brokenBelow ? 'Broken below specification' : ''].filter(Boolean).join('\n');
        if (w.y + 30 > BOTTOM) {
          pdf.addPage();
          w.header(true);
          head();
        }
        const top = w.y;
        pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(String(i + 1), col.sno, top, { width: 22 });
        pdf.text(str(it.productIdLabel), col.desc, top, { width: col.pack - col.desc - 6 });
        if (extra) pdf.font('Helvetica').fontSize(7.5).fillColor(GRAY).text(extra, col.desc, pdf.y, { width: col.pack - col.desc - 6 });
        const bottom = pdf.y;
        pdf.font('Helvetica').fontSize(8.5).fillColor(DARK);
        pdf.text(str(it.packingText) || str(it.packingTypeIdLabel) || '-', col.pack, top, { width: 96 });
        const packBottom = pdf.y;
        pdf.text(String(it.noOfBags ?? 0), col.bags, top, { width: 55, align: 'right' });
        pdf.text(round(str(it.quantityMt), 3), col.qty, top, { width: RIGHT - col.qty, align: 'right' });
        w.y = Math.max(bottom, packBottom, top + 12) + 4;
      }
      w.rule('#777777');
      w.y += 5;
      pdf.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text(`Total quantity: ${round(str(d.totalQuantityMt), 3)} MT     Total bags: ${d.totalBags}`, LEFT, w.y);
      w.y = pdf.y + 10;
      const instructions = [
        d.millingInstructions ? `Milling: ${d.millingInstructions}` : '',
        d.packagingInstructions ? `Packaging: ${d.packagingInstructions}` : '',
        d.transport || d.vehicleNo ? `Transport: ${[d.transport, d.vehicleNo].filter(Boolean).join(' / ')}` : '',
        d.orderRemark ? `Remarks: ${d.orderRemark}` : '',
      ].filter(Boolean);
      if (instructions.length) {
        w.ensure(40);
        w.y = w.heading('INSTRUCTIONS', LEFT, RIGHT - LEFT);
        pdf.font('Helvetica').fontSize(8.5).fillColor(DARK).text(instructions.join('\n'), LEFT, w.y, { width: RIGHT - LEFT });
        w.y = pdf.y + 8;
      }
      w.terms(d.terms);
      if (d.showSignature) {
        w.ensure(100);
        w.y = w.signature(MIDX, RIGHT - MIDX, w.y + 10) + 6;
      }
    },
    data,
    'PRODUCTION ORDER',
  );
}

function commercialInvoice(data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  const cur = data.currency.code;
  const on = (flag: string) => d[flag] !== false; // optional sections default on
  const vessel = on('includeVessel');
  const stage = str(d.invoiceStage) || 'DRAFT';
  return render(
    (w) => {
      const { pdf } = w;
      const RW = RIGHT - MIDX;
      const ey = w.exporter(LEFT, MIDX - LEFT - 12, w.y, 'SHIPPER / EXPORTER / MANUFACTURER');
      const ry = w.kv(
        [
          ['Invoice no.', d.documentNumber],
          ['Date', formatDate(d.documentDate)],
          ['IEC no.', data.company.iec],
          ...(d.productionOrderIdLabel || d.orderRefText ? ([['Against order', d.productionOrderIdLabel || d.orderRefText]] as [string, unknown][]) : []),
          ...(d.proformaInvoiceIdLabel || d.piRefText ? ([['Against PI', d.proformaInvoiceIdLabel || d.piRefText]] as [string, unknown][]) : []),
          ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
          ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
          ...lutRow(d, data.company),
          ['Currency', cur],
        ],
        MIDX,
        RW,
        w.heading('INVOICE DETAILS', MIDX, RW),
        104,
      );
      w.y = Math.max(ey, ry) + 8;
      const cY = w.party('CONSIGNEE', data.parties.consignee ?? data.parties.buyer, LEFT, MIDX - LEFT - 12, w.y);
      const bY = w.party('BUYER (IF OTHER THAN CONSIGNEE)', data.parties.consignee ? data.parties.buyer : null, MIDX, RW, w.y);
      w.y = Math.max(cY, bY) + 8;
      w.ensure(80);
      const nY = w.party('NOTIFY PARTY', data.parties.notify, LEFT, MIDX - LEFT - 12, w.y);
      const kY = bankBlock(w, data.bank, MIDX, RW, w.y);
      w.y = Math.max(nY, kY) + 8;
      w.ensure(90);
      const sh = w.heading('SHIPPING DETAILS', LEFT, RIGHT - LEFT);
      const l = w.kv(
        [
          ['Country of origin', d.originCountryIdLabel],
          ['Port of loading', d.portOfLoadingIdLabel],
          ['Port of discharge', d.portOfDischargeIdLabel],
          ['Destination country', d.destinationCountryIdLabel],
        ],
        LEFT,
        MIDX - LEFT - 12,
        sh,
        104,
      );
      const stc = saidToContain(d);
      const r = w.kv(
        [
          ['Place of pre-receipt', d.placeOfPreReceipt],
          ['Pre-carriage by', d.preCarriageBy],
          ...(vessel
            ? ([
                ['Place of receipt', d.placeOfReceipt],
                ['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')],
              ] as [string, unknown][])
            : []),
          ['Terms of delivery', d.termsOf || d.incoterm],
          ['Payment', d.paymentTerms || d.paymentTermIdLabel],
          ...(stc ? ([[isBreakBulk(d) ? 'Shipment' : 'Containers', stc]] as [string, unknown][]) : []),
        ],
        MIDX,
        RW,
        sh,
        104,
      );
      w.y = Math.max(l, r) + 8;
      goodsTable(w, data, descriptions, { qtyLabel: 'Net (MT)', showBags: true });
      const leftTop = w.y;
      const hsCodes = [...new Set((d.lines as Row[]).map((l) => str(l.hsCode).trim()).filter(Boolean))];
      if (hsCodes.length) {
        pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(`HS code: ${hsCodes.join(', ')}`, LEFT, w.y, { width: 280 });
        w.y = pdf.y + 2;
      }
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(`Total net weight: ${round(str(d.totalQuantityMt), 3)} MT`, LEFT, w.y, { width: 280 });
      if (Number(d.totalGrossWtMt)) pdf.text(`Total gross weight: ${round(str(d.totalGrossWtMt), 3)} MT`, LEFT, pdf.y + 2, { width: 280 });
      pdf.text(`Total bags: ${d.totalBags ?? 0}`, LEFT, pdf.y + 2, { width: 280 });
      const leftBottom = pdf.y;
      w.y = leftTop;
      // Value summary: FOB → freight → insurance → total (rates include freight / insurance, FOB is derived).
      // The FOB line only appears when something is added to it (otherwise it just repeats the total);
      // an unticked freight / insurance row, or the whole summary switched off, stays off the invoice.
      const term = valueTerm(d);
      const freight = d.showFreight !== false && Number(d.oceanFreightAmount) > 0; // the tick only controls printing
      const insurance = d.showInsurance !== false && Number(d.insuranceAmount) > 0;
      const breakup = d.showValueSummary !== false && (freight || insurance);
      totalsBlock(w, [
        // a discount is already taken off the products total, so it sits above the FOB → total chain
        ...(Number(d.discountAmount) ? ([['Discount allowed', `- ${formatAmount(str(d.discountAmount))}`]] as [string, string][]) : []),
        ...(breakup && d.showFob !== false ? ([[`FOB value (${cur})`, formatAmount(str(d.fobAmount))]] as [string, string][]) : []),
        ...(breakup && freight ? ([['Freight', formatAmount(str(d.oceanFreightAmount))]] as [string, string][]) : []),
        ...(breakup && insurance ? ([['Insurance', formatAmount(str(d.insuranceAmount))]] as [string, string][]) : []),
        [`Total ${term} value (${cur})`, formatAmount(str(d.invoiceTotal)), true],
      ]);
      w.y = Math.max(w.y, leftBottom) + 4;
      words(w, d.amountInWords);
      w.ensure(110);
      const refTop = w.y;
      const refs = vessel
        ? [
            d.blNumber ? `Bill of lading no.: ${d.blNumber}   Date: ${formatDate(d.blDate) || '-'}` : '',
            d.shippingBillNumber ? `Shipping bill no.: ${d.shippingBillNumber}   Date: ${formatDate(d.shippingBillDate) || '-'}` : '',
            isBreakBulk(d) ? 'Shipment: BREAK BULK' : d.fcl ? `Containers: ${d.fcl}` : '',
          ].filter(Boolean)
        : [];
      pdf.font('Helvetica').fontSize(8).fillColor(DARK).text(refs.join('\n'), LEFT, refTop, { width: 260 });
      const leftEnd = pdf.y;
      w.y = d.showSignature ? Math.max(w.signature(MIDX, RW, refTop), leftEnd) + 8 : leftEnd + 8;
      w.terms(d.terms);
      if (stage !== 'FINAL') w.watermark('DRAFT');
    },
    data,
    'COMMERCIAL INVOICE',
  );
}

/**
 * Packing list of a commercial invoice: the invoice's exporter / buyer / shipping details, the goods
 * with bags and net weight per packing (no prices), the container list (seals, weights in MT, bags,
 * buyer's seal), totals, B/L and the declaration.
 */
function packingList(data: PrintData, descriptions: Map<string, string>) {
  const d = data.doc;
  const on = (flag: string) => d[flag] !== false;
  const vessel = on('includeVessel');
  return render(
    (w) => {
      const { pdf } = w;
      const RW = RIGHT - MIDX;
      const ey = w.exporter(LEFT, MIDX - LEFT - 12, w.y, 'EXPORTER');
      const ry = w.kv(
        [
          ['Invoice no.', d.documentNumber],
          ['Date', formatDate(d.documentDate)],
          ['IEC no.', data.company.iec],
          ["Buyer's order & date", [d.buyerPoRef, formatDate(d.poDate)].filter(Boolean).join(' / ')],
          ...(on('includeLc') && d.lcNumber ? ([['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
        ],
        MIDX,
        RW,
        w.heading('INVOICE DETAILS', MIDX, RW),
        104,
      );
      w.y = Math.max(ey, ry) + 8;
      const cY = w.party('CONSIGNEE', data.parties.consignee ?? data.parties.buyer, LEFT, MIDX - LEFT - 12, w.y);
      const bY = w.party('BUYER (IF OTHER THAN CONSIGNEE)', data.parties.consignee ? data.parties.buyer : null, MIDX, RW, w.y);
      w.y = Math.max(cY, bY) + 8;
      if (data.parties.notify) {
        w.ensure(60);
        w.y = w.party('NOTIFY PARTY', data.parties.notify, LEFT, MIDX - LEFT - 12, w.y) + 8;
      }
      w.ensure(90);
      const sh = w.heading('SHIPPING DETAILS', LEFT, RIGHT - LEFT);
      const l = w.kv(
        [
          ['Place of pre-receipt', d.placeOfPreReceipt],
          ['Pre-carriage by', d.preCarriageBy],
          ['Country of origin', d.originCountryIdLabel],
          ['Destination country', d.destinationCountryIdLabel],
        ],
        LEFT,
        MIDX - LEFT - 12,
        sh,
        104,
      );
      const r = w.kv(
        [
          ...(vessel ? ([['Vessel / voyage', [d.vesselFlightName, d.voyageNumber].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
          ['Port of loading', d.portOfLoadingIdLabel],
          ['Port of discharge', d.portOfDischargeIdLabel],
          ['Terms of delivery', d.termsOf || d.incoterm],
          ['Payment', d.paymentTerms || d.paymentTermIdLabel],
        ],
        MIDX,
        RW,
        sh,
        104,
      );
      w.y = Math.max(l, r) + 8;

      // marks & numbers (HS code, bag marks) beside the "containers containing / total bags" lines
      w.ensure(80);
      const gh = w.heading('MARKS & NUMBERS  ·  DESCRIPTION OF GOODS', LEFT, RIGHT - LEFT);
      const hsCodes = [...new Set((d.lines as Row[]).map((x) => str(x.hsCode).trim()).filter(Boolean))];
      const marks = [hsCodes.length ? `HS CODE: ${hsCodes.join(', ')}` : '', str(d.marksNumbers).trim()].filter(Boolean).join('\n');
      const textX = marks ? 200 : LEFT;
      let leftEnd = gh;
      if (marks) {
        pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text(marks, LEFT, gh, { width: 150 });
        leftEnd = pdf.y;
      }
      const totalBags = Number(d.totalBags) || 0;
      const stc = saidToContain(d).replace(/\s*SAID TO CONTAIN$/, '');
      const intro = [isBreakBulk(d) ? 'BREAK BULK SHIPMENT CONTAINING:' : stc ? `${stc} CONTAINING:` : '', totalBags ? `TOTAL ${formatAmount(String(totalBags), 0)} BAGS ONLY` : ''].filter(Boolean);
      let rightEnd = gh;
      if (intro.length) {
        pdf.font('Helvetica-Bold').fontSize(8.8).fillColor(DARK).text(intro.join('\n'), textX, gh, { width: RIGHT - textX, underline: true });
        rightEnd = pdf.y;
      }
      if (str(d.goodsDescription).trim()) {
        pdf.font('Helvetica').fontSize(8.3).fillColor(DARK).text(str(d.goodsDescription).trim(), textX, rightEnd + 3, { width: RIGHT - textX });
        rightEnd = pdf.y;
      }
      w.y = Math.max(leftEnd, rightEnd) + 8;
      goodsTable(w, data, descriptions, { qtyLabel: 'Net wt (MT)', showBags: true, amounts: false });
      if (str(d.packingListNote).trim()) {
        w.ensure(30);
        pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text(str(d.packingListNote).trim().toUpperCase(), LEFT + 22, w.y, { width: RIGHT - LEFT - 22 });
        w.y = pdf.y + 8;
      }
      w.ensure(20);
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text('TOTAL', LEFT + 22, w.y, { width: 200 });
      pdf.text(formatAmount(String(totalBags), 0), 405, w.y, { width: 58, align: 'right' });
      pdf.text(round(str(d.totalQuantityMt), 3), 487, w.y, { width: RIGHT - 487, align: 'right' });
      w.y += 18;

      const breakBulk = isBreakBulk(d);
      const containers = breakBulk ? [] : ((d.containers as Row[]) ?? []);
      if (breakBulk) {
        w.ensure(40);
        w.y = w.heading('CONTAINER DETAILS', LEFT, RIGHT - LEFT);
        pdf.font('Helvetica-Bold').fontSize(9).fillColor(DARK).text('BREAK BULK  (NO CONTAINERS)', LEFT, w.y, { width: RIGHT - LEFT });
        w.y = pdf.y + 12;
      } else if (containers.length) {
        const party = data.parties.consignee ?? data.parties.buyer;
        w.ensure(60);
        w.y = w.heading('CONTAINER DETAILS', LEFT, RIGHT - LEFT);
        w.y = containerGrid(w, containers, { date: false, sealTitle: sealColumnTitle(party?.name) }) + 12;
      }

      // totals and references, the declaration, the signature
      w.ensure(150);
      const top = w.y;
      const gross = Number(d.totalGrossWtMt) ? round(str(d.totalGrossWtMt), 3) : '';
      const summary: [string, unknown][] = [
        ['Total bags', formatAmount(String(totalBags), 0)],
        ['Total net weight', `${round(str(d.totalQuantityMt), 3)} MT`],
        ...(gross ? ([['Total gross weight', `${gross} MT`]] as [string, unknown][]) : []),
        ...(breakBulk ? ([['Containers', 'BREAK BULK']] as [string, unknown][]) : containers.length ? ([['No. of containers', String(containers.length)]] as [string, unknown][]) : []),
        ['Bill of lading no.', [d.blNumber, formatDate(d.blDate)].filter(Boolean).join(' / ')],
        ...(d.shippingBillNumber ? ([['Shipping bill no.', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')]] as [string, unknown][]) : []),
      ];
      const sumEnd = w.kv(summary, LEFT, MIDX - LEFT - 12, top, 104) + 10;
      pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text('Declaration', LEFT, sumEnd, { width: MIDX - LEFT - 12, underline: true });
      pdf.font('Helvetica').fontSize(8.3).fillColor(DARK).text('We declare that this packing list shows the actual weight of the goods described and that all the particulars are true and correct.', LEFT, pdf.y + 2, { width: MIDX - LEFT - 12 });
      const declEnd = pdf.y;
      w.y = d.showSignature ? Math.max(w.signature(MIDX, RW, top), declEnd) + 6 : declEnd + 6;
    },
    data,
    'PACKING LIST',
  );
}

export async function documentPdf(tx: Tx, ctx: RequestContext, key: string, id: string, kind: 'document' | 'packing-list') {
  const data = await loadPrintData(tx, ctx, key, id);
  const descriptions = await productTexts(tx, data.doc.lines);
  const safe = str(data.doc.documentNumber).replace(/[^A-Za-z0-9-]+/g, '_');
  if (kind === 'packing-list') {
    return { filename: `Packing_List_${safe}.pdf`, body: await packingList(data, descriptions) };
  }
  if (data.def.key === 'oceanBills') {
    return { filename: `OBL_${safe}.pdf`, body: await oceanBill(data) };
  }
  if (data.def.key === 'certificates' || data.def.key === 'selfSealings') {
    const d = data.doc;
    const ci = typeof d.commercialInvoiceId === 'string' ? await getDocument(tx, ctx, 'commercialInvoices', d.commercialInvoiceId, 'print').catch(() => null) : null;
    // Certificates print exactly like the commercial invoice: company logo top-right, company footer,
    // and the chosen signature — no full-width letterhead banner.
    const [sgRow] = (typeof d.signatureId === 'string' ? await tx.select().from(masterTables.signatures).where(eq(masterTables.signatures.id, d.signatureId)) : []) as Row[];
    const sgImg = await image(tx, sgRow?.signatureFileId);
    data.images = { ...data.images, letterhead: null, signature: sgImg ?? data.images.signature };
    if (sgRow?.signatoryName) {
      data.company = { ...data.company, signatoryName: sgRow.signatoryName, signatoryDesignation: sgRow.signatoryDesignation ?? data.company.signatoryDesignation };
    }
    if (data.def.key === 'selfSealings') {
      return { filename: `Self_Sealing_${safe}.pdf`, body: await selfSealing(data, (ci as Row | null) ?? null) };
    }
    const [tpl] = (await tx.select().from(masterTables.certificateTemplates).where(eq(masterTables.certificateTemplates.id, d.certificateTemplateId as string))) as Row[];
    const obl = typeof d.oceanBillId === 'string' ? await getDocument(tx, ctx, 'oceanBills', d.oceanBillId, 'print').catch(() => null) : null;
    const title = str(tpl?.title) || str(d.certificateTemplateIdLabel) || 'CERTIFICATE';
    return { filename: `${title.replace(/[^A-Za-z0-9-]+/g, '_')}_${safe}.pdf`, body: await certificate(data, tpl ?? null, certContext(data, obl as Row | null, ci as Row | null)) };
  }
  const body = data.def.key === 'proformaInvoices' ? await proforma(data, descriptions) : data.def.key === 'productionOrders' ? await productionOrder(data, descriptions) : await commercialInvoice(data, descriptions);
  return { filename: `${data.def.short.replace(/\s+/g, '_')}_${safe}.pdf`, body };
}

// ------------------------------------------------------------------ ocean bill of lading (shipment details sheet)
function oceanBill(data: PrintData): Promise<Buffer> {
  const d = data.doc;
  const RW = RIGHT - MIDX;
  return render(
    (w) => {
      const ey = w.exporter(LEFT, MIDX - LEFT - 12, w.y);
      const ry = w.kv(
        [
          ['OBL reference', d.documentNumber],
          ['Date', formatDate(d.documentDate)],
          ['B/L no.', d.blNumber],
          ['B/L date', formatDate(d.blDate)],
          ['Shipping bill', [d.shippingBillNumber, formatDate(d.shippingBillDate)].filter(Boolean).join(' / ')],
        ],
        MIDX,
        RW,
        w.heading('BILL OF LADING', MIDX, RW),
        92,
      );
      w.y = Math.max(ey, ry) + 8;
      const cY = w.party('CONSIGNEE', data.parties.consignee ?? data.parties.buyer, LEFT, MIDX - LEFT - 12, w.y);
      const nY = w.party('NOTIFY PARTY', data.parties.notify ?? data.parties.buyer, MIDX, RW, w.y);
      w.y = Math.max(cY, nY) + 8;
      const sh = w.heading('VESSEL & ROUTE', LEFT, RIGHT - LEFT);
      const l = w.kv(
        [
          ['Vessel / flight', d.vesselName],
          ['Voyage no.', d.voyageNo],
          ['Shipping line', d.shippingLineIdLabel],
          ['Port of loading', d.portOfLoadingIdLabel],
          ['Port of discharge', d.portOfDischargeIdLabel],
        ],
        LEFT,
        MIDX - LEFT - 12,
        sh,
        110,
      );
      const r = w.kv(
        [
          ['Place of receipt', d.placeOfReceipt],
          ['Place of delivery', d.placeOfDelivery],
          ['Final destination', d.finalDestination],
          ['Agent at destination', d.destinationAgentIdLabel],
          ['LC no. & date', [d.lcNumber, formatDate(d.lcDate)].filter(Boolean).join(' / ')],
        ],
        MIDX,
        RW,
        sh,
        110,
      );
      w.y = Math.max(l, r) + 10;
      const mt = (v: unknown) => (v === null || v === undefined || v === '' ? '' : `${round(str(v), 3)} MT`);
      const sh2 = w.heading('CARGO', LEFT, RIGHT - LEFT);
      w.y =
        w.kv(
          [
            ['Description', d.goodsDescription],
            ['Packing', d.packing],
            ['Brand', d.brand],
            ['Net weight', mt(d.netWeightMt)],
            ['Gross weight', mt(d.grossWeightMt)],
            ['Total bags', d.totalBags],
            ['No. of containers', d.noOfContainers],
            ['Shipping marks', d.shippingMarks],
          ],
          LEFT,
          RIGHT - LEFT,
          sh2,
          110,
        ) + 12;
      w.y = w.signature(RIGHT - 210, 210, Math.max(w.y, BOTTOM - 110) + 6);
    },
    data,
    'OCEAN BILL OF LADING',
  );
}

// ------------------------------------------------------------------ certificates (template-driven letters)
/** Placeholder values for a certificate, from the invoice + OBL (labels already resolved by getDocument). */
function certContext(data: PrintData, obl: Row | null, ci: Row | null): Record<string, string> {
  const num = (v: unknown) => (v === null || v === undefined || v === '' ? '' : round(String(v), 3));
  return {
    exporter: str(data.company.legalName) || str(data.company.name),
    consignee: data.parties.consignee?.name ?? data.parties.buyer?.name ?? '',
    applicant: data.parties.buyer?.name ?? data.parties.consignee?.name ?? '',
    buyer: data.parties.buyer?.name ?? '',
    notify: data.parties.notify?.name ?? '',
    invoice_no: str(ci?.documentNumber),
    invoice_date: formatDate(ci?.documentDate),
    bl_no: str(obl?.blNumber),
    bl_date: formatDate(obl?.blDate),
    shipping_bill_no: str(obl?.shippingBillNumber),
    shipping_bill_date: formatDate(obl?.shippingBillDate),
    vessel: str(obl?.vesselName),
    voyage: str(obl?.voyageNo),
    shipping_line: str(obl?.shippingLineIdLabel),
    port_loading: str(obl?.portOfLoadingIdLabel ?? ci?.portOfLoadingIdLabel),
    port_discharge: str(obl?.portOfDischargeIdLabel ?? ci?.portOfDischargeIdLabel),
    place_pre_receipt: str(ci?.placeOfPreReceipt),
    place_receipt: str(obl?.placeOfReceipt),
    place_delivery: str(obl?.placeOfDelivery),
    final_destination: str(obl?.finalDestination),
    destination_agent: str(obl?.destinationAgentIdLabel),
    destination_agent_address: str(obl?.destinationAgentAddress),
    net_weight: num(obl?.netWeightMt ?? ci?.totalQuantityMt),
    gross_weight: num(obl?.grossWeightMt ?? ci?.totalGrossWtMt),
    total_bags: str(obl?.totalBags ?? ci?.totalBags),
    no_of_containers: isBreakBulk(ci) ? 'BREAK BULK' : str(obl?.noOfContainers ?? ci?.noOfContainers),
    lc_no: str(obl?.lcNumber ?? ci?.lcNumber),
    lc_date: formatDate(obl?.lcDate ?? ci?.lcDate),
    lc_applicant_emails: str(obl?.lcApplicantEmails),
    po_no: str(ci?.buyerPoRef),
    po_date: formatDate(ci?.poDate),
    brand: str(obl?.brand ?? ci?.brand),
    description: str(obl?.goodsDescription),
    packing: str(obl?.packing),
    shipping_marks: str(obl?.shippingMarks),
    crop_year: str(obl?.cropYear),
    year_of_production: str(obl?.yearOfProduction),
    invoice_value: str(obl?.invoiceValue),
  };
}

function certificate(data: PrintData, tpl: Row | null, ctx: Record<string, string>): Promise<Buffer> {
  const d = data.doc;
  const title = str(tpl?.title) || str(d.certificateTemplateIdLabel) || 'CERTIFICATE';
  const body = fillTemplate(str(tpl?.body), ctx);
  const showTable = tpl ? tpl.showShipmentTable !== false : true;
  const RW = RIGHT - MIDX;
  return render(
    (w) => {
      const { pdf } = w;
      const ey = w.exporter(LEFT, MIDX - LEFT - 12, w.y, 'EXPORTER / BENEFICIARY');
      const ry = w.kv(
        [
          ['Certificate no.', d.documentNumber],
          ['Date', formatDate(d.documentDate)],
          ['Invoice no.', ctx.invoice_no],
          ['LC no.', ctx.lc_no],
          ['B/L no.', ctx.bl_no],
        ],
        MIDX,
        RW,
        w.heading('REFERENCE', MIDX, RW),
        90,
      );
      w.y = Math.max(ey, ry) + 8;
      w.y = w.party('TO — CONSIGNEE / APPLICANT', data.parties.consignee ?? data.parties.buyer, LEFT, RIGHT - LEFT, w.y) + 10;
      if (showTable) {
        const mt = (v: string) => (v ? `${v} MT` : '');
        const sh = w.heading('SHIPMENT DETAILS', LEFT, RIGHT - LEFT);
        const l = w.kv(
          [
            ['Vessel', ctx.vessel],
            ['Port of loading', ctx.port_loading],
            ['Port of discharge', ctx.port_discharge],
            ['Place of delivery', ctx.place_delivery],
            ['Shipping line', ctx.shipping_line],
            ['Agent at destination', ctx.destination_agent],
          ],
          LEFT,
          MIDX - LEFT - 12,
          sh,
          110,
        );
        const r = w.kv(
          [
            ['Description', ctx.description || ctx.brand],
            ['Packing', ctx.packing],
            ['Net weight', mt(ctx.net_weight)],
            ['Gross weight', mt(ctx.gross_weight)],
            ['Total bags', ctx.total_bags],
            ['PO no.', ctx.po_no],
          ],
          MIDX,
          RW,
          sh,
          90,
        );
        w.y = Math.max(l, r) + 12;
      }
      w.ensure(80);
      pdf.font('Helvetica').fontSize(10).fillColor(DARK).text(body, LEFT, w.y, { width: RIGHT - LEFT, lineGap: 3, align: 'left' });
      w.y = pdf.y + 10;
      if (str(d.remark).trim()) {
        pdf.font('Helvetica').fontSize(9).fillColor(GRAY).text(str(d.remark), LEFT, w.y, { width: RIGHT - LEFT });
        w.y = pdf.y + 10;
      }
      w.y = w.signature(RIGHT - 210, 210, Math.max(w.y, BOTTOM - 110) + 10);
    },
    data,
    title.toUpperCase(),
  );
}

// ------------------------------------------------------------------ self sealing of export goods
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-02-14" → "14-Feb-26" (short) or "14-FEB-2026" (long, for the declaration). */
function dmy(v: unknown, long = false): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v));
  if (!m) return str(v);
  const mon = MON[Number(m[2]) - 1] ?? m[2];
  return long ? `${m[3]}-${mon.toUpperCase()}-${m[1]}` : `${m[3]}-${mon}-${m[1].slice(2)}`;
}

/**
 * Bordered container table shared by the self sealing certificate and the invoice's packing list:
 * S.N., (date of stuffing), container no., KLIK seal, line seal, net / gross weight (MT), bags and the
 * buyer's seal, with a TOTAL row. Repeats its heading on a new page. Returns the y below the table.
 */
function containerGrid(w: Writer, containers: Row[], opts: { date: boolean; sealTitle: string }): number {
  const { pdf } = w;
  const heads = ['S.N.', ...(opts.date ? ['Date of stuffing'] : []), 'Container no.', 'KLIK SEAL', 'LINE SEAL', 'Net wt (MT)', 'Gross wt (MT)', 'Total bags', opts.sealTitle];
  const fixed = opts.date ? [24, 56, 74, 70, 66, 52, 54, 52] : [24, 84, 80, 76, 58, 60, 56];
  const widths = [...fixed, RIGHT - LEFT - fixed.reduce((a, b) => a + b, 0)];
  const xs = widths.reduce<number[]>((acc, _w, i) => [...acc, i ? acc[i - 1] + widths[i - 1] : LEFT], []);
  const firstNum = opts.date ? 5 : 4; // net, gross, bags are right-aligned
  const align = (i: number): 'left' | 'center' | 'right' => (i >= firstNum && i <= firstNum + 2 ? 'right' : 'center');
  const row = (cells: string[], bold: boolean, fill?: string) => {
    pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.3);
    const h = Math.max(15, ...cells.map((t, i) => pdf.heightOfString(t, { width: widths[i] - 6 }) + 6));
    if (w.y + h > BOTTOM) {
      pdf.addPage();
      w.header(true);
      header();
      pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.3);
    }
    if (fill) pdf.rect(LEFT, w.y, RIGHT - LEFT, h).fill(fill);
    pdf.fillColor(DARK);
    cells.forEach((t, i) => {
      pdf.rect(xs[i], w.y, widths[i], h).lineWidth(0.5).stroke('#555555');
      pdf.fillColor(DARK).text(t, xs[i] + 3, w.y + 3.5, { width: widths[i] - 6, align: align(i) });
    });
    w.y += h;
  };
  const header = () => row(heads, true, '#eef2f7');
  const blank = (v: unknown) => v === null || v === undefined || v === '';
  header();
  let bags = 0;
  containers.forEach((c, i) => {
    bags += Number(c.totalBags) || 0;
    row(
      [
        String(i + 1),
        ...(opts.date ? [dmy(c.stuffingDate)] : []),
        str(c.containerNumber),
        str(c.sealNumber),
        str(c.lineSealNumber),
        blank(c.netWeightMt) ? '' : formatAmount(str(c.netWeightMt), 3),
        blank(c.grossWeightMt) ? '' : formatAmount(str(c.grossWeightMt), 3),
        blank(c.totalBags) ? '' : `${c.totalBags} Bag`,
        str(c.buyerSealNumber),
      ],
      false,
    );
  });
  // a column left blank in every row totals blank, not 0.000
  const sum = (k: string) => (containers.every((c) => blank(c[k])) ? '' : formatAmount(add(containers.map((c) => (blank(c[k]) ? '0' : str(c[k]))), 3), 3));
  // total row: label across the columns before the weights
  pdf.font('Helvetica-Bold').fontSize(8.5);
  if (w.y + 16 > BOTTOM) {
    pdf.addPage();
    w.header(true);
  }
  const span = widths.slice(0, firstNum).reduce((a, b) => a + b, 0);
  pdf.rect(LEFT, w.y, span, 16).lineWidth(0.5).stroke('#555555');
  const label = opts.date ? 'TOTAL' : `TOTAL (${containers.length} container${containers.length === 1 ? '' : 's'})`;
  pdf.fillColor(DARK).text(label, LEFT, w.y + 4, { width: span, align: 'center' });
  [sum('netWeightMt'), sum('grossWeightMt'), `${bags} Bag`, ''].forEach((t, j) => {
    const i = j + firstNum;
    pdf.rect(xs[i], w.y, widths[i], 16).lineWidth(0.5).stroke('#555555');
    pdf.fillColor(DARK).text(t, xs[i] + 3, w.y + 4, { width: widths[i] - 6, align: align(i) });
  });
  w.y += 16;
  return w.y;
}

/**
 * Self sealing declaration (CBEC circular F.No 450/08/2015 Cus. IV) for one commercial invoice:
 * the standard certificate paragraph, then one row per container (stuffing date, KLIK (one-time-lock) seal,
 * weights in MT, bags, the buyer's seal) with a total row, and the signature.
 */
function selfSealing(data: PrintData, ci: Row | null): Promise<Buffer> {
  const d = data.doc;
  const containers = (d.containers as Row[]) ?? [];
  const invNo = str(ci?.documentNumber) || str(d.commercialInvoiceIdLabel);
  const invDate = dmy(ci?.documentDate, true);
  const dots = '........';
  return render(
    (w) => {
      const { pdf } = w;
      // declaration paragraph, the invoice references in bold
      const parts: [string, boolean][] = [
        [`As per circular no ${str(d.circularNo).trim() || dots} Customs Dated ${d.circularDate ? dmy(d.circularDate, true) : dots} of Central Board of Excise & Customs, Department of Revenue, Ministry of Finance F.No 450/08/2015 Cus. IV, New Delhi. "Certified that the description and value of the goods covered by the `, false],
        [`Invoice No: ${invNo}${invDate ? ` DATE ${invDate}` : ''} `, true],
        ['Have been checked by me and the goods have been packed and sealed with one time lock seal under my supervision" Invoice :- ', false],
        [invNo, true],
      ];
      pdf.fillColor(DARK).fontSize(9.5);
      pdf.x = LEFT;
      pdf.y = w.y;
      parts.forEach(([t, bold], i) => pdf.font(bold ? 'Helvetica-Bold' : 'Helvetica').text(t, { width: RIGHT - LEFT, align: 'justify', lineGap: 2.5, continued: i < parts.length - 1 }));
      w.y = pdf.y + 14;

      w.y = containerGrid(w, containers, { date: true, sealTitle: str(d.sealColumnTitle).trim() || "BUYER'S SEAL NO." }) + 10;

      if (str(d.remark).trim()) {
        w.ensure(30);
        pdf.font('Helvetica').fontSize(9).fillColor(GRAY).text(str(d.remark), LEFT, w.y, { width: RIGHT - LEFT });
        w.y = pdf.y + 10;
      }
      w.ensure(110);
      w.y = w.signature(RIGHT - 210, 210, w.y + 6);
    },
    data,
    'SELF SEALING OF EXPORT GOODS',
  );
}
