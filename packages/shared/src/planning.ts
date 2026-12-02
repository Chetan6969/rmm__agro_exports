/**
 * Automatic shipment planning (the "Planning" sheet, done by the ERP):
 *  order lines (pack size × destination port × quantity × dispatch date)
 *    → lots per dispatch period (month, P1 = 1–15 / P2 = 16–end), filled port by port
 *    → bags and 20' containers per lot line
 *    → packaging material to buy (outer bags, inner packs, tags, strips, seals) with the free %
 * and the document checklist every lot needs before it is complete. Pure functions.
 */

export interface PlanLineInput {
  /** Order line it comes from. */
  lineId: string | null;
  label: string;
  packingTypeId: string | null;
  packingName: string | null;
  /** Kilograms in one outer bag (e.g. 40 for "4 × 10 kg"). */
  packKg: number;
  /** Inner packs per outer bag (4 for "4 × 10 kg", 1 for a plain 40 kg bag). */
  innerPacks: number;
  /** MT one 20' container takes in this packing (from the packing master; 0 = unknown). */
  containerLoadMt: number;
  portId: string | null;
  portName: string | null;
  quantityMt: number;
  dispatchBy: string | null;
}

export interface PlanOptions {
  /** Most containers in one lot (one booking / one invoice). */
  maxContainersPerLot: number;
  /** Used when the packing master has no container load. */
  defaultContainerLoadMt: number;
  /** Target % of each order line (100 = the order quantity). */
  planPct?: number;
  /** ± % a packing's planned quantity may differ from the order (the LC tolerance, e.g. 2). */
  tolerancePct?: number;
  /** Within the tolerance, add or drop whole containers so the lots come out full. */
  fitLots?: boolean;
  /** A line split across two lots never leaves a piece smaller than this many containers. */
  minPiece?: number;
  /** Containers chosen by hand for an order line (lineId → containers), instead of the worked-out count. */
  overrides?: Record<string, number>;
  /**
   * 'port' = destination by destination, every packing of a port together (one port → as few lots as possible);
   * 'order' = lines in the order of the PO (packing by packing, port by port); 'dispatch' = by dispatch window first.
   */
  sequence?: 'port' | 'order' | 'dispatch';
}

export const DEFAULT_PLAN_OPTIONS: PlanOptions = { maxContainersPerLot: 25, defaultContainerLoadMt: 23, planPct: 100, tolerancePct: 2, fitLots: true, minPiece: 2, sequence: 'port' };

/** Containers for one order line on its own: (quantity × plan %) ÷ container load, to the nearest whole container. */
export function lineContainers(l: Pick<PlanLineInput, 'lineId' | 'quantityMt' | 'containerLoadMt'>, opts: PlanOptions = DEFAULT_PLAN_OPTIONS) {
  const load = l.containerLoadMt > 0 ? l.containerLoadMt : opts.defaultContainerLoadMt;
  const hand = l.lineId ? opts.overrides?.[l.lineId] : undefined;
  if (hand !== undefined && hand >= 0) return { load, containers: Math.floor(hand), byHand: true };
  const pct = (opts.planPct ?? 100) / 100;
  return { load, containers: l.quantityMt > 0 ? Math.max(1, Math.round(r3((l.quantityMt * pct) / load))) : 0, byHand: false };
}

export interface LineContainers {
  load: number;
  containers: number;
  byHand: boolean;
  /** Containers added (+) or dropped (−) within the tolerance to fill the lots. */
  adjusted: number;
}

/** Packing of a line, for grouping (the LC tolerance applies per packing). */
const packKey = (l: PlanLineInput) => l.packingTypeId ?? l.packingName ?? '?';

/**
 * Containers for every order line (same order as `input`). Each line starts at its own rounded count; then,
 * with `fitLots`, whole containers are added or dropped so the total fills complete lots — but every packing
 * stays within ± tolerance % of what was ordered, and lines set by hand are never touched.
 */
export function planContainers(input: PlanLineInput[], opts: PlanOptions = DEFAULT_PLAN_OPTIONS): LineContainers[] {
  const out: LineContainers[] = input.map((l) => ({ ...lineContainers(l, opts), adjusted: 0 }));
  const tol = Math.max(0, opts.tolerancePct ?? 0) / 100;
  const max = Math.max(1, Math.floor(opts.maxContainersPerLot));
  if (!opts.fitLots || !tol) return out;
  const pct = (opts.planPct ?? 100) / 100;
  // per packing: lines that may move, the order, and how far the plan may go (in containers)
  const groups = new Map<string, { idx: number[]; orderMt: number; fixedMt: number; load: number }>();
  input.forEach((l, i) => {
    if (l.quantityMt <= 0) return;
    const g = groups.get(packKey(l)) ?? { idx: [], orderMt: 0, fixedMt: 0, load: out[i].load };
    g.orderMt += l.quantityMt;
    if (out[i].byHand) g.fixedMt += out[i].containers * out[i].load;
    else g.idx.push(i);
    groups.set(packKey(l), g);
  });
  const free = (g: { idx: number[] }) => g.idx.reduce((s, i) => s + out[i].containers, 0);
  const band = [...groups.values()]
    .filter((g) => g.idx.length)
    .map((g) => {
      const lo = Math.max(g.idx.length, Math.ceil(r3((g.orderMt * (1 - tol) - g.fixedMt) / g.load) - 1e-9));
      const hi = Math.max(lo, Math.floor(r3((g.orderMt * (1 + tol) - g.fixedMt) / g.load) + 1e-9));
      return { g, lo, hi };
    });
  // the line of a packing that most wants one more (+1) or one less (−1) container
  const want = (i: number) => (input[i].quantityMt * pct) / out[i].load - out[i].containers;
  const step = (b: (typeof band)[number], dir: 1 | -1) => {
    const i = [...b.g.idx].filter((x) => dir > 0 || out[x].containers > 1).sort((a, c) => (want(c) - want(a)) * dir)[0];
    if (i === undefined) return false;
    out[i].containers += dir;
    out[i].adjusted += dir;
    return true;
  };
  // 1. every packing inside its band
  for (const b of band) {
    while (free(b.g) < b.lo && step(b, 1));
    while (free(b.g) > b.hi && step(b, -1));
  }
  // 2. the nearest total of full lots the bands allow
  const total = out.reduce((s, x) => s + x.containers, 0);
  const fixed = total - band.reduce((s, b) => s + free(b.g), 0);
  const lo = fixed + band.reduce((s, b) => s + b.lo, 0);
  const hi = fixed + band.reduce((s, b) => s + b.hi, 0);
  const options: number[] = [];
  for (let m = Math.ceil(lo / max) * max; m <= hi; m += max) options.push(m);
  if (!options.length) return out;
  const target = options.sort((a, c) => Math.abs(a - total) - Math.abs(c - total) || c - a)[0];
  let delta = target - total;
  while (delta !== 0) {
    const dir: 1 | -1 = delta > 0 ? 1 : -1;
    // the packing furthest from its order in that direction, with room left in its band
    const pick = band
      .filter((b) => (dir > 0 ? free(b.g) < b.hi : free(b.g) > b.lo))
      .sort((a, c) => {
        const gap = (b: (typeof band)[number]) => (b.g.orderMt * pct - b.g.fixedMt - free(b.g) * b.g.load) / b.g.load;
        return (gap(c) - gap(a)) * dir;
      })[0];
    if (!pick || !step(pick, dir)) break;
    delta -= dir;
  }
  return out;
}

/**
 * Order lines in the order lots are filled: 'port' keeps every packing of a destination together (ports in the
 * order the PO first names them), 'order' follows the PO, 'dispatch' takes the earliest dispatch window first.
 */
function fillOrder(input: PlanLineInput[], sequence: PlanOptions['sequence']) {
  const ports: string[] = [];
  for (const l of input) {
    const p = (l.portId ?? l.portName ?? '').toString();
    if (!ports.includes(p)) ports.push(p);
  }
  return input
    .map((l, i) => ({ l, i, w: dispatchWindow(l.dispatchBy), p: ports.indexOf((l.portId ?? l.portName ?? '').toString()) }))
    .filter((x) => x.l.quantityMt > 0)
    .sort((a, b) => (sequence === 'dispatch' ? a.w.key.localeCompare(b.w.key) : 0) || (sequence === 'port' ? a.p - b.p : 0) || a.i - b.i);
}

export interface PlannedLotLine extends Omit<PlanLineInput, 'quantityMt'> {
  quantityMt: number;
  bags: number;
  containers: number;
}

export interface PlannedLot {
  lotNo: number;
  /** "Dec 2026 · P1" — or "No date" when the order gives none. */
  period: string;
  /** Last day of the dispatch window (target ship date). */
  targetShipDate: string | null;
  lines: PlannedLotLine[];
  quantityMt: number;
  bags: number;
  containers: number;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Dispatch window of a date: P1 = 1st–15th, P2 = 16th–end of month. */
export function dispatchWindow(date: string | null): { key: string; label: string; end: string | null } {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { key: '9999-99-9', label: 'No date', end: null };
  const [y, m, d] = date.split('-').map(Number);
  const p = d <= 15 ? 1 : 2;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { key: `${y}-${String(m).padStart(2, '0')}-${p}`, label: `${MONTH[m - 1]} ${y} · P${p}`, end: `${y}-${String(m).padStart(2, '0')}-${p === 1 ? '15' : String(last)}` };
}

/**
 * The export head's plan (the "Planning" sheet): every order line becomes whole 20' containers (planContainers:
 * the plan %, then fitted within the LC tolerance so lots come out full), then the lines fill lots of at most N
 * containers one after another — port by port by default, so the packings of one destination share a lot. A line
 * may run on into the next lot, but never leaves a piece smaller than `minPiece` containers in either lot — then
 * the whole line starts the next lot instead.
 */
export function planLots(input: PlanLineInput[], opts: PlanOptions = DEFAULT_PLAN_OPTIONS): PlannedLot[] {
  if (opts.planPct === undefined) return planLotsByWindow(input, opts);
  const max = Math.max(1, Math.floor(opts.maxContainersPerLot));
  const minPiece = Math.max(1, Math.floor(opts.minPiece ?? 1));
  const counts = planContainers(input, opts);
  const ordered = fillOrder(input, opts.sequence);
  const lots: PlannedLot[] = [];
  let cur: PlannedLot | null = null;
  const open = (w: { label: string; end: string | null }) => {
    cur = { lotNo: lots.length + 1, period: w.label, targetShipDate: w.end, lines: [], quantityMt: 0, bags: 0, containers: 0 };
    lots.push(cur);
    return cur;
  };
  for (const { l, i, w } of ordered) {
    const { load, containers } = counts[i];
    let left = containers;
    while (left > 0) {
      let lot: PlannedLot = cur ?? open(w);
      let room = max - lot.containers;
      if (room <= 0) {
        lot = open(w);
        room = max;
      }
      const take = Math.min(room, left);
      // splitting here would leave a tiny piece in this lot or the next: start the next lot with the whole rest —
      // unless the piece just fills this lot up, or this lot already ships the same packing to the same port
      const samePlace = lot.lines.some((x) => (x.packingTypeId ?? x.packingName) === (l.packingTypeId ?? l.packingName) && (x.portId ?? x.portName) === (l.portId ?? l.portName));
      const fillsLot = take === room && left - take >= minPiece;
      if (take < left && lot.containers > 0 && !samePlace && !fillsLot && (take < minPiece || left - take < minPiece)) {
        lot = open(w);
        continue;
      }
      const qty = r3(take * load);
      const bags = l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
      lot.lines.push({ ...l, quantityMt: qty, bags, containers: take });
      lot.quantityMt = r3(lot.quantityMt + qty);
      lot.bags += bags;
      lot.containers += take;
      left -= take;
    }
  }
  return lots;
}

/** Earlier planning: lots per dispatch window, ports kept together, the full order quantity. */
function planLotsByWindow(input: PlanLineInput[], opts: PlanOptions): PlannedLot[] {
  const max = Math.max(1, Math.floor(opts.maxContainersPerLot));
  const groups = new Map<string, { label: string; end: string | null; lines: PlanLineInput[] }>();
  for (const l of input.filter((x) => x.quantityMt > 0)) {
    const w = dispatchWindow(l.dispatchBy);
    const g = groups.get(w.key) ?? { label: w.label, end: w.end, lines: [] };
    g.lines.push(l);
    groups.set(w.key, g);
  }
  const lots: PlannedLot[] = [];
  for (const [, g] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...g.lines].sort((a, b) => (a.portName ?? '').localeCompare(b.portName ?? '') || b.packKg - a.packKg);
    const state: { lot: PlannedLot | null } = { lot: null };
    const open = (): PlannedLot => {
      const lot: PlannedLot = { lotNo: lots.length + 1, period: g.label, targetShipDate: g.end, lines: [], quantityMt: 0, bags: 0, containers: 0 };
      lots.push(lot);
      state.lot = lot;
      return lot;
    };
    for (const l of sorted) {
      const load = l.containerLoadMt > 0 ? l.containerLoadMt : opts.defaultContainerLoadMt;
      let left = l.quantityMt;
      while (left > 0.0005) {
        const need = Math.ceil(r3(left / load) - 1e-9);
        // keep a port line in one lot when it fits a fresh lot, instead of splitting it across two
        const fits = state.lot && state.lot.containers < max && (need <= max - state.lot.containers || need > max);
        const cur: PlannedLot = fits ? state.lot! : open();
        const room = max - cur.containers;
        const take = Math.min(room, need);
        const qty = take >= need ? left : r3(take * load);
        const bags = l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
        cur.lines.push({ ...l, quantityMt: r3(qty), bags, containers: take });
        cur.quantityMt = r3(cur.quantityMt + qty);
        cur.bags += bags;
        cur.containers += take;
        left = r3(left - qty);
      }
    }
  }
  return lots;
}

// ------------------------------------------------------------------ packaging

/**
 * What goes into one counted (outer) bag:
 *  - a plain bag (40 / 30 / 25 / 20 KG): jute bag, inner bag, tag, strip — one each;
 *  - small packs in a master bag (4 × 10, 8 × 5, 10 × 3, 20 × 2, 20 × 1 KG …): every small pack has its own
 *    jute bag, tag and lock seal; the master PP bag has its own tag.
 */
export const PACKAGING_COMPONENTS = [
  { key: 'outer', label: 'Jute bag', small: true, plain: true },
  { key: 'inner', label: 'Inner bag', small: false, plain: true },
  { key: 'tag', label: 'Tag', small: true, plain: true },
  { key: 'strip', label: 'Strip', small: false, plain: true },
  { key: 'seal', label: 'Lock seal', small: true, plain: false },
  { key: 'master', label: 'Master PP bag', small: false, plain: false },
  { key: 'masterTag', label: 'Master bag tag', small: false, plain: false },
] as const;
export type PackagingComponent = (typeof PACKAGING_COMPONENTS)[number]['key'];
export const ALL_PACKAGING_COMPONENTS = PACKAGING_COMPONENTS.map((c) => c.key) as PackagingComponent[];

export interface PackagingNeed {
  component: PackagingComponent;
  label: string;
  packingTypeId: string | null;
  packingName: string;
  /** Counted (outer) bags planned. */
  bags: number;
  /** Pieces of this item per counted bag (4 small bags in a 4 × 10 KG master). */
  perBag: number;
  freePct: number;
  /** Bags × per bag × (1 + free %), to the nearest piece. */
  quantity: number;
}

const kgText = (n: number) => `${Math.round(n * 1000) / 1000} KG`;

/**
 * What to buy for the planned bags, per packing and item — the spare % (2%: shipped free with the cargo,
 * as the LC asks) on top. Items for small packs are named by the pack ("10 KG jute bag", "4X10 KG master PP bag").
 */
export function packagingNeeds(
  lines: { packingTypeId: string | null; packingName: string | null; bags: number; innerPacks: number; packKg?: number | null }[],
  freePct = 2,
  components: PackagingComponent[] = ALL_PACKAGING_COMPONENTS,
): PackagingNeed[] {
  const byPack = new Map<string, { packingTypeId: string | null; packingName: string; bags: number; innerPacks: number; packKg: number }>();
  for (const l of lines) {
    const key = l.packingTypeId ?? l.packingName ?? '?';
    const cur = byPack.get(key) ?? { packingTypeId: l.packingTypeId, packingName: l.packingName ?? 'Packing', bags: 0, innerPacks: Math.max(1, l.innerPacks || 1), packKg: Number(l.packKg ?? 0) };
    cur.bags += l.bags;
    byPack.set(key, cur);
  }
  const out: PackagingNeed[] = [];
  for (const p of byPack.values()) {
    const inMaster = p.innerPacks > 1;
    const unit = p.packKg > 0 ? p.packKg / p.innerPacks : 0;
    const small = unit ? kgText(unit) : '';
    const master = unit ? `${p.innerPacks}X${Math.round(unit * 1000) / 1000} KG` : `${p.innerPacks}X`;
    for (const c of PACKAGING_COMPONENTS.filter((x) => components.includes(x.key) && (inMaster ? x.small || x.key === 'master' || x.key === 'masterTag' : x.plain))) {
      const perBag = inMaster && c.small ? p.innerPacks : 1;
      const label = c.key === 'seal' ? 'Lock seal' : c.key === 'master' ? `${master} master PP bag` : c.key === 'masterTag' ? `${master} master bag tag` : `${inMaster ? small : p.packKg ? kgText(p.packKg) : p.packingName} ${c.label.toLowerCase()}`.trim();
      out.push({ component: c.key, label, packingTypeId: p.packingTypeId, packingName: p.packingName, bags: p.bags, perBag, freePct, quantity: Math.round(p.bags * perBag * (1 + freePct / 100) - 1e-9) });
    }
  }
  return out;
}

// ------------------------------------------------------------------ buying side

/** What a purchase order or purchase invoice is for. */
export const PURCHASE_CATEGORY_KEYS = ['PACKAGING', 'PADDY_RICE', 'SERVICE', 'OTHER'] as const;
export type PurchaseCategory = (typeof PURCHASE_CATEGORY_KEYS)[number];
export const PURCHASE_CATEGORIES: Record<PurchaseCategory, string> = { PACKAGING: 'Packaging', PADDY_RICE: 'Paddy / rice', SERVICE: 'Service (CHA, transport, testing…)', OTHER: 'Other' };

// ------------------------------------------------------------------ lot document checklist

/** Documents every lot needs, by market (keys are intake document kinds). */
export const LOT_DOC_CHECKLIST: Record<string, string[]> = {
  GULF: ['export_invoice', 'packing_list', 'booking', 'shipping_bill', 'bill_of_lading', 'certificate_of_origin', 'phytosanitary', 'fumigation', 'health_certificate', 'test_report', 'bill_of_exchange'],
  EU: ['export_invoice', 'packing_list', 'booking', 'eia_intimation', 'traceability', 'test_report', 'apeda', 'shipping_bill', 'bill_of_lading', 'certificate_of_origin', 'phytosanitary'],
};
export const checklistFor = (market: string | null | undefined) => LOT_DOC_CHECKLIST[market === 'EU' ? 'EU' : 'GULF'];

export const BL_STATUSES = ['PENDING', 'DRAFT', 'RECEIVED', 'RELEASED'] as const;
export const LOT_DOC_STATUSES = ['RECEIVED', 'NOT_NEEDED'] as const;
