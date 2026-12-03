/**
 * Packing weights: one counted bag on the documents is either a plain bag (40 KG jute) or a PP master bag
 * holding small bags (8 × 4 KG jute in a 32 KG master). From the packing master's bag fields:
 *   rice per counted bag = bag size × bags per master
 *   bag + packing weight = bags per master × empty bag weight + master bag weight
 * Every calculation (bags = net ÷ rice per bag, gross = net + bags × packing weight, container loads,
 * the buyer PO plan) reads those two, so filling the bag fields is enough.
 */

/** Empty weight (grams) of one bag by material and size — the export head's sheet of 2026-12-03.
 *  A size that is missing does not exist in that material. */
export const BAG_TARE_G: Record<string, Record<number, number>> = {
  Jute: { 1: 80, 2: 80, 3: 110, 4: 120, 5: 165, 10: 200, 30: 270, 40: 400 },
  'Non-woven': { 1: 30, 2: 40, 4: 50, 5: 60, 10: 110 },
};

/** Small bags (1–10 KG) go in a PP master bag: bags per master, the master's size and its empty weight (grams). */
export const MASTER_FOR_BAG: Record<number, { bags: number; masterKg: number; tareG: number }> = {
  1: { bags: 20, masterKg: 20, tareG: 60 },
  2: { bags: 20, masterKg: 40, tareG: 70 }, // "20X2 KG": 20 bags of 2 KG in a 40 KG master
  3: { bags: 10, masterKg: 30, tareG: 60 },
  4: { bags: 8, masterKg: 32, tareG: 70 },
  5: { bags: 8, masterKg: 40, tareG: 70 },
  10: { bags: 4, masterKg: 40, tareG: 70 },
};

const num = (v: unknown): number => {
  if (v === null || v === undefined || v === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};
const kg3 = (n: number) => (Math.round(n * 1000) / 1000).toFixed(3);

/**
 * Rice per counted bag and bag + packing weight (kg) worked out from the bag fields, or null when the
 * bag size or the empty bag weight is not filled (then the typed "Rice per bag" / "Bag + packing weight" stay).
 */
export function packingWeights(v: Record<string, unknown>): { netWeightKg: string; tareWeightKg: string } | null {
  const size = num(v.bagKg);
  const bagG = num(v.bagTareG);
  if (!(size > 0) || !(bagG >= 0)) return null;
  const n = Math.max(1, Math.round(num(v.bagsPerMaster)) || 1);
  const masterG = n > 1 ? num(v.masterBagTareG) || 0 : 0;
  return { netWeightKg: kg3(size * n), tareWeightKg: kg3((bagG * n + masterG) / 1000) };
}

/**
 * Form helper for the packing master: picking a material / bag size fills the empty bag weight from the
 * sheet and, for 1–10 KG bags, the master bag (bags per master, master bag weight); then the two
 * weights are worked out. `changed` = the field just edited (undefined on the server: weights only).
 */
export function derivePacking(v: Record<string, unknown>, changed?: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (changed === 'bagKg' || changed === 'material') {
    const size = num(v.bagKg);
    const g = BAG_TARE_G[String(v.material ?? '')]?.[size];
    if (g !== undefined) out.bagTareG = g;
    if (changed === 'bagKg' && size > 0) {
      const m = MASTER_FOR_BAG[size];
      out.bagsPerMaster = m ? m.bags : null;
      out.masterBagTareG = m ? m.tareG : null;
    }
  }
  const w = packingWeights({ ...v, ...out });
  if (w) Object.assign(out, w);
  return out;
}
