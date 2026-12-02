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
  /** Most containers in a lot as a rule (the LC's limit when it gives one). */
  maxContainersPerLot: number;
  /** Fewest containers a lot is normally made of (default: the same as the most). */
  minContainersPerLot?: number;
  /** The lot size the plan aims for (the average). */
  targetContainersPerLot?: number;
  /** Most containers a lot may take as an exception, so no tiny piece is left over. */
  hardMaxContainersPerLot?: number;
  /** Used when the packing master has no container load. */
  defaultContainerLoadMt: number;
  /** The most the whole plan may ship, as % of the order (102 = up to 2% extra); with fitLots the plan fills up to it. */
  planPct?: number;
  /** ± % each packing may differ from its order (the LC tolerance, e.g. 2). */
  tolerancePct?: number;
  /** Fill the plan up towards planPct with whole containers, every packing within ± tolerance. */
  fitLots?: boolean;
  /** A line split across two lots never leaves a piece smaller than this many containers. */
  minPiece?: number;
  /** Containers chosen by hand for an order line (lineId → containers), instead of the worked-out count. */
  overrides?: Record<string, number>;
  /**
   * 'size' = biggest packing first (the 40 KG lots, then 10 KG, 5 KG …), port by port within a size;
   * 'port' = destination by destination, every packing of a port together;
   * 'order' = the order of the PO lines; 'dispatch' = earliest dispatch window first.
   */
  sequence?: 'size' | 'port' | 'order' | 'dispatch';
}

/** Lot sizes: aim 23, normally 22–24, 25 as an exception; with an LC limit of N a lot: aim N, N−2 … N, N+2 as an exception. */
export function lotSizes(lcMax?: number | null) {
  return lcMax && lcMax > 0 ? { min: Math.max(1, lcMax - 2), target: lcMax, max: lcMax, hardMax: lcMax + 2 } : { min: 22, target: 23, max: 24, hardMax: 25 };
}

const STD = lotSizes(null);
export const DEFAULT_PLAN_OPTIONS: PlanOptions = {
  maxContainersPerLot: STD.max,
  minContainersPerLot: STD.min,
  targetContainersPerLot: STD.target,
  hardMaxContainersPerLot: STD.hardMax,
  defaultContainerLoadMt: 23,
  planPct: 102,
  tolerancePct: 2,
  fitLots: true,
  minPiece: 2,
  sequence: 'size',
};

/**
 * Containers for one order line on its own, to the nearest whole container: of the order quantity when the plan
 * is fitted afterwards (fitLots), else of quantity × plan %.
 */
export function lineContainers(l: Pick<PlanLineInput, 'lineId' | 'quantityMt' | 'containerLoadMt'>, opts: PlanOptions = DEFAULT_PLAN_OPTIONS) {
  const load = l.containerLoadMt > 0 ? l.containerLoadMt : opts.defaultContainerLoadMt;
  const hand = l.lineId ? opts.overrides?.[l.lineId] : undefined;
  if (hand !== undefined && hand >= 0) return { load, containers: Math.floor(hand), byHand: true };
  const pct = opts.fitLots ? 1 : (opts.planPct ?? 100) / 100;
  return { load, containers: l.quantityMt > 0 ? Math.max(1, Math.round(r3((l.quantityMt * pct) / load))) : 0, byHand: false };
}

export interface LineContainers {
  load: number;
  containers: number;
  byHand: boolean;
  /** Containers added (+) or dropped (−) by the fitting. */
  adjusted: number;
}

/** Packing of a line, for grouping (the LC tolerance applies per packing). */
const packKey = (l: PlanLineInput) => l.packingTypeId ?? l.packingName ?? '?';
/** Size of the retail pack: 10 for "4 × 10 KG" (40 kg outer, 4 packs), 40 for a 40 KG bag. */
const unitKg = (l: PlanLineInput) => (l.packKg > 0 ? l.packKg / Math.max(1, l.innerPacks || 1) : 0);

/**
 * Containers for every order line (same order as `input`). Each line starts at its rounded order quantity; with
 * `fitLots` every packing is brought within ± tolerance of its order, and whole containers are added — never past
 * plan % of the whole order (102 = up to 2% extra) — to the packing furthest below its order. Lines set by hand
 * are never touched.
 */
export function planContainers(input: PlanLineInput[], opts: PlanOptions = DEFAULT_PLAN_OPTIONS): LineContainers[] {
  const out: LineContainers[] = input.map((l) => ({ ...lineContainers(l, opts), adjusted: 0 }));
  if (!opts.fitLots) return out;
  const tol = Math.max(0, opts.tolerancePct ?? 0) / 100;
  const cap = (input.reduce((s, l) => s + Math.max(0, l.quantityMt), 0) * (opts.planPct ?? 100)) / 100;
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
      let lo = Math.max(g.idx.length, Math.ceil(r3((g.orderMt * (1 - tol) - g.fixedMt) / g.load) - 1e-9));
      let hi = Math.floor(r3((g.orderMt * (1 + tol) - g.fixedMt) / g.load) + 1e-9);
      // no whole number of containers fits the band: either side of it — the cap on the total decides (extra if it fits)
      if (hi < lo) [lo, hi] = [Math.max(g.idx.length, hi), Math.max(g.idx.length, lo)];
      return { g, lo, hi };
    });
  const want = (i: number) => input[i].quantityMt / out[i].load - out[i].containers;
  const step = (b: (typeof band)[number], dir: 1 | -1) => {
    const i = [...b.g.idx].filter((x) => dir > 0 || out[x].containers > 1).sort((a, c) => (want(c) - want(a)) * dir)[0];
    if (i === undefined) return false;
    out[i].containers += dir;
    out[i].adjusted += dir;
    return true;
  };
  const share = (b: (typeof band)[number]) => (b.g.fixedMt + free(b.g) * b.g.load) / b.g.orderMt;
  const totalMt = () => out.reduce((s, x) => s + x.containers * x.load, 0);
  // 1. every packing inside its band
  for (const b of band) {
    while (free(b.g) < b.lo && step(b, 1));
    while (free(b.g) > b.hi && step(b, -1));
  }
  // 2. not over the cap: drop from the packing most over its order
  while (totalMt() > cap + 1e-6) {
    const b = band.filter((x) => free(x.g) > x.lo).sort((a, c) => share(c) - share(a))[0];
    if (!b || !step(b, -1)) break;
  }
  // 3. up to the cap: one container at a time to the packing furthest below its order, while it fits
  for (;;) {
    const room = cap - totalMt();
    const b = band.filter((x) => free(x.g) < x.hi && x.g.load <= room + 1e-6).sort((a, c) => share(a) - share(c))[0];
    if (!b || !step(b, 1)) break;
  }
  return out;
}

/** Order lines in the order lots are filled (see PlanOptions.sequence). */
function fillOrder(input: PlanLineInput[], sequence: PlanOptions['sequence']) {
  const ports: string[] = [];
  for (const l of input) {
    const p = (l.portId ?? l.portName ?? '').toString();
    if (!ports.includes(p)) ports.push(p);
  }
  return input
    .map((l, i) => ({ l, i, w: dispatchWindow(l.dispatchBy), p: ports.indexOf((l.portId ?? l.portName ?? '').toString()), u: unitKg(l) }))
    .filter((x) => x.l.quantityMt > 0)
    .sort(
      (a, b) =>
        (sequence === 'dispatch' ? a.w.key.localeCompare(b.w.key) : 0) ||
        (sequence === 'size' ? b.u - a.u : 0) ||
        (sequence === 'port' || sequence === 'size' ? a.p - b.p : 0) ||
        a.i - b.i,
    );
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
 * The export head's plan (the "Planning" sheet): every order line becomes whole 20' containers (planContainers),
 * then the lines fill lots one after another — biggest packing first by default. The number of lots is the total
 * ÷ the aimed lot size; lots stay between the normal least and most, and may go up to the exceptional most so a
 * line never leaves a piece smaller than `minPiece` containers behind.
 */
export function planLots(input: PlanLineInput[], opts: PlanOptions = DEFAULT_PLAN_OPTIONS): PlannedLot[] {
  if (opts.planPct === undefined) return planLotsByWindow(input, opts);
  const max = Math.max(1, Math.floor(opts.maxContainersPerLot));
  const min = Math.min(max, Math.max(1, Math.floor(opts.minContainersPerLot ?? max)));
  const target = Math.min(max, Math.max(min, Math.floor(opts.targetContainersPerLot ?? max)));
  const hardMax = Math.max(max, Math.floor(opts.hardMaxContainersPerLot ?? max));
  const minPiece = Math.max(1, Math.floor(opts.minPiece ?? 1));
  const counts = planContainers(input, opts);
  const ordered = fillOrder(input, opts.sequence);
  const total = ordered.reduce((s, x) => s + counts[x.i].containers, 0);
  // how many lots: the total at the aimed size, then kept inside the normal sizes where possible
  let k = Math.max(1, Math.round(total / target));
  while (k > 1 && Math.floor(total / k) < min && Math.ceil(total / (k - 1)) <= max) k--;
  while (Math.ceil(total / k) > max) k++;
  const lots: PlannedLot[] = [];
  let placed = 0;
  let cur: PlannedLot | null = null;
  let capOf = 0;
  const open = (w: { label: string; end: string | null }) => {
    const lotsLeft = Math.max(1, k - lots.length);
    // spread what is left evenly over the lots still to make
    capOf = Math.min(hardMax, Math.max(1, Math.ceil((total - placed) / lotsLeft)));
    cur = { lotNo: lots.length + 1, period: w.label, targetShipDate: w.end, lines: [], quantityMt: 0, bags: 0, containers: 0 };
    lots.push(cur);
    return cur;
  };
  for (const { l, i, w } of ordered) {
    const { load, containers } = counts[i];
    let left = containers;
    while (left > 0) {
      let lot: PlannedLot = cur ?? open(w);
      if (lot.containers >= capOf) lot = open(w);
      const room = capOf - lot.containers;
      const samePlace = lot.lines.some((x) => (x.packingTypeId ?? x.packingName) === (l.packingTypeId ?? l.packingName) && (x.portId ?? x.portName) === (l.portId ?? l.portName));
      let take = Math.min(room, left);
      if (take < left) {
        if (left - take < minPiece && lot.containers + left <= hardMax) take = left; // a tiny rest: this lot takes it all (exception)
        else if (left - take < minPiece && take - (minPiece - (left - take)) >= 1 && lot.containers + take - (minPiece - (left - take)) >= min)
          take -= minPiece - (left - take); // leave the next lot a proper piece
        else if (take < minPiece && !samePlace && lot.containers >= min) {
          lot = open(w); // a tiny piece here: close this lot, the line starts the next one
          continue;
        }
      }
      const qty = r3(take * load);
      const bags = l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
      lot.lines.push({ ...l, quantityMt: qty, bags, containers: take });
      lot.quantityMt = r3(lot.quantityMt + qty);
      lot.bags += bags;
      lot.containers += take;
      placed += take;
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

// ------------------------------------------------------------------ LC conditions the plan must meet

export interface LcRules {
  /** Containers allowed in one lot / shipment, when the LC limits it. */
  maxContainersPerLot: number | null;
  /** Most MT in one shipment (one bill of lading). */
  maxMtPerShipment: number | null;
  /** Least MT in one shipment. */
  minMtPerShipment: number | null;
  /** Most gross weight of one 20' container (MT). */
  maxGrossPerContainerMt: number | null;
  /** Each container carries one style of packing only. */
  singlePackingPerContainer: boolean;
  /** false = partial shipments not allowed (everything in one go). */
  partialShipments: boolean | null;
  /** The sentences the rules were read from, to show next to them. */
  evidence: string[];
}

/** The planning conditions written in an LC (45A / 46A / 47A / 43P), read from its text. */
export function lcRules(text: string | null | undefined, partial?: string | null): LcRules {
  const t = (text ?? '').toUpperCase().replace(/\s+/g, ' ');
  const ev: string[] = [];
  const hit = (rx: RegExp) => {
    const m = rx.exec(t);
    if (m) ev.push(m[0].trim());
    return m;
  };
  const n = (s: string | undefined) => (s ? Number(s.replace(/,/g, '')) : NaN);
  const cont =
    hit(/(?:MAXIMUM|MAX\.?|NOT MORE THAN|ONLY|UP ?TO)\s*(?:OF\s*)?(\d{1,3})\s*(?:X\s*)?(?:20\s*'?\s*(?:FT|FEET|FCL)?\s*)?CONTAINERS?\s*(?:PER|IN EACH|EACH|IN ONE|IN A)\s*(?:LOT|SHIPMENT|B\/?L|BILL)/) ??
    hit(/(\d{1,3})\s*(?:X\s*)?(?:20\s*'?\s*(?:FT|FEET)?\s*)?CONTAINERS?\s*(?:ONLY\s*)?(?:PER|IN EACH|EACH)\s*(?:LOT|SHIPMENT|B\/?L|BILL)/);
  const maxMt = hit(/MAXIMUM\s*(?:OF\s*)?([\d,]+(?:\.\d+)?)\s*M(?:ATRIC|ETRIC)?\.?\s*T(?:ONS?)?\.?\s*(?:IN|PER)\s*EACH\s*SHIPMENT/);
  const minMt = hit(/(?:LESS THAN\s*(?:A\s*)?MINIMUM\s*(?:QUANTITY\s*)?OF|MINIMUM\s*(?:QUANTITY\s*)?OF)\s*([\d,]+(?:\.\d+)?)\s*M(?:ETRIC|ATRIC)?\.?\s*T/);
  const gross = hit(/GROSS WEIGHT OF (?:A |EACH )?20\s*'?\s*(?:FEET|FT|FOOT)?\s*CONTAINER\s*(?:NOT TO|SHOULD NOT|SHALL NOT|MUST NOT)?\s*EXCEED\s*([\d.]+)\s*M/);
  const single = !!hit(/(?:EACH|EVERY) CONTAINER SHOULD CONTAIN ONLY (?:A )?SINGLE STYLE OF PACKING|ONLY SINGLE STYLE OF PACKING/);
  const p = (partial ?? '').toUpperCase();
  return {
    maxContainersPerLot: cont && n(cont[1]) > 0 ? n(cont[1]) : null,
    maxMtPerShipment: maxMt && n(maxMt[1]) > 0 ? n(maxMt[1]) : null,
    minMtPerShipment: minMt && n(minMt[1]) > 0 ? n(minMt[1]) : null,
    maxGrossPerContainerMt: gross && n(gross[1]) > 0 ? n(gross[1]) : null,
    singlePackingPerContainer: single,
    partialShipments: /NOT\s+ALLOWED|PROHIBITED/.test(p) ? false : /ALLOWED|PERMITTED/.test(p) ? true : null,
    evidence: ev,
  };
}

export interface LotCheck {
  lotNo: number;
  level: 'ok' | 'warn' | 'error';
  message: string;
}

/**
 * The planned lots against the LC: lot size (an exception above the LC's limit), bills of lading a lot needs when a
 * shipment may carry only so many MT (one per destination at least), the least MT a shipment may carry, partial shipments.
 */
export function lotChecks(lots: PlannedLot[], rules: LcRules, sizes: { max: number; hardMax: number }): LotCheck[] {
  const out: LotCheck[] = [];
  if (rules.partialShipments === false && lots.length > 1) out.push({ lotNo: 0, level: 'error', message: `The LC does not allow partial shipments, but the plan has ${lots.length} lots` });
  for (const lot of lots) {
    if (lot.containers > sizes.hardMax) out.push({ lotNo: lot.lotNo, level: 'error', message: `${lot.containers} containers — more than ${sizes.hardMax}` });
    else if (lot.containers > sizes.max) out.push({ lotNo: lot.lotNo, level: 'warn', message: `${lot.containers} containers — above the usual ${sizes.max} (exception)` });
    const byPort = new Map<string, number>();
    for (const l of lot.lines) byPort.set(l.portName ?? '—', r3((byPort.get(l.portName ?? '—') ?? 0) + l.quantityMt));
    for (const [port, mt] of byPort) {
      if (rules.maxMtPerShipment && mt > rules.maxMtPerShipment) {
        const bls = Math.ceil(mt / rules.maxMtPerShipment);
        out.push({ lotNo: lot.lotNo, level: 'warn', message: `${port}: ${mt} MT — needs ${bls} bills of lading (LC: at most ${rules.maxMtPerShipment} MT a shipment)` });
      }
      if (rules.minMtPerShipment && mt < rules.minMtPerShipment) out.push({ lotNo: lot.lotNo, level: 'error', message: `${port}: only ${mt} MT — the LC needs at least ${rules.minMtPerShipment} MT a shipment` });
    }
  }
  return out;
}
