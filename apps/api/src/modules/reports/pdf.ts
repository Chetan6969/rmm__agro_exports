/**
 * Professional landscape-A4 PDF for a collected report: a brand title bar, a meta/filter line, and a
 * bordered table whose header repeats on every page, with zebra striping, right-aligned numeric
 * columns, a totals row, and "Generated … · Page x of y" footers. Built directly on pdfkit (same
 * library as the invoice PDFs) so it needs no browser.
 */
import PDFDocument from 'pdfkit';
import type { ReportColumn } from './datasets.js';

const MARGIN = 28;
const PAGE_W = 842; // A4 landscape
const PAGE_H = 595;
const LEFT = MARGIN;
const RIGHT = PAGE_W - MARGIN;
const WIDTH = RIGHT - LEFT;
const BRAND = '#13529c';
const HEADER_FILL = '#1f3b63';
const ZEBRA = '#eef3fa';
const RULE = '#c2cfe0';
const DARK = '#111111';
const GRAY = '#555555';

type Doc = PDFKit.PDFDocument;

function fmtNum(key: string, v: unknown): string {
  const n = typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v);
  if (!Number.isFinite(n)) return '';
  const dp = key === 'bags' || key === 'containers' ? 0 : key === 'qty_mt' ? 3 : 2;
  return n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function buildReportPdf(opts: {
  label: string;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  metaLine: string;
  filterLine: string;
}): Promise<Buffer> {
  const { label, columns, rows, metaLine, filterLine } = opts;

  // Column x positions from the width weights.
  const weights = columns.map((c) => c.width ?? (c.num ? 12 : 16));
  const totalW = weights.reduce((a, b) => a + b, 0);
  const colW = weights.map((w) => (w / totalW) * WIDTH);
  const colX: number[] = [];
  let acc = LEFT;
  for (const w of colW) {
    colX.push(acc);
    acc += w;
  }
  const PAD = 4;
  const HEAD_H = 20;
  const BODY_FS = 7.5;

  return new Promise((resolve, reject) => {
    const pdf: Doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: MARGIN, bufferPages: true, info: { Title: label } });
    const chunks: Buffer[] = [];
    pdf.on('data', (c) => chunks.push(c as Buffer));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);

    const cellText = (text: string, i: number, y: number, h: number, align: 'left' | 'right', style: { bold?: boolean; color?: string; fs?: number }) => {
      pdf
        .font(style.bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(style.fs ?? BODY_FS)
        .fillColor(style.color ?? DARK)
        .text(text, colX[i] + PAD, y + (h - (style.fs ?? BODY_FS)) / 2 - 1, { width: colW[i] - PAD * 2, align, height: h, ellipsis: true, lineBreak: false });
    };

    const drawHeader = (y: number): number => {
      pdf.rect(LEFT, y, WIDTH, HEAD_H).fill(HEADER_FILL);
      columns.forEach((c, i) => cellText(c.label, i, y, HEAD_H, c.num ? 'right' : 'left', { bold: true, color: '#ffffff', fs: 7.5 }));
      return y + HEAD_H;
    };

    // ---- first-page banner
    let y = MARGIN;
    pdf.rect(LEFT, y, WIDTH, 26).fill(BRAND);
    pdf.font('Helvetica-Bold').fontSize(14).fillColor('#ffffff').text(label.toUpperCase(), LEFT + 8, y + 7, { width: WIDTH - 16, lineBreak: false });
    y += 32;
    pdf.font('Helvetica').fontSize(8).fillColor('#33445c').text(metaLine, LEFT, y, { width: WIDTH });
    y += 11;
    pdf.font('Helvetica-Oblique').fontSize(7.5).fillColor(GRAY).text(filterLine, LEFT, y, { width: WIDTH });
    y += 16;
    y = drawHeader(y);

    const ROW_MIN = 14;
    rows.forEach((r, ri) => {
      // Measure the tallest cell so long buyer/product names wrap cleanly.
      let h = ROW_MIN;
      columns.forEach((c, i) => {
        if (c.num) return;
        const t = r[c.key] == null ? '' : String(r[c.key]);
        const hh = pdf.font('Helvetica').fontSize(BODY_FS).heightOfString(t, { width: colW[i] - PAD * 2 }) + 6;
        if (hh > h) h = hh;
      });
      h = Math.min(h, 34); // keep rows tidy; pdfkit ellipsis handles the rest

      if (y + h > PAGE_H - MARGIN - 14) {
        pdf.addPage();
        y = drawHeader(MARGIN);
      }
      if (ri % 2 === 1) pdf.rect(LEFT, y, WIDTH, h).fill(ZEBRA);
      columns.forEach((c, i) => {
        const v = r[c.key];
        if (c.num) cellText(fmtNum(c.key, v), i, y, h, 'right', {});
        else {
          // allow wrapping for wide text columns
          const wide = (c.width ?? 0) >= 20;
          pdf
            .font('Helvetica')
            .fontSize(BODY_FS)
            .fillColor(DARK)
            .text(v == null ? '' : String(v), colX[i] + PAD, y + 3, { width: colW[i] - PAD * 2, align: 'left', height: h - 4, ellipsis: true, lineBreak: wide });
        }
      });
      pdf.moveTo(LEFT, y + h).lineTo(RIGHT, y + h).lineWidth(0.4).strokeColor(RULE).stroke();
      y += h;
    });

    // ---- totals row
    const th = 16;
    if (y + th > PAGE_H - MARGIN - 14) {
      pdf.addPage();
      y = drawHeader(MARGIN);
    }
    pdf.rect(LEFT, y, WIDTH, th).fill('#dde7f4');
    pdf.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(1).strokeColor(BRAND).stroke();
    columns.forEach((c, i) => {
      if (i === 0) cellText(`TOTAL · ${rows.length} rows`, i, y, th, 'left', { bold: true, color: BRAND });
      else if (c.total) {
        const sum = rows.reduce((a, r) => a + (Number(r[c.key]) || 0), 0);
        cellText(fmtNum(c.key, sum), i, y, th, 'right', { bold: true, color: BRAND });
      }
    });

    // ---- footers (generated date + page x of y)
    const range = pdf.bufferedPageRange();
    const stamp = `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    for (let p = 0; p < range.count; p++) {
      pdf.switchToPage(range.start + p);
      pdf.page.margins.bottom = 0;
      pdf.font('Helvetica').fontSize(7).fillColor(GRAY);
      pdf.text(stamp, LEFT, PAGE_H - 18, { width: WIDTH / 2, align: 'left', lineBreak: false });
      pdf.text(`Page ${p + 1} of ${range.count}`, LEFT + WIDTH / 2, PAGE_H - 18, { width: WIDTH / 2, align: 'right', lineBreak: false });
    }

    pdf.end();
  });
}
