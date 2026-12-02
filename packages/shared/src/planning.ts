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
  /** % of each order line that is planned (98 = the LC's −2% tolerance). */
  planPct?: number;
  /** A line split across two lots never leaves a piece smaller than this many containers. */
  minPiece?: number;
  /** Containers chosen by hand for an order line (lineId → containers), instead of the worked-out count. */
  overrides?: Record<string, number>;
  /** 'order' = lines in the order of the PO (packing by packing, port by port); 'dispatch' = by dispatch window first. */
  sequence?: 'order' | 'dispatch';
}

export const DEFAULT_PLAN_OPTIONS: PlanOptions = { maxContainersPerLot: 25, defaultContainerLoadMt: 23, planPct: 98, minPiece: 2, sequence: 'order' };

/** Containers for one order line: (quantity × plan %) ÷ container load, to the nearest whole container. */
export function lineContainers(l: Pick<PlanLineInput, 'lineId' | 'quantityMt' | 'containerLoadMt'>, opts: PlanOptions = DEFAULT_PLAN_OPTIONS) {
  const load = l.containerLoadMt > 0 ? l.containerLoadMt : opts.defaultContainerLoadMt;
  const hand = l.lineId ? opts.overrides?.[l.lineId] : undefined;
  if (hand !== undefined && hand >= 0) return { load, containers: Math.floor(hand), byHand: true };
  const pct = (opts.planPct ?? 100) / 100;
  return { load, containers: l.quantityMt > 0 ? Math.max(1, Math.round(r3((l.quantityMt * pct) / load))) : 0, byHand: false };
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
 * The export head's plan (the "Planning" sheet): every order line becomes whole 20' containers at the plan %
 * (lineContainers), then the lines fill lots of at most N containers one after another, in the order of the PO
 * (packing by packing, port by port). A line may run on into the next lot, but never leaves a piece smaller
 * than `minPiece` containers in either lot — then the whole line starts the next lot instead.
 */
export function planLots(input: PlanLineInput[], opts: PlanOptions = DEFAULT_PLAN_OPTIONS): PlannedLot[] {
  if (opts.planPct === undefined) return planLotsByWindow(input, opts);
  const max = Math.max(1, Math.floor(opts.maxContainersPerLot));
  const minPiece = Math.max(1, Math.floor(opts.minPiece ?? 1));
  const ordered = input
    .map((l, i) => ({ l, i, w: dispatchWindow(l.dispatchBy) }))
    .filter((x) => x.l.quantityMt > 0)
    .sort((a, b) => (opts.sequence === 'dispatch' ? a.w.key.localeCompare(b.w.key) : 0) || a.i - b.i);
  const lots: PlannedLot[] = [];
  let cur: PlannedLot | null = null;
  const open = (w: { label: string; end: string | null }) => {
    cur = { lotNo: lots.length + 1, period: w.label, targetShipDate: w.end, lines: [], quantityMt: 0, bags: 0, containers: 0 };
    lots.push(cur);
    return cur;
  };
  for (const { l, w } of ordered) {
    const { load, containers } = lineContainers(l, opts);
    let left = containers;
    while (left > 0) {
      let lot: PlannedLot = cur ?? open(w);
      let room = max - lot.containers;
      if (room <= 0) {
        lot = open(w);
        room = max;
      }
      const take = Math.min(room, left);
      // splitting here would leave a tiny piece in this lot or the next: start the next lot with the whole rest
      if (take < left && lot.containers > 0 && (take < minPiece || left - take < minPiece)) {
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
