/**
 * Reads container lists from any tabular text: Excel rows, a PDF table, or rows copied and pasted
 * from a sheet, a PDF or a message. One reader for the self sealing register and the invoice's
 * packing list, used by the API (Excel / PDF uploads) and the web form (paste).
 *
 * Two ways, combined per row:
 *  1. Headings — when a heading row names the columns (Container no., KLIK seal, Net, Gross, Bags,
 *     Date of stuffing, "<buyer> SEAL NO." …) and the rows keep the same cells, each column goes to
 *     its field.
 *  2. Patterns — anything not placed by a heading is recognised by its shape: a container number
 *     (4 letters + 7 digits), a date, "570 Bag", weights (MT like 22.800 or kg like 22800), seal
 *     numbers (KLIK21223647 = the one-time-lock seal; another code = the buyer's seal).
 * Rows without a container number (titles, headings, TOTAL) are skipped.
 */
import type { FieldDef } from './entities.js';

export type ContainerRow = Record<string, unknown>;
export interface ContainerParse {
  rows: ContainerRow[];
  /** Labels of the fields that were filled in at least one row. */
  columns: string[];
  /** Non-empty rows that were not containers (headings, totals, notes). */
  skipped: number;
}

const CONTAINER_RE = /\b([A-Z]{3}[UJZ])[\s-]?(\d{6})[\s-]?(\d)\b/i;
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

const norm = (v: unknown) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

/** "TLXU 250697-0" → "TLXU2506970" (null when the text holds no container number). */
export function containerNumberIn(text: string): string | null {
  const m = CONTAINER_RE.exec(String(text ?? '').toUpperCase());
  return m ? `${m[1]}${m[2]}${m[3]}`.toUpperCase() : null;
}

const iso = (y: number, m: number, d: number) => {
  if (y < 100) y += 2000;
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
const monthNo = (name: string) => MONTHS[name.slice(0, 4).toLowerCase()] ?? MONTHS[name.slice(0, 3).toLowerCase()];
/**
 * "14-Feb-26", "14/02/2026", "14.02.26", "2026-02-14", "14 Feb 2026", "Feb 14, 2026", "14th Feb 2026",
 * an Excel date number (46067) → "YYYY-MM-DD". Numbers are read day first (Indian order) unless that
 * is impossible (2/14/26 → 14 Feb). A time after the date is ignored.
 */
export function parseLooseDate(s: string): string | null {
  const t = String(s ?? '')
    .trim()
    .replace(/(\d)(st|nd|rd|th)\b/gi, '$1')
    .replace(/[T ]\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, '')
    .trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(t);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[-/. ]+([A-Za-z]{3,9})\.?[-/., ]+(\d{2,4})$/.exec(t);
  if (m) {
    const mon = monthNo(m[2]);
    return mon ? iso(+m[3], mon, +m[1]) : null;
  }
  m = /^([A-Za-z]{3,9})\.?[-/. ]+(\d{1,2}),?[-/., ]+(\d{2,4})$/.exec(t);
  if (m) {
    const mon = monthNo(m[1]);
    return mon ? iso(+m[3], mon, +m[2]) : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(t);
  if (m) {
    const [a, b] = [+m[1], +m[2]];
    return b > 12 && a <= 12 ? iso(+m[3], a, b) : iso(+m[3], b, a);
  }
  // Excel stores dates as days since 1899-12-30 (36526 = 1 Jan 2000)
  m = /^(\d{5})(\.\d+)?$/.exec(t);
  if (m && +m[1] >= 36526 && +m[1] <= 73050) {
    const d = new Date(Date.UTC(1899, 11, 30) + +m[1] * 86400000);
    return iso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  return null;
}
const DATE_IN_TEXT =
  /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}(?:st|nd|rd|th)?[-/. ]+[A-Za-z]{3,9}\.?[-/., ]+\d{2,4}|[A-Za-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/;

/** Which field a column heading names (null = none of this list's fields). */
export function fieldForHeading(heading: string, fields: FieldDef[], taken: Set<string> = new Set()): string | null {
  const h = norm(heading).replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  const names = new Set(fields.map((f) => f.name));
  const has = (n: string) => names.has(n) && !taken.has(n);
  if (!h) return null;
  if (/stuff/.test(h) && has('stuffingDate')) return 'stuffingDate';
  if (/klik|rfid|e-? ?seal|one time lock|otl|bolt seal/.test(h) && has('sealNumber')) return 'sealNumber';
  if (/(line|liner|carrier|shipping|s\.? ?line|agent)\s*seal/.test(h) && has('lineSealNumber')) return 'lineSealNumber';
  if (/(container|cntr|ctnr)/.test(h) && !/type|size|count|qty|nos?\. of/.test(h) && has('containerNumber')) return 'containerNumber';
  if (/\bnet\b|\bn\.? ?wt/.test(h)) return has('netWeightMt') ? 'netWeightMt' : has('netWeightKg') ? 'netWeightKg' : null;
  if (/gross|\bg\.? ?wt/.test(h)) return has('grossWeightMt') ? 'grossWeightMt' : has('grossWeightKg') ? 'grossWeightKg' : null;
  if (/bag|pkgs?\b|packages|no\.? of (bags|pkgs)/.test(h) && has('totalBags')) return 'totalBags';
  if (/size|type/.test(h) && has('containerSize')) return 'containerSize';
  if (/seal/.test(h)) {
    // a plain "Seal no." is the container's own seal; a named one ("AL MAHA SEAL NO.", "buyer seal") is the buyer's
    const plain = /^(container )?seal( no\.?| number| #)?$/.test(h);
    if (plain && has('sealNumber')) return 'sealNumber';
    if (plain && has('lineSealNumber')) return 'lineSealNumber';
    if (has('buyerSealNumber')) return 'buyerSealNumber';
    if (has('sealNumber')) return 'sealNumber';
    if (has('lineSealNumber')) return 'lineSealNumber';
  }
  if (/^(date|dt\.?)$/.test(h) && has('stuffingDate')) return 'stuffingDate';
  return null;
}

/** Split pasted / OCR text into rows of cells: tabs if present, else 2+ spaces, else single spaces. */
export function cellsFromText(text: string): string[][] {
  const lines = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => l.trim());
  const tabbed = lines.some((l) => l.includes('\t'));
  return lines.map((l) => (tabbed ? l.split('\t') : l.trim().split(/\s{2,}|\s*\|\s*/)).map((c) => c.trim()));
}

interface Num {
  value: number;
  text: string;
  pos: number;
  decimal: boolean;
}

/** Recognise one row by the shape of its values; `skip` holds fields already set by headings. */
function byPattern(cells: string[], fields: FieldDef[], skip: Set<string>): ContainerRow | null {
  const names = new Set(fields.map((f) => f.name));
  let line = ' ' + cells.join('  ') + ' ';
  const cm = CONTAINER_RE.exec(line.toUpperCase());
  if (!cm) return null;
  const row: ContainerRow = { containerNumber: `${cm[1]}${cm[2]}${cm[3]}`.toUpperCase() };
  const cPos = cm.index;
  const blank = (from: number, len: number) => (line = line.slice(0, from) + ' '.repeat(len) + line.slice(from + len));
  blank(cm.index, cm[0].length);

  for (const dm of line.matchAll(new RegExp(DATE_IN_TEXT.source, 'g'))) {
    const d = parseLooseDate(dm[1]);
    if (!d) continue;
    if (names.has('stuffingDate')) row.stuffingDate = d;
    blank(dm.index, dm[0].length);
    break;
  }
  const bm = /\b(\d{1,3}(?:,\d{3})*|\d+)\s*(?:bags?|bgs|pkgs?|packages|nos)\b/i.exec(line);
  if (bm) {
    row.totalBags = Number(bm[1].replace(/,/g, ''));
    blank(bm.index, bm[0].length);
  }
  const sm = /\b(20|40|45)\s*(?:ft|feet|'|’|hc|gp|hq|std)\b/i.exec(line);
  if (sm) {
    const hc = /hc|hq/i.test(sm[0]);
    row.containerSize = sm[1] === '20' ? '20FT' : hc ? '40HC' : '40FT';
    blank(sm.index, sm[0].length);
  }
  // seal codes: letters + digits (KLIK21223647, W054881, SL-123456)
  const seals: { code: string; pos: number }[] = [];
  for (const m of line.matchAll(/\b(?=[A-Z0-9-]*[A-Z])(?=[A-Z0-9-]*\d{3})[A-Z0-9][A-Z0-9-]{3,22}\b/gi)) {
    const code = m[0].replace(/-+$/, '').toUpperCase();
    if (/^(MT|KG|KGS|NET|GROSS|BAGS?)$/.test(code)) continue;
    seals.push({ code, pos: m.index });
  }
  for (const s of seals) blank(s.pos, s.code.length);
  // numbers after the container number (a serial number before it is ignored)
  const nums: Num[] = [];
  for (const m of line.matchAll(/(?<![\w.])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?![\w])/g)) {
    if (m.index < cPos) continue;
    nums.push({ value: Number(m[1].replace(/,/g, '')), text: m[1], pos: m.index, decimal: m[1].includes('.') });
  }
  // weights: MT (≈5–40, usually with decimals) or kg (≥ 1,000); a whole number 100–4,999 is the bag count
  const weights: { kg: number }[] = [];
  for (const n of nums) {
    if (n.value >= 1000 && (n.decimal || n.value >= 5000)) weights.push({ kg: n.value });
    else if (n.value > 0 && n.value < 60 && (n.decimal || n.value >= 5)) weights.push({ kg: n.value * 1000 });
    else if (!n.decimal && n.value >= 50 && n.value < 5000 && row.totalBags === undefined) row.totalBags = n.value;
  }
  if (weights.length) {
    let [net, gross] = [weights[0].kg, weights[1]?.kg];
    if (gross !== undefined && gross < net) [net, gross] = [gross, net];
    row._netKg = net;
    if (gross !== undefined) row._grossKg = gross;
  }
  // which seal is which: the KLIK (one-time-lock) seal, else the first; of the others, one next to it
  // (before the weights) is the shipping line's seal and one after the figures is the buyer's
  const klik = seals.findIndex((s) => /^KLIK/.test(s.code));
  const main = klik >= 0 ? seals[klik] : seals[0];
  if (main) row.sealNumber = main.code;
  const rest = seals.filter((s) => s !== main);
  const firstFigure = Math.min(bm ? bm.index : Infinity, ...nums.map((n) => n.pos));
  const hasLine = names.has('lineSealNumber');
  const hasBuyer = names.has('buyerSealNumber');
  if (rest.length >= 2) {
    if (hasLine) row.lineSealNumber = rest[0].code;
    if (hasBuyer) row.buyerSealNumber = rest[hasLine ? 1 : 0].code;
  } else if (rest.length === 1) {
    const before = rest[0].pos < firstFigure;
    if (hasLine && (before || !hasBuyer)) row.lineSealNumber = rest[0].code;
    else if (hasBuyer) row.buyerSealNumber = rest[0].code;
  }
  if (row.lineSealNumber === undefined) delete row.lineSealNumber;
  for (const k of skip) delete row[k];
  return row;
}

const kgTo = (kg: number, field: string, scale = 3) => {
  const v = /Kg$/.test(field) ? kg : kg / 1000;
  return v.toFixed(scale);
};

/** Put a weight read from a cell into the field's unit (MT ↔ kg) using the heading, else its size. */
function weightFromCell(text: string, heading: string, field: string, scale = 3): string | null {
  const m = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/.exec(String(text ?? ''));
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  const saysKg = /\bkgs?\b/i.test(heading) || /\bkgs?\b/i.test(text);
  const saysMt = /\b(mt|ton|tons|tonnes?)\b/i.test(heading) || /\bmt\b/i.test(text);
  const isKg = saysKg || (!saysMt && n > 1000);
  return kgTo(isKg ? n : n * 1000, field, scale);
}

/**
 * Read container rows from a grid of cells (rows of strings). Returns rows holding only the given
 * fields, in their units (dates as YYYY-MM-DD, weights in MT or kg as the field says).
 */
export function parseContainerRows(input: string[][], fields: FieldDef[]): ContainerParse {
  const grid = Array.from(input ?? [], (r) => Array.from(r ?? [], (c) => String(c ?? '')));
  const byName = new Map(fields.map((f) => [f.name, f]));
  // heading row (may continue on the next row: "Gross wt" / "(MT)"): the best-scoring row near the top
  let heads: { idx: number; field: string; heading: string }[] = [];
  let headAt = -1;
  const score = (cells: string[]) => {
    const taken = new Set<string>();
    const cols: { idx: number; field: string; heading: string }[] = [];
    cells.forEach((c, idx) => {
      if (containerNumberIn(c)) return;
      const field = fieldForHeading(c, fields, taken);
      if (field) {
        taken.add(field);
        cols.push({ idx, field, heading: c });
      }
    });
    return cols;
  };
  for (let i = 0; i < Math.min(grid.length, 40); i++) {
    if (grid[i].some((c) => containerNumberIn(c))) break; // data started
    let cols = score(grid[i]);
    const next = grid[i + 1];
    if (next && !next.some((c) => containerNumberIn(c))) {
      const merged = grid[i].map((c, k) => `${c} ${next[k] ?? ''}`.trim());
      const mc = score(merged);
      if (mc.length > cols.length) cols = mc;
    }
    if (cols.some((c) => c.field === 'containerNumber') && cols.length >= 2 && cols.length > heads.length) {
      heads = cols;
      headAt = i;
    }
  }

  const rows: ContainerRow[] = [];
  const filled = new Set<string>();
  let skipped = 0;
  grid.forEach((cells, i) => {
    if (i <= headAt) return;
    if (!cells.some((c) => String(c).trim())) return;
    const row: ContainerRow = {};
    const fromHeads = new Set<string>();
    const cHead = heads.find((h) => h.field === 'containerNumber');
    const cno = cHead ? containerNumberIn(cells[cHead.idx] ?? '') : null;
    if (cno) {
      // same columns as the heading row: take each mapped cell
      row.containerNumber = cno;
      fromHeads.add('containerNumber');
      for (const h of heads) {
        if (h.field === 'containerNumber') continue;
        const f = byName.get(h.field)!;
        const raw = String(cells[h.idx] ?? '').trim();
        if (!raw) continue;
        let v: unknown = null;
        if (f.type === 'date') v = parseLooseDate(raw);
        else if (f.type === 'integer') {
          const m = /\d[\d,]*/.exec(raw);
          v = m ? Number(m[0].replace(/,/g, '')) : null;
        } else if (f.type === 'decimal') v = weightFromCell(raw, h.heading, h.field, f.scale ?? 3);
        else if (f.type === 'select') {
          const s = raw.toUpperCase().replace(/[\s'’]/g, '');
          v = f.options?.find((o) => s.includes(o.replace(/\s/g, ''))) ?? (/^20/.test(s) ? '20FT' : /HC|HQ/.test(s) ? '40HC' : /^40/.test(s) ? '40FT' : null);
        } else v = f.upper ? raw.toUpperCase() : raw;
        if (v !== null && v !== undefined && v !== '') {
          row[h.field] = v;
          fromHeads.add(h.field);
        }
      }
    }
    // patterns fill whatever the headings did not (or the whole row when there are no headings)
    const pat = byPattern(cells, fields, fromHeads);
    if (!row.containerNumber && !pat) {
      skipped++;
      return;
    }
    if (pat) {
      for (const [k, v] of Object.entries(pat)) {
        if (k === '_netKg' || k === '_grossKg') continue;
        if (row[k] === undefined) row[k] = v;
      }
      const netF = byName.has('netWeightMt') ? 'netWeightMt' : byName.has('netWeightKg') ? 'netWeightKg' : null;
      const grossF = byName.has('grossWeightMt') ? 'grossWeightMt' : byName.has('grossWeightKg') ? 'grossWeightKg' : null;
      if (netF && row[netF] === undefined && typeof pat._netKg === 'number') row[netF] = kgTo(pat._netKg, netF, byName.get(netF)!.scale ?? 3);
      if (grossF && row[grossF] === undefined && typeof pat._grossKg === 'number') row[grossF] = kgTo(pat._grossKg, grossF, byName.get(grossF)!.scale ?? 3);
    }
    const out: ContainerRow = {};
    for (const f of fields) {
      const v = row[f.name];
      out[f.name] = v === undefined || v === '' ? (f.default ?? null) : v;
      if (v !== undefined && v !== null && v !== '') filled.add(f.name);
    }
    rows.push(out);
  });
  // the same container listed twice (e.g. a repeated page heading block) is kept once
  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    const k = String(r.containerNumber);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { rows: unique, columns: fields.filter((f) => filled.has(f.name)).map((f) => f.label), skipped };
}

/** Pasted text → container rows (tabs from a sheet, or loose text from a PDF / message). */
export const parseContainerText = (text: string, fields: FieldDef[]) => parseContainerRows(cellsFromText(text), fields);
