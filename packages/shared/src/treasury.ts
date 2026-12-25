/**
 * Treasury maths for the Directors' "Dollar hedging" and "Export interest" pages. Shared by the API
 * (authoritative figures) and the web app (live previews in the forms), so both always show the same
 * numbers. Exact decimals throughout (money.ts) — no floating point.
 */
import { cmp, div, mul, round, sub, type DecimalInput } from './money.js';

// ------------------------------------------------------------------ hedging

/** Every common way an exporter covers USD receivables. */
export const HEDGE_INSTRUMENTS = [
  { key: 'FORWARD', label: 'Forward contract', help: 'Bank forward: sell USD on a fixed date — or any day in an option-dated window — at a fixed rate.' },
  { key: 'OPTION', label: 'Currency option', help: 'Put = right to sell USD at the strike; call; or a zero-cost collar (bought put + sold call). A premium may be paid.' },
  { key: 'FUTURE', label: 'Currency future', help: 'Exchange-traded USD/INR future (NSE / BSE), settled daily against the market.' },
  { key: 'PCFC', label: 'PCFC / packing credit in FC', help: 'Pre-shipment loan in USD repaid from export proceeds — the conversion rate is fixed when the loan is taken (natural hedge).' },
  { key: 'NATURAL', label: 'Natural hedge', help: 'USD payables (imports, freight paid in USD) that offset USD receivables.' },
] as const;
export type HedgeInstrument = (typeof HEDGE_INSTRUMENTS)[number]['key'];
export const HEDGE_INSTRUMENT_KEYS = HEDGE_INSTRUMENTS.map((i) => i.key) as [HedgeInstrument, ...HedgeInstrument[]];
export const hedgeInstrument = (k: string) => HEDGE_INSTRUMENTS.find((x) => x.key === k);

export const OPTION_TYPES = ['PUT', 'CALL', 'COLLAR'] as const;
export type OptionType = (typeof OPTION_TYPES)[number];

/** OPEN = still has an unused amount · CLOSED = fully used · CANCELLED = ended by cancellation / roll-over. */
export const HEDGE_STATUSES = ['OPEN', 'CLOSED', 'CANCELLED'] as const;
export type HedgeStatus = (typeof HEDGE_STATUSES)[number];
/** What happened to a hedge: part of it used to convert a receipt, or part of it cancelled. */
export const HEDGE_EVENT_KINDS = ['UTILISE', 'CANCEL'] as const;
export type HedgeEventKind = (typeof HEDGE_EVENT_KINDS)[number];

/** Unused amount = amount − utilised − cancelled (never below 0). */
export function hedgeOpen(amount: DecimalInput, utilised: DecimalInput, cancelled: DecimalInput): string {
  const o = sub(sub(amount, utilised, 2), cancelled, 2);
  return cmp(o, 0) > 0 ? o : '0.00';
}

/** Status a hedge should carry, from its amounts. */
export function hedgeStatus(amount: DecimalInput, utilised: DecimalInput, cancelled: DecimalInput): HedgeStatus {
  if (cmp(hedgeOpen(amount, utilised, cancelled), 0) > 0) return 'OPEN';
  return cmp(utilised, 0) > 0 ? 'CLOSED' : 'CANCELLED';
}

/** Gain (+) / loss (−) in ₹ when cancelling: (contract rate − cancellation rate) × amount. */
export const cancellationPnl = (rate: DecimalInput, cancelRate: DecimalInput, amount: DecimalInput): string => mul(sub(rate, cancelRate, 6), amount, 2);

export interface HedgeForMtm {
  instrument: string;
  optionType?: string | null;
  /** Forward / future / loan rate, or the (put) strike for options — ₹ per unit. */
  rate: DecimalInput;
  /** Upper (sold-call) strike of a collar. */
  strikeHigh?: DecimalInput;
  premiumInr?: DecimalInput;
}

const positive = (v: string) => (cmp(v, 0) > 0 ? v : '0');

/**
 * Mark-to-market of a hedge's OPEN amount against today's spot, in ₹ — positive = in our favour (we sell
 * USD). A spot-based approximation: the bank's own MTM also prices the forward points left to maturity.
 *  Forward / Future / PCFC: (rate − spot) × open
 *  Put:  max(strike − spot, 0) × open − premium        Call: max(spot − strike, 0) × open − premium
 *  Collar (bought put at `rate`, sold call at `strikeHigh`): (max(rate − spot, 0) − max(spot − strikeHigh, 0)) × open − premium
 *  Natural hedge: 0 (it offsets; nothing to mark)
 */
export function hedgeMtm(h: HedgeForMtm, open: DecimalInput, spot: DecimalInput): string {
  if (spot === null || spot === undefined || spot === '' || cmp(open, 0) <= 0) return '0.00';
  const premium = h.premiumInr ? round(h.premiumInr, 2) : '0.00';
  switch (h.instrument) {
    case 'FORWARD':
    case 'FUTURE':
    case 'PCFC':
      return mul(sub(h.rate, spot, 6), open, 2);
    case 'OPTION': {
      if (h.optionType === 'CALL') return sub(mul(positive(sub(spot, h.rate, 6)), open, 2), premium, 2);
      if (h.optionType === 'COLLAR') {
        const put = positive(sub(h.rate, spot, 6));
        const call = h.strikeHigh ? positive(sub(spot, h.strikeHigh, 6)) : '0';
        return sub(mul(sub(put, call, 6), open, 2), premium, 2);
      }
      return sub(mul(positive(sub(h.rate, spot, 6)), open, 2), premium, 2); // PUT (default)
    }
    default:
      return '0.00';
  }
}

// ------------------------------------------------------------------ export interest

/** Every interest that comes with export finance; `direction` decides income vs cost. */
export const INTEREST_KINDS = [
  { key: 'USANCE', label: 'Usance interest', direction: 'income', help: 'Interest the buyer pays for the credit period of a usance / deferred-payment LC, usually remitted with the principal.' },
  { key: 'OVERDUE', label: 'Overdue interest', direction: 'income', help: 'Late-payment interest for the days the buyer paid after the due date.' },
  { key: 'DISCOUNTING', label: 'Bill discounting interest', direction: 'cost', help: 'Interest the bank deducts when it discounts / negotiates the export bill before maturity.' },
  { key: 'PACKING_CREDIT', label: 'Packing credit interest', direction: 'cost', help: 'Interest on PCFC / EPC pre-shipment loans, adjusted from the export proceeds.' },
  { key: 'SUBVENTION', label: 'Interest equalisation / subvention', direction: 'income', help: 'Government interest-equalisation benefit the bank credits on eligible export credit.' },
] as const;
export type InterestKind = (typeof INTEREST_KINDS)[number]['key'];
export const INTEREST_KIND_KEYS = INTEREST_KINDS.map((k) => k.key) as [InterestKind, ...InterestKind[]];
export const interestKind = (k: string) => INTEREST_KINDS.find((x) => x.key === k);
export const interestDirection = (k: string): 'income' | 'cost' => interestKind(k)?.direction ?? 'income';

/** EXPECTED = worked out, not yet received/paid · SETTLED = received or paid · WAIVED = not charged. */
export const INTEREST_STATUSES = ['EXPECTED', 'SETTLED', 'WAIVED'] as const;
export type InterestStatus = (typeof INTEREST_STATUSES)[number];

/** Market day-count: 360 for foreign currency, 365 for INR. */
export const defaultDayBasis = (currency: string | null | undefined): 360 | 365 => (String(currency ?? '').trim().toUpperCase() === 'INR' ? 365 : 360);

/** Calendar days from `from` to `to` (YYYY-MM-DD); 0 when either is missing or `to` is earlier. */
export function daysBetween(from: string | null | undefined, to: string | null | undefined): number {
  if (!from || !to) return 0;
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/** The date `days` after `from` (YYYY-MM-DD). */
export function addDays(from: string, days: number): string {
  return new Date(Date.parse(`${from.slice(0, 10)}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Simple interest = principal × rate% × days ÷ basis, to 2 decimals. */
export function interestAmount(principal: DecimalInput, ratePct: DecimalInput, days: number, basis: number = 360): string {
  if (!days || days <= 0 || !basis) return '0.00';
  return div(mul(mul(principal, ratePct, 6), String(days), 6), String(basis * 100), 2);
}
