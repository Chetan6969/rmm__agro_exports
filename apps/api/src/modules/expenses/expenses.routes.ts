/**
 * Sales → Expenses: every charge of a shipment, on its order (PO), lot or export invoice, with vendor,
 * bill no./date, GST, an optional foreign-currency bill, status and uploaded bills. Company-scoped (RLS
 * inside inTenantTx), gated by the `sales.expenses` permission, every write audited in the same
 * transaction. Rows live in shipment_charges, so the Orders lot editor, MIS and Directors see them too.
 */
import {
  CHARGE_CATEGORIES,
  CHARGE_CATEGORY_KEYS,
  CHARGE_STATUS_KEYS,
  OTHER_CHARGE_CATEGORY,
  chargeCategoryOrder,
  chargeCost,
  cmp,
  isDecimal,
  mul,
  round,
} from '@rmm/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { inTenantTx, requireCompany, requireCtx, requirePerm, type RequestContext } from '../../core/context.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import type { Tx } from '../../db/client.js';
import { files } from '../../db/schema/core.js';
import { docTables } from '../../db/schema/documents.js';
import { masterTables } from '../../db/schema/masters.js';
import { shipmentChargeFiles, shipmentCharges, shipments } from '../../db/schema/shipments.js';
import { liveChargesSql } from './sql.js';
import { buildCostTree, queryCharges, type Run } from './tree.js';

type Row = Record<string, unknown>;
const runOf = (tx: Tx): Run => async (q) => (await tx.execute(q)) as unknown as Row[];

/** '' / whitespace → null, so optional form fields can be sent blank. */
const blank = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable().optional());
const money = (msg: string) => z.string().trim().refine((v) => isDecimal(v) && cmp(v, 0) >= 0, msg);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date');

const chargeBody = z.object({
  chargeHeadId: blank(z.uuid()),
  label: blank(z.string().trim().max(128)),
  category: blank(z.enum(CHARGE_CATEGORY_KEYS)),
  shipmentId: blank(z.uuid()),
  proformaInvoiceId: blank(z.uuid()),
  commercialInvoiceId: blank(z.uuid()),
  qty: blank(money('Enter a quantity of 0 or more')),
  rate: blank(money('Enter a rate of 0 or more')),
  actualAmount: blank(money('Enter the bill amount (0 or more)')),
  fcCurrency: blank(z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code, e.g. USD')),
  fcAmount: blank(money('Enter the bill amount in that currency')),
  fxRate: blank(money('Enter the exchange rate')),
  gstAmount: blank(money('Enter GST of 0 or more')),
  gstClaimable: z.boolean().default(true),
  vendorId: blank(z.uuid()),
  vendorName: blank(z.string().trim().max(160)),
  billNo: blank(z.string().trim().max(64)),
  billDate: blank(day),
  status: z.enum(CHARGE_STATUS_KEYS).default('ESTIMATE'),
  paidDate: blank(day),
  note: blank(z.string().trim().max(1000)),
});
const createBody = chargeBody.extend({ fileIds: z.array(z.uuid()).max(20).default([]) });
const updateBody = chargeBody.extend({ version: z.number().int().positive() });
const deleteBody = z.object({ reason: z.string().trim().min(2, 'Give a short reason').max(500) });
const fileBody = z.object({ fileId: z.uuid() });

/** The lot / order / invoice a charge belongs to, checked and completed (lot → its order; invoice → its only lot). */
async function resolveLinks(tx: Tx, companyId: string, p: z.infer<typeof chargeBody>) {
  const pi = docTables.proformaInvoices.header;
  const ci = docTables.commercialInvoices.header;
  let lot: Row | undefined;
  let inv: Row | undefined;
  let order: Row | undefined;
  if (p.shipmentId) {
    [lot] = (await tx.select().from(shipments).where(and(eq(shipments.id, p.shipmentId), isNull(shipments.deletedAt)))) as Row[];
    if (!lot || lot.companyId !== companyId) throw badRequest('That lot is not available', { hint: 'It may have been deleted. Pick it again.', fields: { shipmentId: 'Not found' } });
    if (lot.status === 'CANCELLED') throw badRequest(`Lot ${String(lot.lotNo)} is cancelled`, { hint: 'Book the charge on the order or on an active lot.', fields: { shipmentId: 'Cancelled' } });
  }
  if (p.commercialInvoiceId) {
    [inv] = (await tx.select().from(ci).where(and(eq(ci.id, p.commercialInvoiceId), isNull(ci.deletedAt)))) as Row[];
    if (!inv || inv.companyId !== companyId) throw badRequest('That invoice is not available', { hint: 'It may have been deleted. Pick it again.', fields: { commercialInvoiceId: 'Not found' } });
    if (inv.status === 'CANCELLED') throw badRequest(`${String(inv.documentNumber)} is cancelled`, { fields: { commercialInvoiceId: 'Cancelled' } });
  }
  if (p.proformaInvoiceId) {
    [order] = (await tx.select().from(pi).where(and(eq(pi.id, p.proformaInvoiceId), isNull(pi.deletedAt)))) as Row[];
    if (!order || order.companyId !== companyId) throw badRequest('That order is not available', { hint: 'It may have been deleted. Pick it again.', fields: { proformaInvoiceId: 'Not found' } });
  }
  if (!lot && !inv && !order) {
    throw badRequest('Pick the order, lot or invoice this charge belongs to', { hint: 'Every charge sits on an order (PO), one of its lots, or an export invoice.', fields: { proformaInvoiceId: 'Required' } });
  }
  if (!lot && inv) {
    const lots = (await tx
      .select()
      .from(shipments)
      .where(and(eq(shipments.commercialInvoiceId, inv.id as string), isNull(shipments.deletedAt), sql`${shipments.status} <> 'CANCELLED'`))) as Row[];
    if (lots.length === 1) lot = lots[0];
  }
  if (lot) {
    if (order && order.id !== lot.proformaInvoiceId) {
      throw badRequest(`Lot ${String(lot.lotNo)} belongs to another order`, { hint: 'Pick a lot of this order, or change the order.', fields: { shipmentId: 'Other order' } });
    }
    if (inv && lot.commercialInvoiceId && lot.commercialInvoiceId !== inv.id) {
      throw badRequest(`Lot ${String(lot.lotNo)} is tied to another invoice`, { hint: 'Pick that lot’s own invoice, or leave the invoice blank.', fields: { commercialInvoiceId: 'Other lot' } });
    }
    // a lot charge follows the lot's invoice; it stores an invoice only while the lot has none
    return { shipmentId: lot.id as string, proformaInvoiceId: lot.proformaInvoiceId as string, commercialInvoiceId: lot.commercialInvoiceId ? null : ((inv?.id as string) ?? null) };
  }
  if (inv) {
    if (order && inv.proformaInvoiceId && inv.proformaInvoiceId !== order.id) {
      throw badRequest(`${String(inv.documentNumber)} belongs to another order`, { hint: 'Pick an invoice of this order, or change the order.', fields: { commercialInvoiceId: 'Other order' } });
    }
    return { shipmentId: null, proformaInvoiceId: (order?.id as string) ?? (inv.proformaInvoiceId as string) ?? null, commercialInvoiceId: inv.id as string };
  }
  return { shipmentId: null, proformaInvoiceId: order!.id as string, commercialInvoiceId: null };
}

/** All column values of a charge from the form: links, head snapshot, amounts (server-computed), bill details. */
async function chargeValues(tx: Tx, companyId: string, p: z.infer<typeof chargeBody>) {
  const links = await resolveLinks(tx, companyId, p);
  const heads = masterTables.chargeHeads;
  let head: Row | undefined;
  if (p.chargeHeadId) {
    [head] = (await tx.select().from(heads).where(and(eq(heads.id, p.chargeHeadId), isNull(heads.deletedAt)))) as Row[];
    if (!head) throw badRequest('That charge is not in the charge list', { hint: 'Pick it again, or add it in Masters → Charge heads.', fields: { chargeHeadId: 'Not found' } });
  }
  const label = p.label || (head?.name as string | undefined) || '';
  if (!label) throw badRequest('Pick a charge', { hint: 'Choose it from the list, or type a name.', fields: { chargeHeadId: 'Required' } });
  const headCat = head?.category as string | undefined;
  const category = p.category ?? (headCat && chargeCategoryOrder(headCat) < CHARGE_CATEGORY_KEYS.length ? headCat : OTHER_CHARGE_CATEGORY);

  // foreign-currency bill → the ₹ bill amount
  let actual = p.actualAmount ?? null;
  let fc: { fcCurrency: string | null; fcAmount: string | null; fxRate: string | null } = { fcCurrency: null, fcAmount: null, fxRate: null };
  if (p.fcCurrency && p.fcCurrency !== 'INR') {
    if (!p.fcAmount || !p.fxRate || cmp(p.fxRate, 0) <= 0) {
      throw badRequest(`Enter the ${p.fcCurrency} amount and its exchange rate`, { hint: 'The ₹ bill amount is worked out as amount × rate.', fields: { fcAmount: 'Required', fxRate: 'Required' } });
    }
    fc = { fcCurrency: p.fcCurrency, fcAmount: round(p.fcAmount, 2), fxRate: round(p.fxRate, 6) };
    actual = round(mul(p.fcAmount, p.fxRate, 6), 2);
  }
  const qty = round(p.qty ?? '1', 3);
  const rate = round(p.rate ?? '0', 2);
  const planned = round(mul(qty, rate, 2), 2);
  const gst = round(p.gstAmount ?? '0', 2);
  const actualAmount = actual == null ? null : round(actual, 2);
  // a bill amount means the bill is in
  const status = actualAmount != null && p.status === 'ESTIMATE' ? 'BILLED' : p.status;

  let vendorName = p.vendorName ?? null;
  if (p.vendorId) {
    const sp = masterTables.serviceProviders;
    const [v] = (await tx.select().from(sp).where(and(eq(sp.id, p.vendorId), isNull(sp.deletedAt)))) as Row[];
    if (!v) throw badRequest('That vendor is not available', { hint: 'Pick it again, or type the vendor name.', fields: { vendorId: 'Not found' } });
    vendorName = vendorName || (v.name as string);
  }
  return {
    ...links,
    chargeHeadId: (head?.id as string) ?? null,
    label,
    category,
    qty,
    rate,
    plannedAmount: planned,
    actualAmount,
    gstAmount: gst,
    gstClaimable: p.gstClaimable,
    amount: chargeCost({ planned, actual: actualAmount, gst, gstClaimable: p.gstClaimable }),
    ...fc,
    vendorId: p.vendorId ?? null,
    vendorName,
    billNo: p.billNo ?? null,
    billDate: p.billDate ?? null,
    status,
    paidDate: status === 'PAID' ? (p.paidDate ?? null) : null,
    note: p.note ?? null,
  };
}

async function getRow(tx: Tx, id: string): Promise<Row> {
  const [row] = (await tx.select().from(shipmentCharges).where(and(eq(shipmentCharges.id, id), isNull(shipmentCharges.deletedAt)))) as Row[];
  if (!row) throw notFound('Charge not found', 'It may have been deleted. Reload the page.');
  return row;
}

async function view(tx: Tx, id: string) {
  const [c] = await queryCharges(runOf(tx), 'INR', sql`c.id = ${id}`);
  if (!c) throw notFound('Charge not found', 'It may have been deleted, or its lot / invoice was cancelled.');
  return c;
}

async function attach(tx: Tx, ctx: RequestContext, companyId: string, chargeId: string, fileId: string) {
  const [f] = (await tx.select({ id: files.id, companyId: files.companyId, name: files.originalName }).from(files).where(eq(files.id, fileId))) as Row[];
  if (!f || f.companyId !== companyId) throw badRequest('That file is not available', { hint: 'Upload the bill again.', fields: { fileId: 'Not found' } });
  await tx.insert(shipmentChargeFiles).values({ companyId, chargeId, fileId, createdBy: ctx.userId }).onConflictDoNothing();
  return f;
}

export async function expensesRoutes(app: FastifyInstance) {
  /** The order → lot → invoice tree with every charge and its totals (₹). */
  app.get('/expenses/tree', async (req) => {
    const ctx = requireCtx(req);
    requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'view');
    return inTenantTx(ctx, (tx) => buildCostTree(runOf(tx), 'INR'));
  });

  /** The charge list by category (active heads), with how often each was used and the total spent. */
  app.get('/expenses/heads', async (req) => {
    const ctx = requireCtx(req);
    requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'view');
    return inTenantTx(ctx, async (tx) => {
      const rows = (await tx.execute(sql`
        with used as (
          select c.charge_head_id, count(*)::int as n, coalesce(sum(c.amount), 0)::text as spent
            from ${liveChargesSql} c where c.charge_head_id is not null group by 1)
        select h.id, h.code, h.name, h.category, h.unit, coalesce(h.default_amount, 0)::text as default_amount,
               coalesce(u.n, 0) as used, coalesce(u.spent, '0') as spent
          from charge_heads h
          left join used u on u.charge_head_id = h.id
         where h.deleted_at is null and h.is_active
         order by h.name`)) as unknown as Row[];
      const catOf = (c: unknown) => (chargeCategoryOrder(String(c ?? '')) < CHARGE_CATEGORY_KEYS.length ? String(c) : OTHER_CHARGE_CATEGORY);
      return {
        categories: CHARGE_CATEGORIES.map((c) => ({
          category: c.key,
          heads: rows
            .filter((r) => catOf(r.category) === c.key)
            .map((r) => ({ id: r.id, code: r.code, name: r.name, unit: r.unit, defaultAmount: r.default_amount, used: Number(r.used), spent: round(String(r.spent), 2) })),
        })),
      };
    });
  });

  app.get<{ Params: { id: string } }>('/expenses/:id', async (req) => {
    const ctx = requireCtx(req);
    requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'view');
    return inTenantTx(ctx, (tx) => view(tx, req.params.id));
  });

  app.post('/expenses', async (req) => {
    const ctx = requireCtx(req);
    const companyId = requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'create');
    const p = createBody.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const values = await chargeValues(tx, companyId, p);
      const [pos] = (await tx.execute(sql`select coalesce(max(position), 0) + 1 as n from shipment_charges where deleted_at is null and ${values.shipmentId ? sql`shipment_id = ${values.shipmentId}` : sql`shipment_id is null`}`)) as unknown as Row[];
      const [row] = (await tx
        .insert(shipmentCharges)
        .values({ ...values, companyId, position: Number(pos?.n ?? 1), createdBy: ctx.userId, updatedBy: ctx.userId })
        .returning()) as Row[];
      for (const fileId of p.fileIds) await attach(tx, ctx, companyId, row.id as string, fileId);
      await audit(tx, ctx, { entity: 'shipmentCharges', recordId: row.id as string, action: 'create', after: row, meta: p.fileIds.length ? { files: p.fileIds } : undefined });
      return view(tx, row.id as string);
    });
  });

  app.put<{ Params: { id: string } }>('/expenses/:id', async (req) => {
    const ctx = requireCtx(req);
    const companyId = requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'edit');
    const p = updateBody.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const [before] = (await tx.select().from(shipmentCharges).where(and(eq(shipmentCharges.id, req.params.id), isNull(shipmentCharges.deletedAt))).for('update')) as Row[];
      if (!before) throw notFound('Charge not found', 'It may have been deleted. Reload the page.');
      if (Number(before.version) !== p.version) throw conflict();
      const values = await chargeValues(tx, companyId, p);
      const [row] = (await tx
        .update(shipmentCharges)
        .set({ ...values, updatedAt: new Date(), updatedBy: ctx.userId, version: p.version + 1 })
        .where(eq(shipmentCharges.id, req.params.id))
        .returning()) as Row[];
      await audit(tx, ctx, { entity: 'shipmentCharges', recordId: req.params.id, action: 'update', before, after: row });
      return view(tx, req.params.id);
    });
  });

  app.delete<{ Params: { id: string } }>('/expenses/:id', async (req) => {
    const ctx = requireCtx(req);
    requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'delete');
    const { reason } = deleteBody.parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      const before = await getRow(tx, req.params.id);
      const now = new Date();
      await tx
        .update(shipmentCharges)
        .set({ deletedAt: now, deletedBy: ctx.userId, deleteReason: reason, updatedAt: now, updatedBy: ctx.userId })
        .where(eq(shipmentCharges.id, req.params.id));
      await audit(tx, ctx, { entity: 'shipmentCharges', recordId: req.params.id, action: 'delete', before, meta: { reason } });
      return { ok: true };
    });
  });

  /** Attach an uploaded bill (uploaded first with POST /files). */
  app.post<{ Params: { id: string } }>('/expenses/:id/files', async (req) => {
    const ctx = requireCtx(req);
    const companyId = requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'edit');
    const { fileId } = fileBody.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      await getRow(tx, req.params.id);
      const f = await attach(tx, ctx, companyId, req.params.id, fileId);
      await audit(tx, ctx, { entity: 'shipmentCharges', recordId: req.params.id, action: 'attach', meta: { fileId, name: f.name } });
      return view(tx, req.params.id);
    });
  });

  app.delete<{ Params: { id: string; fileId: string } }>('/expenses/:id/files/:fileId', async (req) => {
    const ctx = requireCtx(req);
    requireCompany(ctx);
    requirePerm(ctx, 'sales.expenses', 'edit');
    if (!/^[0-9a-f-]{36}$/i.test(req.params.fileId)) throw notFound('File not found');
    return inTenantTx(ctx, async (tx) => {
      await getRow(tx, req.params.id);
      const gone = await tx
        .delete(shipmentChargeFiles)
        .where(and(eq(shipmentChargeFiles.chargeId, req.params.id), eq(shipmentChargeFiles.fileId, req.params.fileId)))
        .returning({ id: shipmentChargeFiles.id });
      if (!gone.length) throw notFound('That bill is not on this charge', 'Reload the page.');
      await audit(tx, ctx, { entity: 'shipmentCharges', recordId: req.params.id, action: 'detach', meta: { fileId: req.params.fileId } });
      return view(tx, req.params.id);
    });
  });
}
