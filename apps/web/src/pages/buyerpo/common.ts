/**
 * Buyer PO screens: shared shapes and helpers. A buyer PO is stored as an order whose source is
 * "Buyer PO / contract"; its original PDF and the LC are the inbox documents filed with it.
 */
import { api, qs } from '../../lib/api';

export type Row = Record<string, unknown>;

export interface IntakeItem {
  id: string;
  status: string;
  kind: string | null;
  fileId: string;
  fileName: string;
  orderId: string | null;
  fields: Record<string, { value: string; confidence: number; evidence: string }> | null;
  lines: { description: string; packing?: string | null; port: string | null; quantityMt: string | null; rate: string | null; packKg: number | null }[] | null;
  error?: string | null;
}

export const fileUrl = (fileId: string) => `/api/files/${fileId}`;

/** Upload one PDF into the document inbox (optionally straight into an order); returns the inbox item id. */
export async function uploadDocument(file: File, into: { orderId?: string } = {}): Promise<string> {
  const fd = new FormData();
  fd.append('file', file, file.name);
  const r = await api.post<{ id: string; fileName: string; duplicateOf: string | null; error?: string }[]>(`/intake/upload${qs(into)}`, fd);
  const first = r[0];
  if (!first) throw new Error('Nothing was uploaded');
  if (first.error) throw new Error(first.error);
  return first.duplicateOf ?? first.id;
}

/** Wait until the inbox has read the document (it reads in the background). */
export async function waitForReading(id: string, tries = 40): Promise<IntakeItem> {
  for (let i = 0; i < tries; i++) {
    const item = await api.get<IntakeItem>(`/intake/${id}`);
    if (item.status !== 'QUEUED' && item.status !== 'READING') return item;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Reading the document is taking too long. Open the Document inbox to see it.');
}

export const num = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

export const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** "1,234.500" */
export const mt = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
export const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const lineLabel = (l: Row, name: string) => String(l[`${name}Label`] ?? l[`${name}Text`] ?? '').trim();

/** Short port name for grid headings: "F110 DC Riyadh" / "RIYADH" → "Riyadh". */
export const portName = (s: string) => {
  const v = s.replace(/\b(F\d{3}|DC|PORT|-)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  return v ? v.charAt(0).toUpperCase() + v.slice(1).toLowerCase() : '—';
};

/**
 * The PO as the export head reads it: one row per packing, one column per destination,
 * quantity in MT, with the rate of the packing.
 */
export function orderGrid(lines: Row[]) {
  const ports: string[] = [];
  const rows = new Map<string, { packing: string; rate: number; cells: Map<string, number>; total: number }>();
  for (const l of lines) {
    const port = portName(lineLabel(l, 'destinationPortId') || '—');
    const packing = lineLabel(l, 'packingTypeId') || lineLabel(l, 'productId') || 'Packing';
    if (!ports.includes(port)) ports.push(port);
    const row = rows.get(packing) ?? { packing, rate: num(l.ratePerMt), cells: new Map(), total: 0 };
    row.cells.set(port, r3((row.cells.get(port) ?? 0) + num(l.quantityMt)));
    row.total = r3(row.total + num(l.quantityMt));
    rows.set(packing, row);
  }
  const list = [...rows.values()];
  const colTotals = ports.map((p) => r3(list.reduce((s, r) => s + (r.cells.get(p) ?? 0), 0)));
  return { ports, rows: list, colTotals, total: r3(colTotals.reduce((s, x) => s + x, 0)) };
}

/** Save an order back with changed lines, the way the document form does (only the fields the document has). */
export async function saveOrderLines(orderId: string, change: (lines: Row[]) => Row[]) {
  const { getDoc, containerFieldsOf } = await import('@rmm/shared');
  const def = getDoc('proformaInvoices')!;
  const rec = await api.get<Row & { lines: Row[]; terms?: Row[]; containers?: Row[]; version: number }>(`/documents/proformaInvoices/${orderId}`);
  const body: Row = {};
  for (const f of def.header) body[f.name] = rec[f.name];
  body.lines = change(rec.lines).map((l) => {
    const x: Row = { sourceLineId: l.sourceLineId ?? null };
    for (const f of def.lines) x[f.name] = l[f.name];
    return x;
  });
  body.terms = (rec.terms ?? []).filter((t) => String(t.content ?? '').trim()).map((t) => ({ tcTemplateId: t.tcTemplateId ?? null, content: t.content }));
  body.containers = (rec.containers ?? []).map((c) => Object.fromEntries(containerFieldsOf(def).map((f) => [f.name, c[f.name] === '' ? null : c[f.name]])));
  body.version = rec.version;
  return api.put(`/documents/proformaInvoices/${orderId}`, body);
}
