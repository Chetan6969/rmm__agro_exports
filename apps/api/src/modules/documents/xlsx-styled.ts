/**
 * Small .xlsx writer with cell styles (fonts, fills, borders, alignment, number formats), merged
 * cells, column widths, row heights and A4 print setup. The community build of SheetJS does not
 * write styles, so the workbook XML is written here and zipped with SheetJS's own zip (CFB) writer.
 */
import * as XLSX from 'xlsx';

export type Edge = 'thin' | 'medium' | 'double';
export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  size?: number;
  color?: string; // "#RRGGBB"
  fill?: string; // "#RRGGBB"
  h?: 'left' | 'center' | 'right';
  v?: 'top' | 'center' | 'bottom';
  wrap?: boolean;
  numFmt?: string;
  border?: { l?: Edge; r?: Edge; t?: Edge; b?: Edge; color?: string };
}
export type Value = string | number | null | undefined;

const FONT = 'Calibri';
const BASE_SIZE = 9.5;

const esc = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
const argb = (hex: string) => `FF${hex.replace('#', '').toUpperCase()}`;
const colName = (c: number) => {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const ref = (r: number, c: number) => `${colName(c)}${r + 1}`;

/** Collects distinct fonts / fills / borders / formats and hands out cellXfs indexes. */
class Styles {
  private fonts: string[] = [`<font><sz val="${BASE_SIZE}"/><color rgb="FF111111"/><name val="${FONT}"/><family val="2"/></font>`];
  private fills: string[] = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  private borders: string[] = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  private fmts = new Map<string, number>();
  private xfs: string[] = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  private byKey = new Map<string, number>([['{}', 0]]);

  private idx(list: string[], xml: string): number {
    const i = list.indexOf(xml);
    if (i >= 0) return i;
    list.push(xml);
    return list.length - 1;
  }

  id(s: CellStyle = {}): number {
    const key = JSON.stringify(s);
    const hit = this.byKey.get(key);
    if (hit !== undefined) return hit;
    const font = this.idx(
      this.fonts,
      `<font>${s.bold ? '<b/>' : ''}${s.italic ? '<i/>' : ''}${s.underline ? '<u/>' : ''}<sz val="${s.size ?? BASE_SIZE}"/><color rgb="${argb(s.color ?? '#111111')}"/><name val="${FONT}"/><family val="2"/></font>`,
    );
    const fill = s.fill ? this.idx(this.fills, `<fill><patternFill patternType="solid"><fgColor rgb="${argb(s.fill)}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const b = s.border ?? {};
    const side = (tag: string, e?: Edge) => (e ? `<${tag} style="${e}"><color rgb="${argb(b.color ?? '#8C9BB0')}"/></${tag}>` : `<${tag}/>`);
    const border = this.idx(this.borders, `<border>${side('left', b.l)}${side('right', b.r)}${side('top', b.t)}${side('bottom', b.b)}<diagonal/></border>`);
    let fmt = 0;
    if (s.numFmt) {
      if (!this.fmts.has(s.numFmt)) this.fmts.set(s.numFmt, 164 + this.fmts.size);
      fmt = this.fmts.get(s.numFmt)!;
    }
    const align = `<alignment horizontal="${s.h ?? 'left'}" vertical="${s.v ?? 'top'}"${s.wrap ? ' wrapText="1"' : ''}/>`;
    this.xfs.push(
      `<xf numFmtId="${fmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`,
    );
    this.byKey.set(key, this.xfs.length - 1);
    return this.xfs.length - 1;
  }

  xml(): string {
    const fmts = [...this.fmts].map(([code, id]) => `<numFmt numFmtId="${id}" formatCode="${esc(code)}"/>`).join('');
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      (this.fmts.size ? `<numFmts count="${this.fmts.size}">${fmts}</numFmts>` : '') +
      `<fonts count="${this.fonts.length}">${this.fonts.join('')}</fonts>` +
      `<fills count="${this.fills.length}">${this.fills.join('')}</fills>` +
      `<borders count="${this.borders.length}">${this.borders.join('')}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      `<cellXfs count="${this.xfs.length}">${this.xfs.join('')}</cellXfs>` +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>'
    );
  }
}

export class StyledSheet {
  private cells = new Map<number, Map<number, { v: Value; s: number }>>();
  private merges: string[] = [];
  private heights = new Map<number, number>();

  constructor(
    readonly name: string,
    readonly widths: number[],
    private readonly styles: Styles,
  ) {}

  /** One cell. */
  set(r: number, c: number, v: Value, s: CellStyle = {}) {
    let row = this.cells.get(r);
    if (!row) this.cells.set(r, (row = new Map()));
    row.set(c, { v, s: this.styles.id(s) });
  }

  /**
   * A value across columns c1..c2 (merged when wider than one column). Every cell of the range gets
   * the style, so borders and fills cover the whole area; the row grows to fit wrapped text.
   */
  put(r: number, c1: number, c2: number, v: Value, s: CellStyle = {}) {
    for (let c = c1; c <= c2; c++) this.set(r, c, c === c1 ? v : null, s);
    if (c2 > c1) this.merges.push(`${ref(r, c1)}:${ref(r, c2)}`);
    if (typeof v === 'string' && v) this.fit(r, c1, c2, v, s.size ?? BASE_SIZE, !!s.wrap);
  }

  /** Row height in points (the tallest request wins). */
  height(r: number, pt: number) {
    this.heights.set(r, Math.max(this.heights.get(r) ?? 0, pt));
  }

  private fit(r: number, c1: number, c2: number, text: string, size: number, wrap: boolean) {
    const width = this.widths.slice(c1, c2 + 1).reduce((a, b) => a + b, 0);
    const perLine = Math.max(4, Math.floor((width * 1.1 * BASE_SIZE) / size));
    const lines = wrap ? text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0) : 1;
    this.height(r, Math.max(15, lines * size * 1.32 + 3));
  }

  xml(): string {
    const lastRow = Math.max(0, ...this.cells.keys());
    const cols = this.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
    const rows: string[] = [];
    for (let r = 0; r <= lastRow; r++) {
      const row = this.cells.get(r);
      const ht = this.heights.get(r);
      if (!row && !ht) continue;
      const cells = [...(row ?? new Map()).entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([c, { v, s }]) => {
          const at = `r="${ref(r, c)}"${s ? ` s="${s}"` : ''}`;
          if (typeof v === 'number' && Number.isFinite(v)) return `<c ${at}><v>${v}</v></c>`;
          if (typeof v === 'string' && v !== '') return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
          return `<c ${at}/>`;
        })
        .join('');
      rows.push(`<row r="${r + 1}"${ht ? ` ht="${ht.toFixed(1)}" customHeight="1"` : ''}>${cells}</row>`);
    }
    return (
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      `<dimension ref="A1:${ref(lastRow, this.widths.length - 1)}"/>` +
      '<sheetViews><sheetView workbookViewId="0" showGridLines="0" zoomScale="110"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="15"/>' +
      `<cols>${cols}</cols>` +
      `<sheetData>${rows.join('')}</sheetData>` +
      (this.merges.length ? `<mergeCells count="${this.merges.length}">${this.merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '') +
      '<printOptions horizontalCentered="1"/>' +
      '<pageMargins left="0.4" right="0.4" top="0.45" bottom="0.45" header="0.2" footer="0.2"/>' +
      '<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/>' +
      '</worksheet>'
    );
  }
}

export class StyledBook {
  private styles = new Styles();
  private sheets: StyledSheet[] = [];

  sheet(name: string, widths: number[]): StyledSheet {
    const s = new StyledSheet(name.slice(0, 31), widths, this.styles);
    this.sheets.push(s);
    return s;
  }

  toBuffer(): Buffer {
    const C = XLSX.CFB;
    const zip = C.utils.cfb_new();
    C.utils.cfb_del(zip, '/\u0001Sh33tJ5'); // the zip writer's placeholder entry
    const add = (p: string, xml: string) => C.utils.cfb_add(zip, p, Buffer.from(xml, 'utf8'));
    const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    add(
      '/[Content_Types].xml',
      head +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        this.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
        '</Types>',
    );
    add('/_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    add(
      '/xl/workbook.xml',
      `${head}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><bookViews><workbookView/></bookViews><sheets>` +
        this.sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>',
    );
    add(
      '/xl/_rels/workbook.xml.rels',
      `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        this.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${R}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
        `<Relationship Id="rId${this.sheets.length + 1}" Type="${R}/styles" Target="styles.xml"/>` +
        '</Relationships>',
    );
    this.sheets.forEach((s, i) => add(`/xl/worksheets/sheet${i + 1}.xml`, s.xml()));
    add('/xl/styles.xml', this.styles.xml());
    return C.write(zip, { fileType: 'zip', type: 'buffer', compression: true }) as Buffer;
  }
}
