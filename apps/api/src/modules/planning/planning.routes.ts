/**
 * Semi-automatic planning and follow-up of an order:
 *  /planning/:piId            order lines → proposed lots (preview), apply, packaging requirement
 *  /packaging-items/:id       supplier / rate / quantity of one packaging line
 *  /vendor-pos                our purchase orders to packaging suppliers (+ PDF)
 *  /tracker                   every lot with its booking, BL, shipping bill, documents and payment
 *  /shipments/:id/documents   the lot's document checklist; /shipments/:id/tracking its tracking fields
 */
import {
  add,
  BL_STATUSES,
  businessDate,
  checklistFor,
  DEFAULT_PLAN_OPTIONS,
  innerPacks,
  intakeKind,
  isDecimal,
  componentsFor,
  matchSupplier,
  parseSupplierHintText,
  mul,
  packagingNeeds,
  PACKAGING_COMPONENTS,
  ALL_PACKAGING_COMPONENTS,
  planLots,
  lcRules,
  lotSizes,
  PURCHASE_CATEGORY_KEYS,
  round,
  amountInWords,
  type PackagingComponent,
  type PlanLineInput,
  type PlannedLot,
} from '@rmm/shared';
import { and, asc, desc, eq, inArray, isNull, ne, or, sql, ilike } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { inTenantTx, requireCompany, requireCtx, requirePerm, type RequestContext } from '../../core/context.js';
import { badRequest, conflict, notFound } from '../../core/errors.js';
import type { Tx } from '../../db/client.js';
import { companies, docTables, inboxItems, masterTables, packagingItems, payments, shipmentDocuments, shipmentLines, shipments, vendorPos } from '../../db/schema/index.js';
import { allocateNumber } from '../numbering.js';
import { billedByPo } from '../purchases/purchases.routes.js';
import { orderBuyer, orderBuyerLookup } from '../documents/names.js';
import { ACCENT, BOTTOM, DARK, GRAY, image, LEFT, MIDX, RIGHT, RULE, Writer, formatDate, type Party, type PrintData } from '../documents/pdf.js';
import { packKg as kgPerBag } from '@rmm/shared';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const dateRx = /^\d{4}-\d{2}-\d{2}$/;

// ------------------------------------------------------------------ order → plan input

async function orderHeader(tx: Tx, piId: string) {
  const pi = docTables.proformaInvoices.header;
  const cu = masterTables.customers;
  const co = masterTables.countries;
  const [o] = (await tx
    .select({ id: pi.id, number: pi.documentNumber, date: pi.documentDate, status: pi.status, orderSource: pi.orderSource, buyerPoRef: pi.buyerPoRef, lcNumber: pi.lcNumber, totalMt: pi.totalQuantityMt, buyer: orderBuyer(), country: sql<string | null>`coalesce(${co.name}, ${pi.destinationCountryIdText})`, region: co.region, planPct: pi.planPct, ourPiRef: pi.ourPiRef, lcTolerancePct: pi.lcTolerancePct })
    .from(pi)
    .leftJoin(cu, eq(cu.id, pi.buyerId))
    .leftJoin(co, eq(co.id, pi.destinationCountryId))
    .where(and(eq(pi.id, piId), isNull(pi.deletedAt)))) as Row[];
  if (!o) throw notFound('Order not found', 'It may have been deleted, or it belongs to another company.');
  return o;
}

export async function planInput(tx: Tx, piId: string): Promise<PlanLineInput[]> {
  const ln = docTables.proformaInvoices.lines!;
  const pr = masterTables.products;
  const pk = masterTables.packingTypes;
  const po = masterTables.ports;
  const rows = (await tx
    .select({
      id: ln.id,
      product: sql<string | null>`coalesce(${pr.name}, ${ln.productIdText})`,
      brand: ln.brand,
      packingTypeId: ln.packingTypeId,
      packingName: pk.name,
      packingText: ln.packingText,
      typedPacking: ln.packingTypeIdText,
      netKg: pk.netWeightKg,
      bagKg: pk.bagKg,
      perMaster: pk.bagsPerMaster,
      bagsPerContainer: pk.bagsPerContainer,
      load: sql<string>`coalesce(${ln.containerCapacityMt}, ${pk.containerCapacityMt})`,
      portId: ln.destinationPortId,
      portName: sql<string | null>`coalesce(${po.name}, ${ln.destinationPortIdText})`,
      quantityMt: ln.quantityMt,
      dispatchBy: ln.dispatchBy,
    })
    .from(ln)
    .leftJoin(pr, eq(pr.id, ln.productId))
    .leftJoin(pk, eq(pk.id, ln.packingTypeId))
    .leftJoin(po, eq(po.id, ln.destinationPortId))
    .where(eq(ln.documentId, piId))
    .orderBy(asc(ln.position))) as Row[];
  return rows.map((r) => {
    const name = str(r.packingName) || str(r.typedPacking) || str(r.packingText);
    // a container's load: bags it takes × rice per bag (packing master), else the MT written on the line / master
    const byBags = Number(r.bagsPerContainer ?? 0) * Number(r.netKg ?? 0);
    return {
      lineId: r.id as string,
      label: [str(r.brand) || str(r.product), name].filter(Boolean).join(' · ') || 'Goods',
      packingTypeId: (r.packingTypeId as string) ?? null,
      packingName: name || null,
      // typed packing has no master record: take the weight written in it ("40 KG jute bag")
      packKg: Number(r.netKg ?? 0) || (r.typedPacking ? (kgPerBag(str(r.typedPacking)) ?? 0) : 0),
      // small bags per counted bag: from the packing master's bag fields, else read from the name ("8X4 KG")
      innerPacks: Number(r.bagKg ?? 0) > 0 ? Math.max(1, Number(r.perMaster ?? 0) || 1) : innerPacks(name),
      containerLoadMt: byBags > 0 ? Math.round(byBags) / 1000 : Number(r.load ?? 0) || 0,
      portId: (r.portId as string) ?? null,
      portName: (r.portName as string) ?? null,
      quantityMt: Number(r.quantityMt ?? 0),
      dispatchBy: (r.dispatchBy as string) ?? null,
    };
  });
}

const decimalText = (msg: string) => z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => isDecimal(v), msg);
/** Fields of a packaging line that can be changed by hand. */
const packagingEdit = z.object({
  supplierId: z.uuid().nullable().optional(),
  rate: z.string().refine((v) => v === '' || isDecimal(v), 'Enter a rate').nullable().optional(),
  quantity: z.number().int().min(0).optional(),
  label: z.string().trim().min(1).max(160).optional(),
  packingName: z.string().trim().min(1).max(160).optional(),
  bags: z.number().int().min(0).max(10_000_000).optional(),
  perBag: decimalText('Enter how many per bag').optional(),
  freePct: decimalText('Enter the spare %').optional(),
});
/** Pieces to buy: bags × pieces per bag, plus the spare %. */
const packQty = (bags: number, perBag: string | number, freePct: string | number) => Math.round(bags * Number(perBag) * (1 + Number(freePct) / 100) - 1e-9);

/** A lot with a commercial invoice or a bill of lading is locked on the plan: change it on its invoice. */
const isLockedLot = (l: Row) => !!(l.commercialInvoiceId || l.oceanBillId || l.blNumber || l.invoiceNumber);

async function lotsWithLines(tx: Tx, piId: string) {
  const lots = (await tx.select().from(shipments).where(and(eq(shipments.proformaInvoiceId, piId), isNull(shipments.deletedAt))).orderBy(asc(shipments.lotNo))) as Row[];
  const ids = lots.map((l) => l.id as string);
  const lines = ids.length ? ((await tx.select().from(shipmentLines).where(inArray(shipmentLines.shipmentId, ids)).orderBy(asc(shipmentLines.position))) as Row[]) : [];
  return lots.map((l) => ({ ...l, locked: isLockedLot(l), lines: lines.filter((x) => x.shipmentId === l.id) }) as Row & { locked: boolean; lines: Row[] });
}

/** Whom the buyer's PO says to buy packaging from (read in the inbox, checked there), matched to Suppliers. */
async function supplierHints(tx: Tx, piId: string) {
  const docs = await tx
    .select({ fields: inboxItems.fields })
    .from(inboxItems)
    .where(and(eq(inboxItems.orderId, piId), eq(inboxItems.status, 'CONFIRMED'), isNull(inboxItems.deletedAt)));
  const written = docs.flatMap((d) => parseSupplierHintText(d.fields?.packagingSuppliers?.value));
  if (!written.length) return [];
  const su = masterTables.suppliers;
  const all = (await tx.select({ id: su.id, name: su.name }).from(su).where(and(isNull(su.deletedAt), eq(su.isActive, true)))) as { id: string; name: string }[];
  return written.map((h) => {
    const found = matchSupplier(h.supplier, all);
    return { item: h.item, written: h.supplier, components: componentsFor(h.item), supplierId: found?.id ?? null, supplierName: found?.name ?? null };
  });
}

const optsSchema = z.object({
  maxContainersPerLot: z.number().int().min(1).max(200).default(DEFAULT_PLAN_OPTIONS.maxContainersPerLot),
  defaultContainerLoadMt: z.number().min(1).max(40).default(DEFAULT_PLAN_OPTIONS.defaultContainerLoadMt),
  planPct: z.number().min(50).max(150).optional(),
  minPiece: z.number().int().min(1).max(20).optional(),
  overrides: z.record(z.string(), z.number().int().min(0).max(500)).optional(),
  sequence: z.enum(['size', 'port', 'order', 'dispatch']).optional(),
  tolerancePct: z.number().min(0).max(20).optional(),
  fitLots: z.boolean().optional(),
  minContainersPerLot: z.number().int().min(1).max(200).optional(),
  targetContainersPerLot: z.number().int().min(1).max(200).optional(),
  hardMaxContainersPerLot: z.number().int().min(1).max(200).optional(),
});

/** The LC's planning conditions of an order (read from its 45A / 46A / 47A text) and the lot sizes they give. */
async function orderLc(tx: Tx, piId: string) {
  const pi = docTables.proformaInvoices.header;
  const [o] = (await tx
    .select({ number: pi.lcNumber, goods: pi.lcGoodsDescription, docs: pi.lcDocumentsRequired, cond: pi.lcConditions, partial: pi.lcPartialShipments, latest: pi.lcLatestShipmentDate, expiry: pi.lcExpiryDate, tolerance: pi.lcTolerancePct })
    .from(pi)
    .where(eq(pi.id, piId))) as Row[];
  const rules = lcRules([o?.goods, o?.docs, o?.cond].filter(Boolean).join('\n'), str(o?.partial));
  return { number: (o?.number as string) ?? null, latestShipmentDate: (o?.latest as string) ?? null, expiryDate: (o?.expiry as string) ?? null, tolerancePct: o?.tolerance != null ? Number(o.tolerance) : null, rules, sizes: lotSizes(rules.maxContainersPerLot) };
}

// ------------------------------------------------------------------ tracker / checklist helpers

async function received(tx: Tx, ciIds: string[]) {
  if (!ciIds.length) return new Map<string, string>();
  const rows = await tx
    .select({ ci: payments.commercialInvoiceId, amount: sql<string>`coalesce(sum(${payments.amount}), 0)::text` })
    .from(payments)
    .where(and(inArray(payments.commercialInvoiceId, ciIds), isNull(payments.deletedAt)))
    .groupBy(payments.commercialInvoiceId);
  return new Map(rows.map((r) => [r.ci as string, r.amount]));
}

async function checklist(tx: Tx, lot: Row) {
  const docs = await tx.select().from(shipmentDocuments).where(eq(shipmentDocuments.shipmentId, lot.id as string));
  const needed = checklistFor(str(lot.market));
  const keys = [...needed, ...docs.map((d) => d.kind).filter((k) => !needed.includes(k))];
  return keys.map((k) => {
    const d = docs.find((x) => x.kind === k);
    return { kind: k, label: intakeKind(k).label, required: needed.includes(k), status: d?.status ?? 'PENDING', fileId: d?.fileId ?? null, inboxItemId: d?.inboxItemId ?? null, refNo: d?.refNo ?? null, docDate: d?.docDate ?? null, note: d?.note ?? null, updatedAt: d?.updatedAt ?? null };
  });
}

const trackingSchema = z.object({
  shippingLine: z.string().trim().max(80).nullable().optional(),
  bookingNo: z.string().trim().max(60).nullable().optional(),
  vessel: z.string().trim().max(120).nullable().optional(),
  etd: z.string().regex(dateRx).nullable().optional(),
  eta: z.string().regex(dateRx).nullable().optional(),
  invoiceNumber: z.string().trim().max(60).nullable().optional(),
  invoiceAmount: z.string().refine((v) => v === '' || isDecimal(v), 'Enter an amount').nullable().optional(),
  blNumber: z.string().trim().max(60).nullable().optional(),
  blDate: z.string().regex(dateRx).nullable().optional(),
  blStatus: z.enum(BL_STATUSES).optional(),
  sbNumber: z.string().trim().max(40).nullable().optional(),
  sbDate: z.string().regex(dateRx).nullable().optional(),
  leoDate: z.string().regex(dateRx).nullable().optional(),
  origin: z.string().trim().max(120).nullable().optional(),
  destination: z.string().trim().max(120).nullable().optional(),
  factoryDispatchDate: z.string().regex(dateRx).nullable().optional(),
  egmNo: z.string().trim().max(60).nullable().optional(),
  egmDate: z.string().regex(dateRx).nullable().optional(),
  gatewayEgm: z.string().trim().max(60).nullable().optional(),
  docDispatchDate: z.string().regex(dateRx).nullable().optional(),
  dhlDetails: z.string().trim().max(200).nullable().optional(),
});

// ------------------------------------------------------------------ vendor PO PDF

async function vendorPoPdf(tx: Tx, poId: string): Promise<{ name: string; body: Buffer }> {
  const [po] = await tx.select().from(vendorPos).where(and(eq(vendorPos.id, poId), isNull(vendorPos.deletedAt)));
  if (!po) throw notFound('Purchase order not found');
  const su = masterTables.suppliers;
  const [s] = (await tx.select().from(su).where(eq(su.id, po.supplierId))) as Row[];
  const [company] = (await tx.select().from(companies).where(eq(companies.id, po.companyId))) as Row[];
  const order = po.proformaInvoiceId ? await orderHeader(tx, po.proformaInvoiceId).catch(() => null) : null;

  const countryName = async (id: unknown): Promise<string | null> => {
    if (typeof id !== 'string') return null;
    const t = masterTables.countries;
    const [r] = await tx.select({ name: t.name }).from(t).where(eq(t.id, id));
    return (r?.name as string) ?? null;
  };
  const companyCountry = await countryName(company?.countryId);
  const [logo, letterhead, footer, signature, seal] = await Promise.all(
    [company?.logoFileId, company?.letterheadFileId, company?.footerFileId, company?.signatureFileId, company?.sealFileId].map((fid) => image(tx, fid)),
  );
  // Exporter/company address lines; the contacts (GSTIN, phone, email, IEC) print in the footer.
  const companyLines = [
    str(company?.addressLine1),
    str(company?.addressLine2),
    [company?.city, company?.state, company?.pincode].filter(Boolean).join(', '),
    companyCountry ?? '',
  ].filter((l) => l.trim());

  // A minimal PrintData so the Purchase order can reuse the shared document Writer
  // (logo top-right, company footer on every page, signature + seal block).
  const data = {
    def: { label: 'Purchase order' },
    doc: { documentNumber: po.number, lines: [], terms: [], containers: [] },
    company,
    companyLines,
    companyCountry,
    images: { logo, letterhead, footer, signature, seal },
    parties: { buyer: null, consignee: null, notify: null },
    bank: null,
    currency: { code: 'INR', symbol: '₹' },
  } as unknown as PrintData;

  const supplier: Party = {
    name: str(s?.name),
    lines: [
      str(s?.address),
      [s?.city, s?.state].filter(Boolean).join(', '),
      s?.gstin ? `GSTIN: ${str(s.gstin)}` : '',
      s?.contactPerson ? `Attn: ${str(s.contactPerson)}` : '',
      s?.phone ? `Tel: ${str(s.phone)}` : '',
    ]
      .flatMap((l) => l.split(/\r?\n/))
      .map((l) => l.trim())
      .filter(Boolean),
  };

  // Invoice To (buyer = us) with the registrations our accounts team shows on the Tally PO.
  const stateCode = str(company?.gstin).slice(0, 2);
  const buyer: Party = {
    name: str(company?.legalName) || str(company?.name),
    lines: [
      ...companyLines,
      company?.gstin ? `GSTIN: ${str(company.gstin)}` : '',
      company?.iec ? `IEC: ${str(company.iec)}` : '',
      company?.fssaiNo ? `FSSAI: ${str(company.fssaiNo)}` : '',
      company?.state ? `State: ${str(company.state)}${/^\d{2}$/.test(stateCode) ? `, Code ${stateCode}` : ''}` : '',
    ].filter(Boolean),
  };

  const inr2 = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2 }));

  return new Promise<{ name: string; body: Buffer }>((resolve, reject) => {
    const pdf = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: `Purchase order ${po.number}`, Author: str(company?.legalName) } });
    const chunks: Buffer[] = [];
    pdf.on('data', (b: Buffer) => chunks.push(b));
    pdf.on('end', () => resolve({ name: `PO_${po.number.replace(/[^A-Za-z0-9-]+/g, '_')}.pdf`, body: Buffer.concat(chunks) }));
    pdf.on('error', reject);
    try {
      const w = new Writer(pdf, data, 'PURCHASE ORDER');
      w.header();

      // Invoice-to (us) on the left, supplier (bill-from) on the right — two headed columns.
      const top = w.y + 2;
      const colW = (RIGHT - LEFT - 24) / 2;
      const rcol = LEFT + colW + 24;
      const leftEnd = w.party('INVOICE TO (BUYER)', buyer, LEFT, colW, top);
      const rightEnd = w.party('SUPPLIER (BILL FROM)', supplier, rcol, colW, top);
      let partyEnd = Math.max(leftEnd, rightEnd) + 4;
      // Consignee (ship to) — the same as the buyer unless a destination is given.
      pdf.font('Helvetica-Oblique').fontSize(7.8).fillColor(GRAY).text(`Consignee (ship to): ${po.destination ? str(po.destination) : `${buyer.name} — same as buyer`}`, LEFT, partyEnd, { width: RIGHT - LEFT });
      partyEnd = pdf.y + 8;

      // Order details band (full width), as two kv columns holding the Tally-style references.
      const againstOrder = order
        ? order.orderSource !== 'Our PI' && order.buyerPoRef
          ? [`Buyer PO ${str(order.buyerPoRef)}`, str(order.ourPiRef)].filter(Boolean).join(' / ')
          : `${str(order.number)}${order.buyerPoRef ? ` (buyer PO ${str(order.buyerPoRef)})` : ''}`
        : '';
      const refNoDate = [po.referenceNo, po.referenceDate ? formatDate(po.referenceDate) : ''].filter(Boolean).join(' · ');
      const opt = (label: string, val: unknown): [string, unknown][] => (val ? [[label, val]] : []);
      const leftKv: [string, unknown][] = [
        ['PO no.', po.number],
        ['Date', formatDate(po.poDate)],
        ...opt('Payment terms', po.paymentTerms),
        ...opt('Reference', refNoDate),
        ...opt('Other ref.', po.otherReference),
      ];
      const rightKv: [string, unknown][] = [
        ...opt('Against order', againstOrder),
        ...opt('Dispatched through', po.dispatchedThrough),
        ...opt('Destination', po.destination),
        ...opt('Terms of delivery', po.termsOfDelivery),
        ['Delivery by', po.deliveryBy ? formatDate(po.deliveryBy) : '—'],
      ];
      const dy = w.heading('ORDER DETAILS', LEFT, RIGHT - LEFT, partyEnd);
      const lEnd = w.kv(leftKv, LEFT, colW, dy, 84);
      const rEnd = w.kv(rightKv, rcol, colW, dy, 96);
      w.y = Math.max(lEnd, rEnd) + 12;

      // Goods table: packaging lines (#, Description, Due on, Quantity, Unit, Rate, Amount).
      const col = {
        sno: LEFT,
        desc: LEFT + 20,
        due: { x: LEFT + 232, w: 56 },
        qty: { x: LEFT + 292, w: 58 },
        unit: { x: LEFT + 354, w: 34 },
        rate: { x: LEFT + 392, w: 58 },
        amt: { x: LEFT + 454, w: RIGHT - (LEFT + 454) },
      };
      const descW = col.due.x - col.desc - 6;
      const head = () => {
        pdf.font('Helvetica-Bold').fontSize(7.8).fillColor(GRAY);
        pdf.text('#', col.sno, w.y, { width: 16 });
        pdf.text('Description', col.desc, w.y, { width: descW });
        pdf.text('Due on', col.due.x, w.y, { width: col.due.w });
        pdf.text('Quantity', col.qty.x, w.y, { width: col.qty.w, align: 'right' });
        pdf.text('Unit', col.unit.x, w.y, { width: col.unit.w });
        pdf.text('Rate (Rs.)', col.rate.x, w.y, { width: col.rate.w, align: 'right' });
        pdf.text('Amount (Rs.)', col.amt.x, w.y, { width: col.amt.w, align: 'right' });
        w.y = pdf.y + 3;
        w.rule('#6f7f93', 0.7);
        w.y += 4;
      };

      // Each line reads "<component> for <PACKAGING TYPE> (incl. N% spare)". Drop the spare note
      // (the quantities already include the spare), group the components under their packaging type,
      // and print the component — the major name — in bold under a bold heading.
      const cleanDesc = (d: string) => d.replace(/\(\s*incl\.?\s*[\d.]+\s*%\s*spare\s*\)/gi, '').replace(/\s+/g, ' ').trim();
      const groups: { name: string; items: (Row & { label: string })[] }[] = [];
      const byName = new Map<string, (Row & { label: string })[]>();
      for (const l of po.lines) {
        const c = cleanDesc(str(l.description));
        const at = c.indexOf(' for ');
        const name = at === -1 ? '' : c.slice(at + 5).trim();
        const label = at === -1 ? c : c.slice(0, at).trim();
        const key = name || `__solo_${groups.length}`;
        let arr = byName.get(key);
        if (!arr) {
          arr = [];
          byName.set(key, arr);
          groups.push({ name, items: arr });
        }
        arr.push({ ...l, label });
      }

      const groupHeading = (name: string) => {
        const h = pdf.font('Helvetica-Bold').fontSize(8.8).heightOfString(name, { width: RIGHT - col.sno }) + 8;
        if (w.y + h + 16 > BOTTOM) {
          pdf.addPage();
          w.header(true);
          head();
        }
        w.y += 7;
        pdf.font('Helvetica-Bold').fontSize(8.8).fillColor(ACCENT).text(name, col.sno, w.y, { width: RIGHT - col.sno });
        w.y = pdf.y + 3;
        pdf.moveTo(LEFT, w.y).lineTo(RIGHT, w.y).lineWidth(0.3).stroke(RULE);
        w.y += 3;
      };
      const itemRow = (no: string, label: string, due: string, qty: string, unit: string, rate: string, amt: string, indent: boolean) => {
        const dx = col.desc + (indent ? 10 : 0);
        const dw = col.due.x - dx - 6;
        const h = Math.max(pdf.font('Helvetica-Bold').fontSize(8.3).heightOfString(label, { width: dw }), 10) + 6;
        if (w.y + h > BOTTOM) {
          pdf.addPage();
          w.header(true);
          head();
        }
        const top = w.y + 2;
        pdf.font('Helvetica').fontSize(8.3).fillColor(GRAY).text(no, col.sno, top, { width: 16 });
        pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text(label, dx, top, { width: dw });
        pdf.font('Helvetica').fontSize(8.3).fillColor(DARK);
        pdf.text(due, col.due.x, top, { width: col.due.w });
        pdf.text(qty, col.qty.x, top, { width: col.qty.w, align: 'right' });
        pdf.text(unit, col.unit.x, top, { width: col.unit.w });
        pdf.text(rate, col.rate.x, top, { width: col.rate.w, align: 'right' });
        pdf.text(amt, col.amt.x, top, { width: col.amt.w, align: 'right' });
        // No rule between component sub-rows — they read as a simple list; only the
        // major packaging-type headings are separated by a line (see groupHeading).
        w.y += h;
      };

      w.ensure(44);
      head();
      let n = 0;
      for (const g of groups) {
        if (g.name) groupHeading(g.name);
        for (const l of g.items) {
          n += 1;
          itemRow(
            String(n),
            l.label,
            l.dueOn ? formatDate(l.dueOn) : '—',
            Number(l.quantity).toLocaleString('en-IN'),
            str(l.unit),
            l.rate ? Number(l.rate).toLocaleString('en-IN') : '—',
            l.amount ? inr2(l.amount) : '—',
            !!g.name,
          );
        }
      }
      // Total
      if (w.y + 16 > BOTTOM) {
        pdf.addPage();
        w.header(true);
        head();
      }
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text('Total', col.desc, w.y + 3, { width: descW });
      pdf.font('Helvetica-Bold').fontSize(8.5).fillColor(DARK).text(inr2(po.totalAmount), col.amt.x, w.y + 3, { width: col.amt.w, align: 'right' });
      w.y += 16;
      pdf.moveTo(LEFT, w.y).lineTo(RIGHT, w.y).lineWidth(0.7).stroke('#6f7f93');

      // Amount in words (matches the Tally PO).
      w.y += 9;
      w.ensure(22);
      pdf.font('Helvetica-Bold').fontSize(8.3).fillColor(DARK).text('Amount in words: ', LEFT, w.y, { continued: true, width: RIGHT - LEFT }).font('Helvetica').text(amountInWords(po.totalAmount, { code: 'INR', decimals: 2, subunitName: 'Paise' }));
      w.y = pdf.y;

      if (po.notes) {
        w.y += 10;
        w.ensure(40);
        pdf.font('Helvetica').fontSize(8.3).fillColor(DARK).text(str(po.notes), LEFT, w.y, { width: RIGHT - LEFT });
        w.y = pdf.y;
      }

      // Company signature + seal block, bottom-right.
      w.ensure(96);
      w.signature(MIDX, RIGHT - MIDX, w.y + 24);

      w.footers();
      pdf.end();
    } catch (e) {
      reject(e);
    }
  });
}

// ------------------------------------------------------------------ plan as Excel

/** Lots given line by line (from an adjusted Excel): order line → containers. */
const lotsSpec = z.array(z.object({ lines: z.array(z.object({ lineId: z.string().min(1), containers: z.number().int().min(1).max(200) })).min(1) })).min(1).max(200);

/** Planned lots from lots given line by line: quantity = containers × the line's container load. */
export function explicitLots(input: PlanLineInput[], spec: { lines: { lineId: string; containers: number }[] }[], opts: { defaultContainerLoadMt?: number }): PlannedLot[] {
  return spec.map((s, n) => {
    const lot: PlannedLot = { lotNo: n + 1, period: 'No date', targetShipDate: null, lines: [], quantityMt: 0, bags: 0, containers: 0 };
    for (const x of s.lines) {
      const l = input.find((i) => i.lineId === x.lineId);
      if (!l) throw badRequest('A lot refers to a line that is not on this order', 'Download the plan again and adjust that file.');
      const load = l.containerLoadMt > 0 ? l.containerLoadMt : (opts.defaultContainerLoadMt ?? 23);
      const qty = Math.round(x.containers * load * 1000) / 1000;
      const bags = l.packKg > 0 ? Math.round((qty * 1000) / l.packKg) : 0;
      lot.lines.push({ ...l, quantityMt: qty, bags, containers: x.containers });
      lot.quantityMt = Math.round((lot.quantityMt + qty) * 1000) / 1000;
      lot.bags += bags;
      lot.containers += x.containers;
    }
    return lot;
  });
}

const PORT_CODES: Record<string, string> = { DAMMAM: 'DMM', RIYADH: 'RIY', JEDDAH: 'JED' };
const portCode = (p: unknown) => {
  const n = str(p).replace(/\b(F\d{3}|DC|PORT)\b/gi, '').replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  return PORT_CODES[n] ?? n.slice(0, 3);
};
const kgLabel = (name: unknown) => {
  const m = /(\d{1,3}(?:\.\d+)?)\s*kgs?\b/i.exec(str(name).replace(/^\s*\d+\s*[x×*]\s*/i, ''));
  return m ? `${Number(m[1])} KG` : str(name).toUpperCase();
};
const samePort = (a: unknown, b: unknown) => portCode(a) === portCode(b) || (str(b).length > 2 && str(a).toUpperCase().startsWith(str(b).toUpperCase()));
const sameKg = (name: unknown, cell: unknown) => kgLabel(name).replace(/\s/g, '') === kgLabel(cell).replace(/\s/g, '');

interface XlsxLot {
  lotNo: number;
  lines: { portName: string | null; quantityMt: number | string; packingName: string | null; bags: number; containers: number }[];
}

/** The plan in the Planning sheet layout, with "as per plan / as per order" per packing × port. */
async function planXlsx(tx: Tx, piId: string, lots: XlsxLot[]) {
  const order = await orderHeader(tx, piId);
  const pi = docTables.proformaInvoices.header;
  const [h] = (await tx.select({ brand: pi.brand, blend: pi.blend, crop: pi.specCropYear }).from(pi).where(eq(pi.id, piId))) as Row[];
  const input = await planInput(tx, piId);
  const rows: (string | number | null)[][] = [];
  rows.push([`PO- ${str(order.buyerPoRef) || str(order.number)}- ${Math.round(Number(order.totalMt ?? 0))} MT ( ${str(h?.brand) || 'Walimah'} )`]);
  if (h?.blend) rows.push([str(h.blend)]);
  if (h?.crop) rows.push([`Crop Year ${str(h.crop)}`]);
  rows.push(['Lot', 'Port', 'MT', 'KG', 'No. of bags', 'Containers']);
  let mt = 0;
  let cont = 0;
  for (const lot of lots) {
    lot.lines.forEach((l, i) => {
      rows.push([i === 0 ? `Lot - ${lot.lotNo}` : null, portCode(l.portName), Number(l.quantityMt), kgLabel(l.packingName), Number(l.bags), Number(l.containers)]);
      mt += Number(l.quantityMt);
      cont += Number(l.containers);
    });
  }
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  rows.push([null, null, r3(mt), null, null, cont]);
  const packs = [...new Set(input.map((l) => kgLabel(l.packingName)))];
  const ports = [...new Set(input.map((l) => portCode(l.portName)))];
  rows.push([], ['AS PER PLAN', ...ports, 'TOTAL', null, 'AS PER ORDER', ...ports, 'TOTAL']);
  for (const p of packs) {
    const plan = ports.map((pt) => lots.flatMap((l) => l.lines).filter((l) => kgLabel(l.packingName) === p && portCode(l.portName) === pt).reduce((s, l) => s + Number(l.quantityMt), 0));
    const ord = ports.map((pt) => input.filter((l) => kgLabel(l.packingName) === p && portCode(l.portName) === pt).reduce((s, l) => s + l.quantityMt, 0));
    rows.push([p, ...plan.map(r3), r3(plan.reduce((s, x) => s + x, 0)), null, p, ...ord.map(r3), r3(ord.reduce((s, x) => s + x, 0))]);
  }
  const XLSX = await import('xlsx');
  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 12 }, { wch: 8 }, { wch: 11 }, { wch: 8 }, { wch: 12 }, { wch: 11 }, { wch: 8 }, { wch: 14 }, { wch: 8 }, { wch: 8 }, { wch: 10 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Planning');
  return { name: `Planning ${str(order.buyerPoRef) || str(order.number)}.xlsx`.replace(/[^A-Za-z0-9 .-]+/g, '_'), body: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer };
}

function sendXlsx(reply: FastifyReply, out: { name: string; body: Buffer }) {
  return reply
    .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('content-disposition', `attachment; filename="${out.name}"`)
    .send(out.body);
}

// ------------------------------------------------------------------ routes

export async function planningRoutes(app: FastifyInstance) {
  app.get<{ Params: { piId: string } }>('/planning/:piId', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const order = await orderHeader(tx, req.params.piId);
      const input = await planInput(tx, req.params.piId);
      const lots = await lotsWithLines(tx, req.params.piId);
      const items = await tx.select().from(packagingItems).where(eq(packagingItems.proformaInvoiceId, req.params.piId)).orderBy(asc(packagingItems.position));
      const pos = await tx.select().from(vendorPos).where(and(eq(vendorPos.proformaInvoiceId, req.params.piId), isNull(vendorPos.deletedAt))).orderBy(desc(vendorPos.poDate));
      const su = masterTables.suppliers;
      const supplierIds = [...new Set([...items.map((i) => i.supplierId), ...pos.map((p) => p.supplierId)].filter(Boolean) as string[])];
      const suppliers = supplierIds.length ? ((await tx.select({ id: su.id, name: su.name }).from(su).where(inArray(su.id, supplierIds))) as { id: string; name: string }[]) : [];
      const name = (id: string | null) => suppliers.find((s) => s.id === id)?.name ?? null;
      // the packings of this order as the packing master has them (the plan screen edits bags per container there)
      const pk = masterTables.packingTypes;
      const ln = docTables.proformaInvoices.lines!;
      const lc = await orderLc(tx, req.params.piId);
      const packings = (await tx
        .selectDistinct({ id: pk.id, name: pk.name, netWeightKg: pk.netWeightKg, bagsPerContainer: pk.bagsPerContainer, containerCapacityMt: pk.containerCapacityMt, tareWeightKg: pk.tareWeightKg, bagKg: pk.bagKg, version: pk.version })
        .from(ln)
        .innerJoin(pk, eq(pk.id, ln.packingTypeId))
        .where(eq(ln.documentId, req.params.piId))) as Row[];
      return {
        order,
        input,
        packings,
        // target % of the PO and the LC tolerance the plan may move within
        lc,
        // the most to ship (% of the PO), the LC tolerance, and lot sizes from the LC (or the usual 22–24, 25 at most)
        options: { ...DEFAULT_PLAN_OPTIONS, planPct: Number(order.planPct ?? DEFAULT_PLAN_OPTIONS.planPct) || DEFAULT_PLAN_OPTIONS.planPct, tolerancePct: lc.tolerancePct ?? DEFAULT_PLAN_OPTIONS.tolerancePct, minContainersPerLot: lc.sizes.min, targetContainersPerLot: lc.sizes.target, maxContainersPerLot: lc.sizes.max, hardMaxContainersPerLot: lc.sizes.hardMax },
        suggestedMarket: str(order.region).toLowerCase().includes('europe') ? 'EU' : 'GULF',
        lots,
        supplierHints: await supplierHints(tx, req.params.piId),
        packaging: items.map((i) => ({ ...i, supplierName: name(i.supplierId) })),
        vendorPos: pos.map((p) => ({ ...p, supplierName: name(p.supplierId) })),
        components: PACKAGING_COMPONENTS.map((c) => ({ key: c.key, label: c.label })),
      };
    });
  });

  app.post<{ Params: { piId: string } }>('/planning/:piId/preview', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    const opts = optsSchema.parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      await orderHeader(tx, req.params.piId);
      const input = await planInput(tx, req.params.piId);
      return { lots: planLots(input, opts), warnings: warningsFor(input) };
    });
  });

  /** Create the proposed lots (with their lines). Replacing is allowed only while no lot has started. */
  app.post<{ Params: { piId: string } }>('/planning/:piId/apply', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'create');
    const companyId = requireCompany(ctx);
    const body = optsSchema.extend({ market: z.enum(['GULF', 'EU']), replace: z.boolean().default(false), lots: lotsSpec.optional() }).parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      const order = await orderHeader(tx, req.params.piId);
      if (order.status === 'CANCELLED') throw badRequest('This order is cancelled');
      const input = await planInput(tx, req.params.piId);
      if (!input.some((l) => l.quantityMt > 0)) throw badRequest('The order has no quantities to plan', 'Add the order lines (quantity, packing, port, dispatch date) first.');
      // lots as worked out, or as given line by line (a plan adjusted in Excel)
      const lots = body.lots ? explicitLots(input, body.lots, body) : planLots(input, body);
      if (body.planPct !== undefined) {
        const pi = docTables.proformaInvoices.header;
        await tx.update(pi).set({ planPct: String(body.planPct), updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(pi.id, req.params.piId));
      }
      const existing =(await tx.select().from(shipments).where(and(eq(shipments.proformaInvoiceId, req.params.piId), isNull(shipments.deletedAt), ne(shipments.status, 'CANCELLED')))) as Row[];
      if (existing.length && !body.replace) throw conflict(`This order already has ${existing.length} lot(s)`, 'Tick "Replace the planned lots" to plan again, or edit the lots by hand.');
      const started = existing.filter((s) => s.status !== 'PLANNED' || s.productionOrderId || s.commercialInvoiceId || s.oceanBillId || s.blNumber || s.invoiceNumber);
      if (started.length) throw conflict(`Lot ${started.map((s) => s.lotNo).join(', ')} has already started`, 'Lots with a production order, invoice or BL are kept; replan only the order lines not yet shipped by hand.');
      if (existing.length) {
        await tx.update(shipments).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: 'Replaced by automatic planning' }).where(inArray(shipments.id, existing.map((s) => s.id as string)));
      }
      const [{ maxLot }] = await tx.select({ maxLot: sql<number>`coalesce(max(${shipments.lotNo}), 0)::int` }).from(shipments).where(eq(shipments.proformaInvoiceId, req.params.piId));
      const created: string[] = [];
      for (const lot of lots) {
        const [s] = await tx
          .insert(shipments)
          .values({ companyId, proformaInvoiceId: req.params.piId, lotNo: maxLot + lot.lotNo, market: body.market, quantityMt: String(lot.quantityMt), containerCount: lot.containers, targetShipDate: lot.targetShipDate, status: 'PLANNED', period: lot.period, createdBy: ctx.userId, updatedBy: ctx.userId })
          .returning({ id: shipments.id });
        created.push(s.id);
        await tx.insert(shipmentLines).values(
          lot.lines.map((l, i) => ({ companyId, shipmentId: s.id, orderLineId: l.lineId, label: l.label, packingTypeId: l.packingTypeId, packingName: l.packingName, packKg: String(l.packKg), innerPacks: l.innerPacks, portId: l.portId, portName: l.portName, quantityMt: String(l.quantityMt), bags: l.bags, containers: l.containers, position: i })),
        );
      }
      await audit(tx, ctx, { entity: 'shipments', recordId: req.params.piId, action: 'auto-plan', meta: { lots: lots.length, replaced: existing.length, maxContainersPerLot: body.maxContainersPerLot } });
      return { created: created.length, lots: await lotsWithLines(tx, req.params.piId) };
    });
  });

  /**
   * Save the lots exactly as edited on the plan screen. Lots that keep their id are changed in place, so
   * their booking, BL, checkpoints and documents stay with them; new lots are added; lots left out are removed
   * (their uploaded documents move to the order folder). Lots with a commercial invoice or BL are locked:
   * they are kept as they are and may not be changed here.
   */
  app.put<{ Params: { piId: string } }>('/planning/:piId/lots', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'edit');
    const companyId = requireCompany(ctx);
    const date = z.string().regex(dateRx);
    const body = z
      .object({
        planPct: z.number().min(50).max(150).optional(),
        defaultContainerLoadMt: z.number().min(1).max(40).optional(),
        lots: z
          .array(
            z.object({
              id: z.uuid().nullable().optional(),
              lotNo: z.number().int().min(1).max(999),
              market: z.enum(['GULF', 'EU']),
              targetShipDate: date.nullable().optional(),
              period: z.string().trim().max(60).nullable().optional(),
              notes: z.string().trim().max(500).nullable().optional(),
              lines: z
                .array(z.object({ lineId: z.string().min(1), containers: z.number().int().min(0).max(200), quantityMt: z.number().min(0).max(100000).nullable().optional() }))
                .min(1),
            }),
          )
          .max(200),
      })
      .parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      const order = await orderHeader(tx, req.params.piId);
      if (order.status === 'CANCELLED') throw badRequest('This order is cancelled');
      const input = await planInput(tx, req.params.piId);
      const existing = (await tx.select().from(shipments).where(and(eq(shipments.proformaInvoiceId, req.params.piId), isNull(shipments.deletedAt), ne(shipments.status, 'CANCELLED')))) as Row[];
      const locked = existing.filter(isLockedLot);
      const lockedIds = new Set(locked.map((l) => l.id as string));
      const byId = new Map(existing.map((l) => [l.id as string, l]));
      for (const l of body.lots) {
        if (l.id && lockedIds.has(l.id)) throw conflict(`Lot ${byId.get(l.id)?.lotNo} has an invoice or BL and is locked`, 'Change it on its commercial invoice instead.');
        if (l.id && !byId.has(l.id)) throw badRequest('A lot on the screen no longer exists', 'Reload the page and edit again.');
      }
      // lot numbers stay unique among the order's lots (the locked ones included)
      const numbers = [...locked.map((l) => Number(l.lotNo)), ...body.lots.map((l) => l.lotNo)];
      const dup = numbers.find((n, i) => numbers.indexOf(n) !== i);
      if (dup !== undefined) throw badRequest(`Lot ${dup} is used twice`, 'Give every lot its own number.');
      if (body.planPct !== undefined) {
        const pi = docTables.proformaInvoices.header;
        await tx.update(pi).set({ planPct: String(body.planPct), updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(pi.id, req.params.piId));
      }
      // lots no longer on the plan: removed (recycle bin); their documents move to the order folder
      const keep = new Set(body.lots.map((l) => l.id).filter(Boolean) as string[]);
      const gone = existing.filter((l) => !lockedIds.has(l.id as string) && !keep.has(l.id as string)).map((l) => l.id as string);
      if (gone.length) {
        await tx.update(shipments).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: 'Removed from the plan' }).where(inArray(shipments.id, gone));
        await tx.update(inboxItems).set({ shipmentId: null }).where(inArray(inboxItems.shipmentId, gone));
      }
      let made = 0;
      let changed = 0;
      for (const spec of body.lots) {
        const lines = spec.lines.filter((x) => x.containers > 0 || (x.quantityMt ?? 0) > 0);
        if (!lines.length) throw badRequest(`Lot ${spec.lotNo} has nothing in it`, 'Give it at least one line with containers, or remove the lot.');
        const [lot] = explicitLots(input, [{ lines: lines.map((x) => ({ lineId: x.lineId, containers: Math.max(x.containers, 0) })) }], body);
        // a quantity typed by hand wins over containers × container load
        lot.lines = lot.lines.map((l, i) => {
          const typed = lines[i].quantityMt;
          if (typed === null || typed === undefined || typed === l.quantityMt) return l;
          return { ...l, quantityMt: typed, bags: l.packKg > 0 ? Math.round((typed * 1000) / l.packKg) : 0 };
        });
        const qty = Math.round(lot.lines.reduce((s, l) => s + l.quantityMt, 0) * 1000) / 1000;
        const containers = lot.lines.reduce((s, l) => s + l.containers, 0);
        const values = { lotNo: spec.lotNo, market: spec.market, quantityMt: String(qty), containerCount: containers, targetShipDate: spec.targetShipDate ?? null, period: spec.period ?? null, notes: spec.notes ?? null, updatedAt: new Date(), updatedBy: ctx.userId };
        let shipmentId = spec.id ?? null;
        if (shipmentId) {
          await tx.update(shipments).set({ ...values, version: sql`${shipments.version} + 1` }).where(eq(shipments.id, shipmentId));
          await tx.delete(shipmentLines).where(eq(shipmentLines.shipmentId, shipmentId));
          changed++;
        } else {
          const [s] = await tx
            .insert(shipments)
            .values({ ...values, companyId, proformaInvoiceId: req.params.piId, status: 'PLANNED', createdBy: ctx.userId })
            .returning({ id: shipments.id });
          shipmentId = s.id;
          made++;
        }
        await tx.insert(shipmentLines).values(
          lot.lines.map((l, i) => ({ companyId, shipmentId: shipmentId!, orderLineId: l.lineId, label: l.label, packingTypeId: l.packingTypeId, packingName: l.packingName, packKg: String(l.packKg), innerPacks: l.innerPacks, portId: l.portId, portName: l.portName, quantityMt: String(l.quantityMt), bags: l.bags, containers: l.containers, position: i })),
        );
      }
      await audit(tx, ctx, { entity: 'shipments', recordId: req.params.piId, action: 'edit-plan', meta: { created: made, changed, removed: gone.length, locked: locked.length } });
      return { created: made, changed, removed: gone.length, lots: await lotsWithLines(tx, req.params.piId) };
    });
  });

  /** Work out the packaging to buy from the planned lots (keeps chosen suppliers and rates). */
  app.post<{ Params: { piId: string } }>('/planning/:piId/packaging', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'create');
    const companyId = requireCompany(ctx);
    const body = z
      .object({
        freePct: z.number().min(0).max(50).default(2),
        components: z.array(z.enum(PACKAGING_COMPONENTS.map((c) => c.key) as [PackagingComponent, ...PackagingComponent[]])).min(1).default(ALL_PACKAGING_COMPONENTS),
        /** 'plan' = the bags in the planned lots (what ships); 'po' = PO quantity × plan %. */
        basis: z.enum(['po', 'plan']).default('plan'),
      })
      .parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      const order = await orderHeader(tx, req.params.piId);
      const lots = await lotsWithLines(tx, req.params.piId);
      const lines = lots.filter((l) => l.status !== 'CANCELLED').flatMap((l) => l.lines);
      if (!lines.length) throw badRequest('Plan the lots first', 'Packaging is worked out from the bags in the planned lots.');
      const pct = (Number(order.planPct ?? 100) || 100) / 100;
      const basisLines =
        body.basis === 'po'
          ? (await planInput(tx, req.params.piId)).map((l) => ({ packingTypeId: l.packingTypeId, packingName: l.packingName, bags: l.packKg > 0 ? (l.quantityMt * pct * 1000) / l.packKg : 0, innerPacks: l.innerPacks, packKg: l.packKg }))
          : lines.map((l) => ({ packingTypeId: (l.packingTypeId as string) ?? null, packingName: (l.packingName as string) ?? str(l.label), bags: Number(l.bags), innerPacks: Number(l.innerPacks), packKg: Number(l.packKg ?? 0) }));
      const needs = packagingNeeds(basisLines, body.freePct, body.components).map((n) => ({ ...n, bags: Math.round(n.bags) }));
      const old = await tx.select().from(packagingItems).where(eq(packagingItems.proformaInvoiceId, req.params.piId));
      const keyOf = (x: { component: string; packingName: string }) => `${x.component}|${x.packingName}`;
      const ordered = new Map<string, number>();
      for (const o of old.filter((x) => x.status === 'ORDERED')) ordered.set(keyOf(o), (ordered.get(keyOf(o)) ?? 0) + o.quantity);
      const prev = new Map(old.filter((x) => x.status === 'TO_ORDER').map((x) => [keyOf(x), x]));
      // items added by hand stay; the worked-out ones are made again
      await tx.delete(packagingItems).where(and(eq(packagingItems.proformaInvoiceId, req.params.piId), eq(packagingItems.status, 'TO_ORDER'), ne(packagingItems.component, 'custom')));
      const hints = await supplierHints(tx, req.params.piId);
      let pos = old.length;
      for (const n of needs) {
        const qty = n.quantity - (ordered.get(keyOf(n)) ?? 0);
        if (qty <= 0) continue;
        const p = prev.get(keyOf(n));
        await tx.insert(packagingItems).values({ companyId, proformaInvoiceId: req.params.piId, component: n.component, label: n.label, packingTypeId: n.packingTypeId, packingName: n.packingName, bags: n.bags, perBag: String(n.perBag), freePct: String(n.freePct), quantity: qty, supplierId: p?.supplierId ?? hints.find((h) => h.supplierId && h.components.includes(n.component))?.supplierId ?? null, rate: p?.rate ?? null, status: 'TO_ORDER', position: pos++ });
      }
      await audit(tx, ctx, { entity: 'packaging', recordId: req.params.piId, action: 'calculate', meta: { freePct: body.freePct, items: needs.length } });
      return tx.select().from(packagingItems).where(eq(packagingItems.proformaInvoiceId, req.params.piId)).orderBy(asc(packagingItems.position));
    });
  });

  app.put<{ Params: { id: string } }>('/packaging-items/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'edit');
    requireCompany(ctx);
    const body = packagingEdit.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const [it] = await tx.select().from(packagingItems).where(eq(packagingItems.id, req.params.id));
      if (!it) throw notFound('Packaging line not found');
      if (it.status === 'ORDERED') throw conflict('This line is already on a purchase order', 'Change the purchase order, or delete the draft purchase order to edit its lines here again.');
      const bags = body.bags ?? it.bags;
      const perBag = body.perBag ?? it.perBag;
      const freePct = body.freePct ?? it.freePct;
      // bags, per bag or spare % changed (and no quantity typed): the quantity follows them
      const recount = body.quantity === undefined && (body.bags !== undefined || body.perBag !== undefined || body.freePct !== undefined);
      const quantity = recount ? packQty(bags, perBag, freePct) : (body.quantity ?? it.quantity);
      const [row] = await tx
        .update(packagingItems)
        .set({
          supplierId: body.supplierId === undefined ? it.supplierId : body.supplierId,
          rate: body.rate === undefined ? it.rate : body.rate || null,
          label: body.label ?? it.label,
          packingName: body.packingName ?? it.packingName,
          bags,
          perBag,
          freePct,
          quantity,
          updatedAt: new Date(),
        })
        .where(eq(packagingItems.id, it.id))
        .returning();
      return row;
    });
  });

  /** Add a packaging line by hand (an item the worked-out list does not have). It stays when the list is worked out again. */
  app.post<{ Params: { piId: string } }>('/planning/:piId/packaging-items', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'create');
    const companyId = requireCompany(ctx);
    const body = packagingEdit.extend({ label: z.string().trim().min(1, 'Name the item').max(160), packingName: z.string().trim().min(1, 'Say what packing it is for').max(160) }).parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      await orderHeader(tx, req.params.piId);
      const [{ last }] = await tx.select({ last: sql<number>`coalesce(max(${packagingItems.position}), 0)::int` }).from(packagingItems).where(eq(packagingItems.proformaInvoiceId, req.params.piId));
      const bags = body.bags ?? 0;
      const perBag = body.perBag ?? '1';
      const freePct = body.freePct ?? '0';
      const [row] = await tx
        .insert(packagingItems)
        .values({ companyId, proformaInvoiceId: req.params.piId, component: 'custom', label: body.label, packingName: body.packingName, bags, perBag, freePct, quantity: body.quantity ?? packQty(bags, perBag, freePct), supplierId: body.supplierId ?? null, rate: body.rate || null, status: 'TO_ORDER', position: last + 1 })
        .returning();
      await audit(tx, ctx, { entity: 'packaging', recordId: req.params.piId, action: 'add-item', meta: { label: body.label } });
      return row;
    });
  });

  /** Remove a packaging line that is not on a purchase order yet. */
  app.delete<{ Params: { id: string } }>('/packaging-items/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'edit');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const [it] = await tx.select().from(packagingItems).where(eq(packagingItems.id, req.params.id));
      if (!it) throw notFound('Packaging line not found');
      if (it.status === 'ORDERED') throw conflict('This line is on a purchase order', 'Delete or cancel that purchase order first.');
      await tx.delete(packagingItems).where(eq(packagingItems.id, it.id));
      await audit(tx, ctx, { entity: 'packaging', recordId: it.proformaInvoiceId, action: 'remove-item', meta: { label: it.label, quantity: it.quantity } });
      return { ok: true };
    });
  });

  /** One draft purchase order per supplier, from the packaging lines that have a supplier. */
  app.post<{ Params: { piId: string } }>('/planning/:piId/vendor-pos', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'create');
    const companyId = requireCompany(ctx);
    const body = z.object({ deliveryBy: z.string().regex(dateRx).nullable().optional(), itemIds: z.array(z.uuid()).optional() }).parse(req.body ?? {});
    return inTenantTx(ctx, async (tx) => {
      const order = await orderHeader(tx, req.params.piId);
      const conds = [eq(packagingItems.proformaInvoiceId, req.params.piId), eq(packagingItems.status, 'TO_ORDER')];
      if (body.itemIds?.length) conds.push(inArray(packagingItems.id, body.itemIds));
      const items = await tx.select().from(packagingItems).where(and(...conds)).orderBy(asc(packagingItems.position));
      const withSupplier = items.filter((i) => i.supplierId && i.quantity > 0);
      if (!withSupplier.length) throw badRequest('Choose a supplier for the packaging lines first', 'Pick the supplier (and rate) on each line, then create the purchase orders.');
      const bySupplier = new Map<string, typeof withSupplier>();
      for (const i of withSupplier) bySupplier.set(i.supplierId!, [...(bySupplier.get(i.supplierId!) ?? []), i]);
      const made: string[] = [];
      const today = businessDate();
      for (const [supplierId, list] of bySupplier) {
        const lines = list.map((i) => {
          const amount = i.rate ? round(mul(String(i.quantity), i.rate, 2), 2) : '0';
          return { description: `${i.label} for ${i.packingName}${Number(i.freePct) ? ` (incl. ${Number(i.freePct)}% spare)` : ''}`, quantity: i.quantity, unit: 'Nos', rate: i.rate ?? '', amount };
        });
        const number = await allocateNumber(tx, ctx, 'purchase_order', today);
        const [po] = await tx
          .insert(vendorPos)
          .values({ companyId, number, poDate: today, supplierId, proformaInvoiceId: req.params.piId, status: 'DRAFT', deliveryBy: body.deliveryBy ?? null, lines, totalAmount: add(lines.map((l) => l.amount), 2), notes: order.orderSource !== 'Our PI' && order.buyerPoRef ? `For buyer PO ${str(order.buyerPoRef)}${order.ourPiRef ? ` (${str(order.ourPiRef)})` : ''}.` : `For order ${str(order.number)}${order.buyerPoRef ? ` / buyer PO ${str(order.buyerPoRef)}` : ''}.`, createdBy: ctx.userId, updatedBy: ctx.userId })
          .returning({ id: vendorPos.id });
        await tx.update(packagingItems).set({ status: 'ORDERED', vendorPoId: po.id, updatedAt: new Date() }).where(inArray(packagingItems.id, list.map((i) => i.id)));
        await audit(tx, ctx, { entity: 'vendorPos', recordId: po.id, action: 'create', meta: { number, supplierId, lines: lines.length } });
        made.push(po.id);
      }
      return { created: made };
    });
  });

  app.get<{ Querystring: { orderId?: string; status?: string; search?: string; category?: string } }>('/vendor-pos', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const su = masterTables.suppliers;
      const pi = docTables.proformaInvoices.header;
      const conds = [isNull(vendorPos.deletedAt)];
      if (req.query.orderId) conds.push(eq(vendorPos.proformaInvoiceId, req.query.orderId));
      if (req.query.status) conds.push(eq(vendorPos.status, req.query.status));
      if (req.query.category) conds.push(eq(vendorPos.category, req.query.category));
      if (req.query.search?.trim()) conds.push(or(ilike(vendorPos.number, `%${req.query.search.trim()}%`), ilike(su.name, `%${req.query.search.trim()}%`))!);
      const rows = await tx
        .select({ category: vendorPos.category, orderSource: pi.orderSource, id: vendorPos.id, number: vendorPos.number, poDate: vendorPos.poDate, status: vendorPos.status, deliveryBy: vendorPos.deliveryBy, totalAmount: vendorPos.totalAmount, lines: vendorPos.lines, supplierName: su.name, orderId: vendorPos.proformaInvoiceId, orderNumber: pi.documentNumber, buyer: orderBuyerLookup() })
        .from(vendorPos)
        .leftJoin(su, eq(su.id, vendorPos.supplierId))
        .leftJoin(pi, eq(pi.id, vendorPos.proformaInvoiceId))
        .where(and(...conds))
        .orderBy(desc(vendorPos.poDate), desc(vendorPos.number))
        .limit(2000);
      const billed = await billedByPo(tx, rows.map((r) => r.id));
      return rows.map((r) => ({ ...r, billedAmount: billed.get(r.id) ?? '0' }));
    });
  });

  app.put<{ Params: { id: string } }>('/vendor-pos/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'edit');
    requireCompany(ctx);
    const body = z
      .object({
        status: z.enum(['DRAFT', 'SENT', 'RECEIVED', 'CANCELLED']).optional(),
        category: z.enum(PURCHASE_CATEGORY_KEYS).optional(),
        deliveryBy: z.string().regex(dateRx).nullable().optional(),
        paymentTerms: z.string().trim().max(120).nullable().optional(),
        referenceNo: z.string().trim().max(120).nullable().optional(),
        referenceDate: z.string().regex(dateRx).nullable().optional(),
        otherReference: z.string().trim().max(120).nullable().optional(),
        dispatchedThrough: z.string().trim().max(160).nullable().optional(),
        destination: z.string().trim().max(160).nullable().optional(),
        termsOfDelivery: z.string().trim().max(200).nullable().optional(),
        notes: z.string().max(2000).nullable().optional(),
        lines: z.array(z.object({ description: z.string().trim().min(1).max(300), quantity: z.number().int().min(0), unit: z.string().trim().max(12), rate: z.string().refine((v) => v === '' || isDecimal(v)), dueOn: z.string().regex(dateRx).nullable().optional() })).min(1).max(60).optional(),
      })
      .parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const [before] = await tx.select().from(vendorPos).where(and(eq(vendorPos.id, req.params.id), isNull(vendorPos.deletedAt)));
      if (!before) throw notFound('Purchase order not found');
      const lines = body.lines?.map((l) => ({ ...l, amount: l.rate ? round(mul(String(l.quantity), l.rate, 2), 2) : '0' }));
      const [after] = await tx
        .update(vendorPos)
        .set({ category: body.category ?? before.category, status: body.status ?? before.status, deliveryBy: body.deliveryBy === undefined ? before.deliveryBy : body.deliveryBy, paymentTerms: body.paymentTerms === undefined ? before.paymentTerms : body.paymentTerms, referenceNo: body.referenceNo === undefined ? before.referenceNo : body.referenceNo, referenceDate: body.referenceDate === undefined ? before.referenceDate : body.referenceDate, otherReference: body.otherReference === undefined ? before.otherReference : body.otherReference, dispatchedThrough: body.dispatchedThrough === undefined ? before.dispatchedThrough : body.dispatchedThrough, destination: body.destination === undefined ? before.destination : body.destination, termsOfDelivery: body.termsOfDelivery === undefined ? before.termsOfDelivery : body.termsOfDelivery, notes: body.notes === undefined ? before.notes : body.notes, ...(lines ? { lines, totalAmount: add(lines.map((l) => l.amount), 2) } : {}), version: sql`${vendorPos.version} + 1`, updatedAt: new Date(), updatedBy: ctx.userId })
        .where(eq(vendorPos.id, before.id))
        .returning();
      // a cancelled PO frees its packaging lines to be ordered again
      if (body.status === 'CANCELLED' && before.status !== 'CANCELLED') await tx.update(packagingItems).set({ status: 'TO_ORDER', vendorPoId: null, updatedAt: new Date() }).where(eq(packagingItems.vendorPoId, before.id));
      await audit(tx, ctx, { entity: 'vendorPos', recordId: before.id, action: 'update', before, after });
      return after;
    });
  });

  app.delete<{ Params: { id: string } }>('/vendor-pos/:id', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'delete');
    requireCompany(ctx);
    const reason = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {}).reason ?? null;
    return inTenantTx(ctx, async (tx) => {
      const [po] = await tx.select().from(vendorPos).where(and(eq(vendorPos.id, req.params.id), isNull(vendorPos.deletedAt)));
      if (!po) throw notFound('Purchase order not found');
      await tx.update(vendorPos).set({ deletedAt: new Date(), deletedBy: ctx.userId, deleteReason: reason }).where(eq(vendorPos.id, po.id));
      await tx.update(packagingItems).set({ status: 'TO_ORDER', vendorPoId: null, updatedAt: new Date() }).where(eq(packagingItems.vendorPoId, po.id));
      await audit(tx, ctx, { entity: 'vendorPos', recordId: po.id, action: 'delete', meta: { number: po.number, reason } });
      return { ok: true };
    });
  });

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/vendor-pos/:id/pdf', async (req, reply) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.vendorPos', 'print');
    requireCompany(ctx);
    const out = await inTenantTx(ctx, async (tx) => {
      const r = await vendorPoPdf(tx, req.params.id);
      await tx.update(vendorPos).set({ printed: true }).where(eq(vendorPos.id, req.params.id));
      return r;
    });
    // ?download=1 saves the file instead of opening it
    return reply.header('content-type', 'application/pdf').header('content-disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${out.name}"`).send(out.body);
  });

  /** The saved lot plan as the export head's "Planning" sheet (Lot · Port · MT · KG · No. of bags · Containers). */
  app.get<{ Params: { piId: string } }>('/planning/:piId/excel', async (req, reply) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    const out = await inTenantTx(ctx, async (tx) => planXlsx(tx, req.params.piId, (await lotsWithLines(tx, req.params.piId)) as unknown as XlsxLot[]));
    return sendXlsx(reply, out);
  });

  /** The plan on screen (not saved yet) as Excel, to adjust it there and upload it back. */
  app.post<{ Params: { piId: string } }>('/planning/:piId/excel', async (req, reply) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    const body = optsSchema.extend({ lots: lotsSpec.optional() }).parse(req.body ?? {});
    const out = await inTenantTx(ctx, async (tx) => {
      const input = await planInput(tx, req.params.piId);
      return planXlsx(tx, req.params.piId, (body.lots ? explicitLots(input, body.lots, body) : planLots(input, body)) as unknown as XlsxLot[]);
    });
    return sendXlsx(reply, out);
  });

  /**
   * Read a planning sheet adjusted in Excel (the layout the ERP exports: Lot · Port · MT · KG · No. of bags ·
   * Containers) back into lots of this order's lines. Nothing is saved — the plan screen shows it to check first.
   */
  app.post<{ Params: { piId: string } }>('/planning/:piId/excel/read', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    const part = await req.file();
    if (!part) throw badRequest('Choose the Excel file of the plan');
    const buf = await part.toBuffer();
    const XLSX = await import('xlsx');
    const wb = XLSX.read(buf);
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false }) as unknown[][];
    return inTenantTx(ctx, async (tx) => {
      const input = await planInput(tx, req.params.piId);
      const head = rows.findIndex((r) => /^lot$/i.test(str(r[0]).trim()) && /port/i.test(str(r[1])));
      if (head < 0) throw badRequest('This is not a planning sheet', 'Download the plan as Excel from this screen, change the containers there and upload that file.');
      const lots: { lines: { lineId: string; containers: number }[] }[] = [];
      const problems: string[] = [];
      // what each order line can still take, so two PO lines of the same packing and port share the rows
      const left = new Map(input.map((l) => [l.lineId ?? '', Math.max(1, Math.ceil((l.quantityMt * 1.05) / (l.containerLoadMt || 23)))]));
      for (const r of rows.slice(head + 1)) {
        const lotCell = str(r[0]).trim();
        const portCell = str(r[1]).trim();
        const kgCell = str(r[3]).trim();
        const cont = Math.round(Number(r[5] ?? 0));
        if (/^as per/i.test(lotCell)) break;
        if (!portCell && !kgCell) continue;
        if (/^lot/i.test(lotCell) || !lots.length) lots.push({ lines: [] });
        if (!(cont > 0)) continue;
        const matches = input.filter((l) => samePort(l.portName, portCell) && sameKg(l.packingName, kgCell));
        if (!matches.length) {
          problems.push(`${lotCell || `Lot ${lots.length}`}: no PO line for ${portCell} ${kgCell}`);
          continue;
        }
        let need = cont;
        for (const [n, l] of matches.entries()) {
          const room = n === matches.length - 1 ? need : Math.min(need, left.get(l.lineId ?? '') ?? need);
          if (room <= 0) continue;
          lots[lots.length - 1].lines.push({ lineId: l.lineId ?? '', containers: room });
          left.set(l.lineId ?? '', (left.get(l.lineId ?? '') ?? 0) - room);
          need -= room;
          if (!need) break;
        }
      }
      return { lots: lots.filter((l) => l.lines.length), problems };
    });
  });

  // ---------------------------------------------------------------- tracker

  app.get<{ Querystring: { status?: string; search?: string; market?: string } }>('/tracker', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const pi = docTables.proformaInvoices.header;
      const cu = masterTables.customers;
      const conds = [isNull(shipments.deletedAt), isNull(pi.deletedAt)];
      if (req.query.status === 'open' || !req.query.status) conds.push(sql`${shipments.status} not in ('SHIPPED','CANCELLED') or ${shipments.blStatus} not in ('RECEIVED','RELEASED')`);
      else if (req.query.status !== 'all') conds.push(eq(shipments.status, req.query.status));
      if (req.query.market) conds.push(eq(shipments.market, req.query.market));
      if (req.query.search?.trim()) {
        const s = `%${req.query.search.trim()}%`;
        conds.push(or(ilike(pi.documentNumber, s), ilike(pi.buyerPoRef, s), ilike(cu.name, s), ilike(pi.buyerIdText, s), ilike(shipments.invoiceNumber, s), ilike(shipments.blNumber, s), ilike(shipments.bookingNo, s), ilike(shipments.vessel, s))!);
      }
      const rows = (await tx
        .select({
          id: shipments.id,
          lotNo: shipments.lotNo,
          market: shipments.market,
          status: shipments.status,
          period: shipments.period,
          quantityMt: shipments.quantityMt,
          containerCount: shipments.containerCount,
          targetShipDate: shipments.targetShipDate,
          shippingLine: shipments.shippingLine,
          bookingNo: shipments.bookingNo,
          vessel: shipments.vessel,
          etd: shipments.etd,
          eta: shipments.eta,
          invoiceNumber: shipments.invoiceNumber,
          invoiceAmount: shipments.invoiceAmount,
          blNumber: shipments.blNumber,
          blDate: shipments.blDate,
          blStatus: shipments.blStatus,
          sbNumber: shipments.sbNumber,
          leoDate: shipments.leoDate,
          commercialInvoiceId: shipments.commercialInvoiceId,
          orderId: pi.id,
          orderNumber: pi.documentNumber,
          buyerPoRef: pi.buyerPoRef,
          lcNumber: pi.lcNumber,
          orderSource: pi.orderSource,
          buyer: orderBuyer(),
        })
        .from(shipments)
        .innerJoin(pi, eq(pi.id, shipments.proformaInvoiceId))
        .leftJoin(cu, eq(cu.id, pi.buyerId))
        .where(and(...conds))
        .orderBy(asc(sql`coalesce(${shipments.targetShipDate}, '9999-12-31')`), asc(pi.documentNumber), asc(shipments.lotNo))
        .limit(3000)) as Row[];
      const ids = rows.map((r) => r.id as string);
      const docs = ids.length ? await tx.select({ shipmentId: shipmentDocuments.shipmentId, kind: shipmentDocuments.kind, status: shipmentDocuments.status }).from(shipmentDocuments).where(inArray(shipmentDocuments.shipmentId, ids)) : [];
      const paid = await received(tx, rows.map((r) => r.commercialInvoiceId as string).filter(Boolean));
      const today = businessDate();
      return rows.map((r) => {
        const need = checklistFor(str(r.market));
        const mine = docs.filter((d) => d.shipmentId === r.id);
        const done = need.filter((k) => mine.some((d) => d.kind === k && (d.status === 'RECEIVED' || d.status === 'NOT_NEEDED'))).length;
        const rec = r.commercialInvoiceId ? (paid.get(r.commercialInvoiceId as string) ?? '0') : '0';
        const amount = Number(r.invoiceAmount ?? 0);
        const payment = Number(rec) <= 0 ? 'PENDING' : amount && Number(rec) + 0.5 < amount ? 'PART' : 'RECEIVED';
        const alerts: string[] = [];
        if (r.targetShipDate && str(r.targetShipDate) < today && r.status === 'PLANNED') alerts.push('Ship date passed');
        if (r.eta && str(r.eta) < today && !['RECEIVED', 'RELEASED'].includes(str(r.blStatus))) alerts.push('Vessel arrived, BL not received');
        if (r.leoDate && !r.blNumber) alerts.push('LEO done, BL missing');
        if (r.status === 'SHIPPED' && done < need.length) alerts.push(`${need.length - done} document(s) missing`);
        return { ...r, docsDone: done, docsNeeded: need.length, received: rec, payment, alerts };
      });
    });
  });

  app.get<{ Params: { id: string } }>('/shipments/:id/documents', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'view');
    requireCompany(ctx);
    return inTenantTx(ctx, async (tx) => {
      const [lot] = (await tx.select().from(shipments).where(and(eq(shipments.id, req.params.id), isNull(shipments.deletedAt)))) as Row[];
      if (!lot) throw notFound('Shipment lot not found');
      const lines = await tx.select().from(shipmentLines).where(eq(shipmentLines.shipmentId, req.params.id)).orderBy(asc(shipmentLines.position));
      return { lot, lines, checklist: await checklist(tx, lot) };
    });
  });

  app.put<{ Params: { id: string; kind: string } }>('/shipments/:id/documents/:kind', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'edit');
    const companyId = requireCompany(ctx);
    const body = z
      .object({ status: z.enum(['RECEIVED', 'NOT_NEEDED', 'PENDING']), fileId: z.uuid().nullable().optional(), refNo: z.string().trim().max(80).nullable().optional(), docDate: z.string().regex(dateRx).nullable().optional(), note: z.string().max(500).nullable().optional() })
      .parse(req.body);
    const kind = intakeKind(req.params.kind).key;
    return inTenantTx(ctx, async (tx) => {
      const [lot] = (await tx.select().from(shipments).where(and(eq(shipments.id, req.params.id), isNull(shipments.deletedAt)))) as Row[];
      if (!lot) throw notFound('Shipment lot not found');
      if (body.status === 'PENDING') await tx.delete(shipmentDocuments).where(and(eq(shipmentDocuments.shipmentId, req.params.id), eq(shipmentDocuments.kind, kind)));
      else {
        const values = { status: body.status, fileId: body.fileId ?? null, refNo: body.refNo ?? null, docDate: body.docDate ?? null, note: body.note ?? null, updatedBy: ctx.userId };
        await tx
          .insert(shipmentDocuments)
          .values({ companyId, shipmentId: req.params.id, kind, ...values })
          .onConflictDoUpdate({ target: [shipmentDocuments.shipmentId, shipmentDocuments.kind], set: { ...values, updatedAt: new Date() } });
      }
      await audit(tx, ctx, { entity: 'shipments', recordId: req.params.id, action: 'document', meta: { kind, status: body.status, refNo: body.refNo } });
      return checklist(tx, lot);
    });
  });

  app.put<{ Params: { id: string } }>('/shipments/:id/tracking', async (req) => {
    const ctx = requireCtx(req);
    requirePerm(ctx, 'sales.shipments', 'edit');
    requireCompany(ctx);
    const body = trackingSchema.parse(req.body);
    return inTenantTx(ctx, async (tx) => {
      const [before] = (await tx.select().from(shipments).where(and(eq(shipments.id, req.params.id), isNull(shipments.deletedAt)))) as Row[];
      if (!before) throw notFound('Shipment lot not found');
      const set = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v === '' ? null : v]));
      const [after] = (await tx
        .update(shipments)
        .set({ ...set, version: sql`${shipments.version} + 1`, updatedAt: new Date(), updatedBy: ctx.userId })
        .where(eq(shipments.id, req.params.id))
        .returning()) as Row[];
      await audit(tx, ctx, { entity: 'shipments', recordId: req.params.id, action: 'tracking', before, after });
      return after;
    });
  });
}

/** Things that make the automatic plan less reliable, shown above the preview. */
function warningsFor(input: PlanLineInput[]) {
  const w: string[] = [];
  if (input.some((l) => !l.packKg)) w.push('Some order lines have no packing (or the packing has no net weight): bags cannot be counted for them.');
  if (input.some((l) => !l.containerLoadMt)) w.push(`Some packings have no container load in Masters → Packing types; ${DEFAULT_PLAN_OPTIONS.defaultContainerLoadMt} MT per 20' is assumed.`);
  if (input.some((l) => !l.dispatchBy)) w.push('Some lines have no dispatch date: they are planned in a "No date" group at the end.');
  if (input.some((l) => !l.portId)) w.push('Some lines have no destination port: lots cannot be split by port for them.');
  return w;
}

export type { RequestContext };
