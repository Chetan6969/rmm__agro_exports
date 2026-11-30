/**
 * Read a document's container list from an Excel / CSV sheet (e.g. the self sealing register).
 *
 * The header row is found by its column names (Container no., RFID / Seal, Net, Gross, Bags, Date of
 * stuffing, "<buyer> SEAL NO."), anywhere in the first rows of any sheet. Weights are converted to the
 * field's unit (kg or MT) from the column heading, else from the size of the figure. Values such as
 * "570 Bag" or "14-Feb-26" are cleaned up; the TOTAL row and blank rows are skipped.
 */
import type { FieldDef } from '@rmm/shared';
import * as XLSX from 'xlsx';
import { badRequest } from '../../core/errors.js';

type Row = Record<string, unknown>;

const norm = (v: unknown) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** Which field a column heading belongs to (null = not a container column). */
function fieldForHeading(h: string, names: Set<string>, taken: Set<string>): string | null {
  const has = (n: string) => names.has(n) && !taken.has(n);
  if (!h) return null;
  if (/stuff/.test(h) && has('stuffingDate')) return 'stuffingDate';
  if (/rfid|e-?seal/.test(h) && has('sealNumber')) return 'sealNumber';
  if (/container/.test(h) && /(no|number|#)\b|^container$/.test(h) && has('containerNumber')) return 'containerNumber';
  if (/\bnet\b/.test(h)) return has('netWeightMt') ? 'netWeightMt' : has('netWeightKg') ? 'netWeightKg' : null;
  if (/gross/.test(h)) return has('grossWeightMt') ? 'grossWeightMt' : has('grossWeightKg') ? 'grossWeightKg' : null;
  if (/bag/.test(h) && has('totalBags')) return 'totalBags';
  if (/size|type/.test(h) && has('containerSize')) return 'containerSize';
  if (/seal/.test(h)) {
    // a plain "Seal no." is the container seal; a named one ("AL MAHA SEAL NO.", "buyer seal") is the buyer's own
    const plain = /^(line |carrier |shipping )?seal( no\.?| number| #)?$/.test(h);
    if (plain && has('sealNumber')) return 'sealNumber';
    if (has('buyerSealNumber')) return 'buyerSealNumber';
    if (has('sealNumber')) return 'sealNumber';
  }
  if (/^date$/.test(h) && has('stuffingDate')) return 'stuffingDate';
  return null;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const iso = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/** Excel serial, Date, "14-Feb-26", "14/02/2026", "2026-02-14" → "YYYY-MM-DD". */
function toDate(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') {
    const p = XLSX.SSF.parse_date_code(v);
    return p ? iso(p.y, p.m, p.d) : null;
  }
  if (v instanceof Date) return iso(v.getFullYear(), v.getMonth() + 1, v.getDate());
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ]([A-Za-z]{3})[A-Za-z]*[-/. ](\d{2,4})$/.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) return iso(+m[3], MONTHS[m[2].toLowerCase()], +m[1]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (m) return iso(+m[3], +m[2], +m[1]); // Indian order: day first
  return null;
}

/** "22.800", "23,256 kg", 22.8 → "22.8" (digits and one decimal point only). */
function toNumber(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
  const s = String(v).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return s ? s[0] : null;
}

const round = (n: number, scale: number) => {
  const f = 10 ** scale;
  return (Math.round(n * f) / f).toFixed(scale);
};

export function readContainerSheet(buf: Buffer, fields: FieldDef[]): { rows: Row[]; columns: string[]; skipped: number } {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: 'buffer', cellDates: false, dense: true });
  } catch {
    throw badRequest('This file could not be read as a spreadsheet', 'Upload the container list as an Excel file (.xlsx / .xls) or CSV.');
  }
  const names = new Set(fields.map((f) => f.name));
  const byName = new Map(fields.map((f) => [f.name, f]));

  for (const sheetName of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, raw: true, blankrows: false, defval: null });
    // header row: the first of the top 40 rows that names the container number and at least one more column
    for (let hr = 0; hr < Math.min(grid.length, 40); hr++) {
      const taken = new Set<string>();
      const cols: { idx: number; field: string; heading: string }[] = [];
      (grid[hr] ?? []).forEach((cell, idx) => {
        const heading = norm(cell);
        const field = fieldForHeading(heading, names, taken);
        if (field) {
          taken.add(field);
          cols.push({ idx, field, heading });
        }
      });
      if (!taken.has('containerNumber') || cols.length < 2) continue;

      const rows: Row[] = [];
      let skipped = 0;
      for (const r of grid.slice(hr + 1)) {
        const cno = String(r?.[cols.find((c) => c.field === 'containerNumber')!.idx] ?? '')
          .replace(/\s+/g, '')
          .toUpperCase();
        if (!cno || !/\d/.test(cno) || /TOTAL/.test(cno)) {
          if (r?.some((x) => x !== null && String(x).trim() !== '')) skipped++;
          continue;
        }
        const row: Row = {};
        for (const c of cols) {
          const f = byName.get(c.field)!;
          const raw = r?.[c.idx];
          if (f.type === 'date') row[c.field] = toDate(raw);
          else if (f.type === 'integer') {
            const n = toNumber(raw);
            row[c.field] = n === null ? null : Math.round(Number(n));
          } else if (f.type === 'decimal') {
            const n = toNumber(raw);
            if (n === null) row[c.field] = null;
            else {
              const wantKg = /Kg$/.test(c.field);
              const saysKg = /\bkgs?\b/.test(c.heading);
              const saysMt = /\b(mt|ton|tons|tonnes?)\b/.test(c.heading);
              const isKg = saysKg || (!saysMt && Number(n) > 1000); // a container holds ~20–28 MT, i.e. ~20,000+ kg
              const value = wantKg === isKg ? Number(n) : wantKg ? Number(n) * 1000 : Number(n) / 1000;
              row[c.field] = round(value, f.scale ?? 3);
            }
          } else if (f.type === 'select') {
            const s = String(raw ?? '').toUpperCase();
            row[c.field] = f.options?.find((o) => s.replace(/\s|'/g, '').includes(o.replace(/\s/g, ''))) ?? f.default ?? null;
          } else {
            const s = String(raw ?? '').trim();
            row[c.field] = s ? (f.upper ? s.toUpperCase() : s) : null;
          }
        }
        row.containerNumber = cno;
        for (const f of fields) if (row[f.name] === undefined) row[f.name] = f.default ?? null;
        rows.push(row);
      }
      if (rows.length) return { rows, columns: cols.map((c) => byName.get(c.field)!.label), skipped };
    }
  }
  throw badRequest('No container list was found in this file', {
    hint: 'The sheet needs a heading row with "Container no." and columns such as RFID / Seal, Net wt, Gross wt, Total bags.',
  });
}
