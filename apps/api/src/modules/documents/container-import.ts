/**
 * Read a document's container list from an uploaded file — Excel / CSV, a PDF (text or scanned), or
 * a photo — for the self sealing register and the invoice's packing list.
 *
 * The file is turned into rows of cells and handed to the shared reader (`parseContainerRows`),
 * which places columns by their headings and recognises the rest by shape (container no., KLIK seal,
 * buyer seal, date, weights, bags). The web form uses the same reader for pasted rows.
 *  - Excel: every sheet, cell by cell (real date cells become dates, not serial numbers).
 *  - PDF with a text layer: words are put back into rows by their position on the page (a PDF's plain
 *    text lists table cells one per line).
 *  - Scanned PDF / photo: offline OCR, one row per text line.
 */
import { parseContainerRows, type ContainerParse, type FieldDef } from '@rmm/shared';
import * as mupdf from 'mupdf';
import * as XLSX from 'xlsx';
import { badRequest } from '../../core/errors.js';
import { detectKind, readDocument } from '../intake/read.js';

export type ContainerImport = ContainerParse & { source: string };

const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** A shown value that reads like a date ("14-Feb-26", "2/14/26", "14.02.2026", "Feb 14, 2026"). */
const LOOKS_LIKE_DATE = /^\d{1,2}[-/. ][A-Za-z]{3,9}[-/. ]\d{2,4}$|^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$|^\d{4}-\d{1,2}-\d{1,2}$|^[A-Za-z]{3,9}\.? \d{1,2},? \d{4}$/;

/**
 * Each sheet as rows of text. Date cells become YYYY-MM-DD straight from Excel's stored date (so the
 * sheet's display format — Indian or US order — cannot confuse the day and month), and a merged cell
 * (one stuffing date spanning several container rows) is copied into every row it covers.
 */
function sheetGrids(buf: Buffer): string[][][] {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: 'buffer', cellDates: false, cellNF: true, dense: true });
  } catch {
    throw badRequest('This file could not be read as a spreadsheet', 'Upload the container list as Excel (.xlsx / .xls), CSV or PDF.');
  }
  const text = (c: XLSX.CellObject | undefined): string => {
    if (!c) return '';
    if (c.t === 'd' && c.v instanceof Date) return iso(c.v.getUTCFullYear(), c.v.getUTCMonth() + 1, c.v.getUTCDate());
    const shown = String(c.w ?? '').trim();
    if (c.t === 'n' && typeof c.v === 'number' && c.v > 20000 && c.v < 80000 && ((c.z && XLSX.SSF.is_date(String(c.z))) || LOOKS_LIKE_DATE.test(shown))) {
      const p = XLSX.SSF.parse_date_code(c.v);
      if (p) return iso(p.y, p.m, p.d);
    }
    return shown || String(c.v ?? '').trim();
  };
  return wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    const data = (ws['!data'] ?? []) as (XLSX.CellObject | undefined)[][];
    const grid = Array.from(data, (row) => Array.from(row ?? [], (c) => text(c)));
    for (const m of ws['!merges'] ?? []) {
      const v = grid[m.s.r]?.[m.s.c] ?? '';
      if (!v) continue;
      for (let r = m.s.r; r <= m.e.r; r++) {
        grid[r] ??= [];
        for (let c = m.s.c; c <= m.e.c; c++) if (r !== m.s.r || c !== m.s.c) grid[r][c] = grid[r][c] || v;
      }
    }
    return Array.from(grid, (r) => Array.from(r ?? [], (c) => c ?? ''));
  });
}

/** PDF text layer → rows: words on (about) the same height form one row, ordered left to right. */
function pdfGrid(buf: Buffer): { grid: string[][]; textPages: number; pages: number } {
  const doc = mupdf.Document.openDocument(buf, 'application/pdf');
  const pages = doc.countPages();
  const grid: string[][] = [];
  let textPages = 0;
  for (let i = 0; i < pages; i++) {
    const page = doc.loadPage(i);
    const json = JSON.parse(page.toStructuredText('preserve-whitespace').asJSON()) as {
      blocks?: { lines?: { bbox: { x: number; y: number; w: number; h: number }; text: string }[] }[];
    };
    const items: { x: number; y: number; h: number; t: string }[] = [];
    for (const b of json.blocks ?? []) for (const l of b.lines ?? []) if (l.text.trim()) items.push({ x: l.bbox.x, y: l.bbox.y + l.bbox.h / 2, h: l.bbox.h, t: l.text.trim() });
    if (items.reduce((n, it) => n + it.t.length, 0) < 40) continue;
    textPages++;
    items.sort((a, b) => a.y - b.y || a.x - b.x);
    const rows: { y: number; cells: { x: number; t: string }[] }[] = [];
    for (const it of items) {
      const tol = Math.max(3, it.h * 0.45);
      const row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
      if (row) row.cells.push({ x: it.x, t: it.t });
      else rows.push({ y: it.y, cells: [{ x: it.x, t: it.t }] });
    }
    for (const r of rows.sort((a, b) => a.y - b.y)) grid.push(r.cells.sort((a, b) => a.x - b.x).map((c) => c.t));
  }
  return { grid, textPages, pages };
}

/** OCR text → one cell per line (positions are not reliable, so the shapes of the values decide). */
const linesGrid = (text: string) =>
  text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => [l.trim()]);

/** Read the container rows from an uploaded file for the given container columns. */
export async function readContainerFile(buf: Buffer, fileName: string, fields: FieldDef[]): Promise<ContainerImport> {
  const kind = detectKind(buf, fileName || 'upload');
  let best: ContainerImport | null = null;
  const consider = (r: ContainerParse, source: string) => {
    if (!best || r.rows.length > best.rows.length) best = { ...r, source };
  };
  if (!kind) throw badRequest('This file type cannot be read', 'Upload Excel (.xlsx / .xls), CSV, PDF, or a photo (JPG / PNG) of the container list.');
  if (kind.kind === 'xlsx' || kind.kind === 'xls') {
    for (const g of sheetGrids(buf)) consider(parseContainerRows(g, fields), 'Excel');
  } else if (kind.kind === 'text') {
    // CSV / text: a sheet reader handles quoted CSV; plain text falls back to lines
    for (const g of sheetGrids(buf)) consider(parseContainerRows(g, fields), 'CSV');
    if (!best || !(best as ContainerImport).rows.length) consider(parseContainerRows(linesGrid(buf.toString('utf8')), fields), 'text');
  } else if (kind.kind === 'pdf') {
    const { grid, textPages } = pdfGrid(buf);
    if (textPages) consider(parseContainerRows(grid.map((cells) => [cells.join('  ')]), fields), 'PDF');
    if (!best || !(best as ContainerImport).rows.length) {
      const r = await readDocument(buf, 'pdf', kind.mime); // scanned pages → OCR
      consider(parseContainerRows(linesGrid(r.text), fields), r.method === 'text' ? 'PDF' : 'scanned PDF (OCR)');
    }
  } else if (kind.kind === 'image') {
    const r = await readDocument(buf, 'image', kind.mime);
    consider(parseContainerRows(linesGrid(r.text), fields), 'photo (OCR)');
  } else {
    throw badRequest('This file type cannot be read', 'Upload Excel (.xlsx / .xls), CSV, PDF, or a photo (JPG / PNG) of the container list.');
  }
  const found = best as ContainerImport | null;
  if (!found || !found.rows.length) {
    throw badRequest('No container numbers were found in this file', {
      hint: 'Each row needs a container number like TLXU2506970. Check that the file is the container list (for a scan, a clearer copy helps).',
    });
  }
  return found;
}
