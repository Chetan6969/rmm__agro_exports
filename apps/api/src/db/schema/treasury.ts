/**
 * Treasury records kept by the directors (Directors → Dollar hedging / Export interest).
 *  - fx_hedges          one cover booked against USD (or other FC) receivables: forward, option, future,
 *                       PCFC loan or natural hedge — optionally tied to the order / invoice it covers.
 *  - fx_hedge_events    what happened to a hedge afterwards: part UTILISED to convert a receipt, or part
 *                       CANCELLED (incl. roll-over) with its gain/loss. Open amount = amount − Σ events.
 *  - export_interest    interest that comes with export finance: usance / overdue interest from the buyer,
 *                       bill discounting & packing-credit interest to the bank, interest-equalisation benefit.
 * Company-scoped and RLS-isolated (all three are in PRIVATE_COMPANY_TABLES in rls.ts); the Directors pages
 * read across companies on the admin connection, like the rest of the board.
 */
import { date, index, integer, numeric, pgTable, text, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { id, recordColumns } from './columns.js';
import { commercialInvoices, proformaInvoices } from './documents.js';
import { companies } from './masters.js';

export const fxHedges = pgTable(
  'fx_hedges',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    /** FORWARD | OPTION | FUTURE | PCFC | NATURAL (HEDGE_INSTRUMENTS in @rmm/shared). */
    instrument: text('instrument').notNull(),
    /** For OPTION: PUT | CALL | COLLAR. */
    optionType: text('option_type'),
    /** Bank / exchange / counterparty. */
    counterparty: text('counterparty'),
    /** Deal / contract number from the bank's confirmation. */
    reference: text('reference'),
    currencyCode: text('currency_code').notNull().default('USD'),
    bookingDate: date('booking_date').notNull(),
    /** Start of an option-dated forward's delivery window (blank = fixed-date). */
    maturityFrom: date('maturity_from'),
    maturityDate: date('maturity_date').notNull(),
    /** Foreign-currency amount covered. */
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    /** ₹ per unit: forward / future / loan rate, or the (put) strike of an option. */
    rate: numeric('rate', { precision: 12, scale: 4 }).notNull(),
    /** Upper (sold-call) strike of a collar. */
    strikeHigh: numeric('strike_high', { precision: 12, scale: 4 }),
    premiumInr: numeric('premium_inr', { precision: 18, scale: 2 }),
    proformaInvoiceId: uuid('proforma_invoice_id').references((): AnyPgColumn => proformaInvoices.id, { onDelete: 'set null' }),
    commercialInvoiceId: uuid('commercial_invoice_id').references((): AnyPgColumn => commercialInvoices.id, { onDelete: 'set null' }),
    /** OPEN | CLOSED | CANCELLED — kept in step with the events (hedgeStatus in @rmm/shared). */
    status: text('status').notNull().default('OPEN'),
    /** The hedge this one replaced on a roll-over. */
    rolledFromId: uuid('rolled_from_id'),
    note: text('note'),
    ...recordColumns(),
  },
  (t) => [
    index('fx_hedges_company_idx').on(t.companyId),
    index('fx_hedges_order_idx').on(t.proformaInvoiceId),
    index('fx_hedges_maturity_idx').on(t.maturityDate),
  ],
);

export const fxHedgeEvents = pgTable(
  'fx_hedge_events',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    hedgeId: uuid('hedge_id')
      .notNull()
      .references((): AnyPgColumn => fxHedges.id, { onDelete: 'cascade' }),
    /** UTILISE | CANCEL. */
    kind: text('kind').notNull(),
    eventDate: date('event_date').notNull(),
    amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
    /** Utilisation: rate realised. Cancellation: the bank's cancellation rate. */
    rate: numeric('rate', { precision: 12, scale: 4 }),
    /** Cancellation gain (+) / loss (−) in ₹. */
    pnlInr: numeric('pnl_inr', { precision: 18, scale: 2 }),
    /** Utilisation: the export invoice whose receipt was converted. */
    commercialInvoiceId: uuid('commercial_invoice_id').references((): AnyPgColumn => commercialInvoices.id, { onDelete: 'set null' }),
    note: text('note'),
    ...recordColumns(),
  },
  (t) => [index('fx_hedge_events_hedge_idx').on(t.hedgeId), index('fx_hedge_events_company_idx').on(t.companyId)],
);

export const exportInterest = pgTable(
  'export_interest',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    commercialInvoiceId: uuid('commercial_invoice_id').references((): AnyPgColumn => commercialInvoices.id, { onDelete: 'set null' }),
    /** Packing credit is often against the order rather than an invoice. */
    proformaInvoiceId: uuid('proforma_invoice_id').references((): AnyPgColumn => proformaInvoices.id, { onDelete: 'set null' }),
    /** USANCE | OVERDUE | DISCOUNTING | PACKING_CREDIT | SUBVENTION (INTEREST_KINDS in @rmm/shared). */
    kind: text('kind').notNull(),
    counterparty: text('counterparty'),
    reference: text('reference'),
    currencyCode: text('currency_code').notNull().default('USD'),
    principal: numeric('principal', { precision: 18, scale: 2 }).notNull(),
    /** Annual rate in percent, e.g. 6.5000. */
    ratePct: numeric('rate_pct', { precision: 8, scale: 4 }).notNull(),
    fromDate: date('from_date').notNull(),
    toDate: date('to_date').notNull(),
    /** 360 (FC market convention) or 365 (INR). */
    dayBasis: integer('day_basis').notNull().default(360),
    /** principal × rate × days ÷ basis, worked out on save. */
    computedAmount: numeric('computed_amount', { precision: 18, scale: 2 }).notNull().default('0'),
    /** What was actually received / paid, once settled. */
    actualAmount: numeric('actual_amount', { precision: 18, scale: 2 }),
    /** EXPECTED | SETTLED | WAIVED. */
    status: text('status').notNull().default('EXPECTED'),
    settledDate: date('settled_date'),
    note: text('note'),
    ...recordColumns(),
  },
  (t) => [
    index('export_interest_company_idx').on(t.companyId),
    index('export_interest_invoice_idx').on(t.commercialInvoiceId),
    index('export_interest_order_idx').on(t.proformaInvoiceId),
  ],
);
