/**
 * Order planning: a proforma invoice (the order) is split into shipments (lots). Each shipment
 * carries qty, containers, target date, market (Gulf/EU) and planned charges, and later links to
 * the production order / commercial invoice / OBL made for it (pipeline, phase 3). Company-scoped
 * and RLS-isolated (both tables are in PRIVATE_COMPANY_TABLES in rls.ts).
 */
import type { PipelineStep } from '@rmm/shared';
import { boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { id, recordColumns } from './columns.js';
import { files } from './core.js';
import { commercialInvoices, proformaInvoices } from './documents.js';
import { companies } from './masters.js';

export const shipments = pgTable(
  'shipments',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    proformaInvoiceId: uuid('proforma_invoice_id')
      .notNull()
      .references((): AnyPgColumn => proformaInvoices.id, { onDelete: 'cascade' }),
    lotNo: integer('lot_no').notNull(),
    market: text('market').notNull().default('GULF'), // GULF | EU
    quantityMt: numeric('quantity_mt', { precision: 14, scale: 3 }).notNull().default('0'),
    containerCount: integer('container_count').notNull().default(0),
    targetShipDate: date('target_ship_date'),
    status: text('status').notNull().default('PLANNED'), // PLANNED | IN_PROGRESS | SHIPPED | CANCELLED
    notes: text('notes'),
    // Pipeline links (phase 3) — filled when the matching document is created for this shipment.
    productionOrderId: uuid('production_order_id'),
    commercialInvoiceId: uuid('commercial_invoice_id'),
    oceanBillId: uuid('ocean_bill_id'),
    // Tracking (the old "Track Sheet"): filled by hand or from confirmed documents in the inbox.
    period: text('period'),
    shippingLine: text('shipping_line'),
    bookingNo: text('booking_no'),
    vessel: text('vessel'),
    etd: date('etd'),
    eta: date('eta'),
    invoiceNumber: text('invoice_number'),
    invoiceAmount: numeric('invoice_amount', { precision: 15, scale: 2 }),
    blNumber: text('bl_number'),
    blDate: date('bl_date'),
    /** PENDING | DRAFT | RECEIVED | RELEASED */
    blStatus: text('bl_status').notNull().default('PENDING'),
    sbNumber: text('sb_number'),
    sbDate: date('sb_date'),
    leoDate: date('leo_date'),
    // Export-invoice lifecycle (director's track sheet): customs manifest, origin/destination, dispatch and courier.
    origin: text('origin'), // loading point / port of dispatch (e.g. Powerkheda, Mundra)
    destination: text('destination'), // discharge port / destination (free text)
    factoryDispatchDate: date('factory_dispatch_date'), // last container stuffing / truck dispatch from factory
    egmNo: text('egm_no'), // Export General Manifest number
    egmDate: date('egm_date'),
    gatewayEgm: text('gateway_egm'), // gateway-port EGM number
    docDispatchDate: date('doc_dispatch_date'), // date the export documents were couriered
    dhlDetails: text('dhl_details'), // courier (DHL) AWB / tracking details
    ...recordColumns(),
  },
  (t) => [index('shipments_company_idx').on(t.companyId), index('shipments_pi_idx').on(t.proformaInvoiceId)],
);

/**
 * One shipment charge / expense. Attached to a lot, an order (PO) or an export invoice — at least one.
 * Lot charges are planned in Orders; every charge can carry vendor, bill no., GST and uploaded bills
 * (Sales → Expenses). `amount` is the cost counted everywhere (MIS, Directors): the bill if known, else
 * the estimate, plus GST only when GST cannot be claimed back (shared `chargeCost`).
 */
export const shipmentCharges = pgTable(
  'shipment_charges',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    shipmentId: uuid('shipment_id').references((): AnyPgColumn => shipments.id, { onDelete: 'cascade' }),
    proformaInvoiceId: uuid('proforma_invoice_id').references((): AnyPgColumn => proformaInvoices.id, { onDelete: 'set null' }),
    commercialInvoiceId: uuid('commercial_invoice_id').references((): AnyPgColumn => commercialInvoices.id, { onDelete: 'set null' }),
    chargeHeadId: uuid('charge_head_id'),
    label: text('label').notNull(),
    /** Cost category snapshot (from the charge head) — one of the 13 CHARGE_CATEGORIES. */
    category: text('category'),
    qty: numeric('qty', { precision: 14, scale: 3 }).notNull().default('1'),
    rate: numeric('rate', { precision: 15, scale: 2 }).notNull().default('0'),
    /** Planned estimate = qty × rate. */
    plannedAmount: numeric('planned_amount', { precision: 15, scale: 2 }).notNull().default('0'),
    /** The bill's taxable amount once known (null = not billed yet). */
    actualAmount: numeric('actual_amount', { precision: 15, scale: 2 }),
    /** Cost counted = chargeCost(planned, actual, gst, gstClaimable). */
    amount: numeric('amount', { precision: 15, scale: 2 }).notNull().default('0'),
    vendorId: uuid('vendor_id'),
    vendorName: text('vendor_name'),
    billNo: text('bill_no'),
    billDate: date('bill_date'),
    gstAmount: numeric('gst_amount', { precision: 15, scale: 2 }).notNull().default('0'),
    /** true = GST comes back as input tax credit (not a cost). */
    gstClaimable: boolean('gst_claimable').notNull().default(true),
    /** Optional: the bill was in a foreign currency — fc_amount × fx_rate = the ₹ actual amount. */
    fcCurrency: text('fc_currency'),
    fcAmount: numeric('fc_amount', { precision: 15, scale: 2 }),
    fxRate: numeric('fx_rate', { precision: 14, scale: 6 }),
    /** ESTIMATE | BILLED | PAID */
    status: text('status').notNull().default('ESTIMATE'),
    paidDate: date('paid_date'),
    note: text('note'),
    position: integer('position').notNull().default(0),
    ...recordColumns(),
  },
  (t) => [
    index('shipment_charges_shipment_idx').on(t.shipmentId),
    index('shipment_charges_company_idx').on(t.companyId),
    index('shipment_charges_order_idx').on(t.proformaInvoiceId),
    index('shipment_charges_invoice_idx').on(t.commercialInvoiceId),
  ],
);

/** Uploaded bills of a charge (one charge can have several files). */
export const shipmentChargeFiles = pgTable(
  'shipment_charge_files',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    chargeId: uuid('charge_id')
      .notNull()
      .references((): AnyPgColumn => shipmentCharges.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references((): AnyPgColumn => files.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid('created_by'),
  },
  (t) => [uniqueIndex('shipment_charge_files_uq').on(t.chargeId, t.fileId), index('shipment_charge_files_company_idx').on(t.companyId)],
);

/** Manual pipeline steps per shipment (document-backed steps are derived from the shipment's links). */
export const shipmentStages = pgTable(
  'shipment_stages',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references((): AnyPgColumn => shipments.id, { onDelete: 'cascade' }),
    stageKey: text('stage_key').notNull(),
    done: boolean('done').notNull().default(false),
    doneDate: date('done_date'),
    note: text('note'),
    /** Checkpoint deliberately not needed for this lot (with the reason why). */
    skipped: boolean('skipped').notNull().default(false),
    skipReason: text('skip_reason'),
    /** Proof attached when ticking (photo / scan in files). */
    fileId: uuid('file_id'),
    doneBy: uuid('done_by'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('shipment_stages_uq').on(t.shipmentId, t.stageKey)],
);

/** A company's own checkpoint path per market (overrides the built-in PIPELINE_TEMPLATES). */
export const pipelineTemplates = pgTable(
  'pipeline_templates',
  {
    companyId: uuid('company_id')
      .notNull()
      .references((): AnyPgColumn => companies.id, { onDelete: 'restrict' }),
    market: text('market').notNull(),
    steps: jsonb('steps').$type<PipelineStep[]>().notNull(),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid('updated_by'),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.market] })],
);
