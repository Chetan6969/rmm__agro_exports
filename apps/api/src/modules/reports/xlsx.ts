/**
 * Professional single-sheet Excel for a collected report: a title bar, a meta/filter line, a bold
 * header row, bordered zebra-striped data rows with per-column number formats, and a totals row that
 * sums only the unit columns (MT / bags / containers). Everything on one sheet, as asked.
 */
import { StyledBook, type CellStyle } from '../documents/xlsx-styled.js';
import type { ReportColumn } from './datasets.js';

const BRAND = '#13529c';
const HEADER_FILL = '#1f3b63';
const ZEBRA = '#eef3fa';
const RULE = '#b7c6da';

/** Number format for a numeric column, by key. */
function numFmt(key: string): string {
  if (key === 'bags' || key === 'containers') return '#,##0';
  if (key === 'qty_mt') return '#,##0.000';
  return '#,##0.00'; // money (total / received / pending / amount / rate) and anything else numeric
}

export function buildReportXlsx(opts: {
  label: string;
  columns: ReportColumn[];
  rows: Record<string, unknown>[];
  metaLine: string;
  filterLine: string;
}): Buffer {
  const { label, columns, rows, metaLine, filterLine } = opts;
  const widths = columns.map((c) => c.width ?? (c.num ? 12 : 16));
  const book = new StyledBook();
  const sheet = book.sheet(label, widths);
  const last = columns.length - 1;

  // Title bar
  sheet.put(0, 0, last, label.toUpperCase(), { bold: true, size: 15, color: '#ffffff', fill: BRAND, h: 'left', v: 'center' });
  sheet.height(0, 26);
  // Meta + filter lines
  sheet.put(1, 0, last, metaLine, { size: 9, color: '#33445c', v: 'center' });
  sheet.put(2, 0, last, filterLine, { size: 9, italic: true, color: '#5a6b84', v: 'center' });

  const headRow = 4;
  const border: CellStyle['border'] = { l: 'thin', r: 'thin', t: 'thin', b: 'thin', color: RULE };
  columns.forEach((c, i) => {
    sheet.set(headRow, i, c.label, {
      bold: true,
      size: 9.5,
      color: '#ffffff',
      fill: HEADER_FILL,
      h: c.num ? 'right' : 'left',
      v: 'center',
      wrap: true,
      border: { ...border, color: HEADER_FILL },
    });
  });
  sheet.height(headRow, 20);

  rows.forEach((r, ri) => {
    const row = headRow + 1 + ri;
    const zebra = ri % 2 === 1 ? ZEBRA : undefined;
    columns.forEach((c, i) => {
      const v = r[c.key];
      const base: CellStyle = { size: 9, v: 'center', border, ...(zebra ? { fill: zebra } : {}) };
      if (c.num) {
        const n = typeof v === 'number' ? v : v == null || v === '' ? null : Number(v);
        sheet.set(row, i, Number.isFinite(n as number) ? (n as number) : null, { ...base, h: 'right', numFmt: numFmt(c.key) });
      } else {
        sheet.set(row, i, v == null ? '' : String(v), { ...base, h: 'left', wrap: c.width != null && c.width >= 20 });
      }
    });
  });

  // Totals row (unit columns only; money columns stay blank because they mix currencies)
  const totalRow = headRow + 1 + rows.length;
  const totalStyle: CellStyle = { bold: true, size: 9.5, fill: '#dde7f4', v: 'center', border: { ...border, t: 'medium', color: BRAND } };
  columns.forEach((c, i) => {
    if (i === 0) {
      sheet.set(totalRow, i, `TOTAL · ${rows.length} rows`, { ...totalStyle, h: 'left' });
    } else if (c.total) {
      const sum = rows.reduce((a, r) => a + (Number(r[c.key]) || 0), 0);
      sheet.set(totalRow, i, sum, { ...totalStyle, h: 'right', numFmt: numFmt(c.key) });
    } else {
      sheet.set(totalRow, i, null, totalStyle);
    }
  });

  return book.toBuffer();
}
