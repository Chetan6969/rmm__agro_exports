-- Expenses: every shipment charge becomes one full record that can sit on a lot, an order (PO) or an
-- export invoice, with vendor, bill no./date, GST, an optional foreign-currency bill, status and
-- uploaded bills. Charge heads move to the 13 rice-export categories and the full charge list is
-- seeded for every company. Idempotent; RLS for the new table comes from PRIVATE_COMPANY_TABLES.

ALTER TABLE "shipment_charges" ALTER COLUMN "shipment_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "proforma_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "commercial_invoice_id" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "vendor_id" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "vendor_name" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "bill_no" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "bill_date" date;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "gst_amount" numeric(15, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "gst_claimable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "fc_currency" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "fc_amount" numeric(15, 2);--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "fx_rate" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'ESTIMATE' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "paid_date" date;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "note" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "created_by" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "updated_by" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "deleted_by" uuid;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "delete_reason" text;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charges" ADD CONSTRAINT "shipment_charges_proforma_invoice_id_fk" FOREIGN KEY ("proforma_invoice_id") REFERENCES "proforma_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charges" ADD CONSTRAINT "shipment_charges_commercial_invoice_id_fk" FOREIGN KEY ("commercial_invoice_id") REFERENCES "commercial_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charges" ADD CONSTRAINT "shipment_charges_vendor_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "service_providers"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
-- Existing lot charges: record the lot's order, and mark the ones that already have a bill amount.
UPDATE "shipment_charges" sc SET "proforma_invoice_id" = s."proforma_invoice_id"
  FROM "shipments" s WHERE s."id" = sc."shipment_id" AND sc."proforma_invoice_id" IS NULL;--> statement-breakpoint
UPDATE "shipment_charges" SET "status" = 'BILLED' WHERE "actual_amount" IS NOT NULL AND "status" = 'ESTIMATE';--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charges" ADD CONSTRAINT "shipment_charges_attached_chk" CHECK (num_nonnulls("shipment_id", "proforma_invoice_id", "commercial_invoice_id") >= 1);
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charges" ADD CONSTRAINT "shipment_charges_status_chk" CHECK ("status" IN ('ESTIMATE', 'BILLED', 'PAID'));
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipment_charges_company_idx" ON "shipment_charges" ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipment_charges_order_idx" ON "shipment_charges" ("proforma_invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipment_charges_invoice_idx" ON "shipment_charges" ("commercial_invoice_id");--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "shipment_charge_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"charge_id" uuid NOT NULL,
	"file_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charge_files" ADD CONSTRAINT "shipment_charge_files_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charge_files" ADD CONSTRAINT "shipment_charge_files_charge_id_fk" FOREIGN KEY ("charge_id") REFERENCES "shipment_charges"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "shipment_charge_files" ADD CONSTRAINT "shipment_charge_files_file_id_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "shipment_charge_files_uq" ON "shipment_charge_files" ("charge_id", "file_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "shipment_charge_files_company_idx" ON "shipment_charge_files" ("company_id");--> statement-breakpoint

-- Charge heads: move from the 6 old categories to the 13 rice-export categories. Only rows still on an
-- old category are touched, so re-running changes nothing.
UPDATE "charge_heads" SET "category" = CASE
  WHEN "code" IN ('OCEANFRT', 'LINER', 'DETENTION', 'WARRISK') THEN 'Container & Shipping Line'
  WHEN "code" = 'TRANSPORT' THEN 'Transportation & Logistics'
  WHEN "code" IN ('FUMIG', 'INSPECT') THEN 'Government Certificates & Regulatory'
  WHEN "code" = 'CHA' THEN 'Customs Clearance & CHA'
  WHEN "code" = 'STORAGE' THEN 'Warehouse & Storage'
  WHEN "code" = 'MARINS' THEN 'Insurance'
  WHEN "code" = 'DOCCHG' THEN 'Documentation & Professional'
  WHEN "code" = 'BANKCHG' THEN 'Banking & Financial'
  WHEN "code" = 'PACKMAT' THEN 'Packaging & Labelling'
  WHEN "category" = 'Packaging' THEN 'Packaging & Labelling'
  WHEN "category" = 'Logistics' THEN 'Transportation & Logistics'
  WHEN "category" = 'Port' THEN 'Customs Clearance & CHA'
  WHEN "category" = 'Finance' THEN 'Banking & Financial'
  WHEN "category" = 'Risk' THEN 'Insurance'
  ELSE 'Miscellaneous & Operational' END
WHERE "category" IS NULL OR "category" IN ('Packaging', 'Logistics', 'Port', 'Finance', 'Risk', 'Other');--> statement-breakpoint
UPDATE "shipment_charges" sc SET "category" = ch."category" FROM "charge_heads" ch
 WHERE sc."charge_head_id" = ch."id" AND (sc."category" IS NULL OR sc."category" IN ('Packaging', 'Logistics', 'Port', 'Finance', 'Risk', 'Other'));--> statement-breakpoint
UPDATE "shipment_charges" SET "category" = CASE "category"
  WHEN 'Packaging' THEN 'Packaging & Labelling'
  WHEN 'Logistics' THEN 'Transportation & Logistics'
  WHEN 'Port' THEN 'Customs Clearance & CHA'
  WHEN 'Finance' THEN 'Banking & Financial'
  WHEN 'Risk' THEN 'Insurance'
  ELSE 'Miscellaneous & Operational' END
WHERE "category" IS NULL OR "category" IN ('Packaging', 'Logistics', 'Port', 'Finance', 'Risk', 'Other');--> statement-breakpoint

-- The full rice-export charge list (packages/shared/src/charges.ts → CHARGE_MASTER). Charge heads can be
-- shared between companies (Administration → Data sharing), so companies are filled one at a time — the
-- one that already has heads first — and a head is skipped when the company already sees the same name
-- in the same category (its own, or shared to it with all records). With the group's sharing this seeds
-- the list once; a company that sees nobody's heads gets its own copy. Re-running changes nothing.
DO $$
DECLARE co record;
BEGIN
  FOR co IN SELECT c."id" FROM "companies" c WHERE c."deleted_at" IS NULL
            ORDER BY (SELECT count(*) FROM "charge_heads" h WHERE h."company_id" = c."id" AND h."deleted_at" IS NULL) DESC, c."created_at", c."name"
  LOOP
    INSERT INTO "charge_heads" ("company_id", "code", "name", "category", "unit", "default_amount", "is_active", "created_at", "version")
    SELECT co."id", v.code, v.name, v.category, v.unit, 0, true, now(), 1
    FROM (VALUES
    ('TRN-01', 'Factory to Warehouse Transportation', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-02', 'Factory to Port Transportation', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-03', 'Warehouse to Port Transportation', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-04', 'Truck Freight Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-05', 'Trailer Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-06', 'Container Transportation Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-07', 'Loading Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-08', 'Unloading Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-09', 'Labour Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-10', 'Weighbridge Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-11', 'Weighment Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-12', 'Transit Insurance', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-13', 'Detention Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-14', 'Vehicle Waiting Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-15', 'Route Permit Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-16', 'Toll Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-17', 'Fuel Surcharge', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-18', 'Empty Container Pickup Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-19', 'Empty Container Return Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('TRN-20', 'Local Transportation Charges', 'Transportation & Logistics', 'Per 20ft container'),
    ('SHP-01', 'Container Booking Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-02', 'Ocean Freight', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-03', 'Basic Ocean Freight (BOF)', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-04', 'Container Freight Station (CFS) Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-05', 'Terminal Handling Charges (THC)', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-06', 'Container Stuffing Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-07', 'Container Unstuffing Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-08', 'Container Lift-on / Lift-off Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-09', 'VGM Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-10', 'Seal Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-11', 'Shipping Line Documentation Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-12', 'Bill of Lading (BL) Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-13', 'Telex Release Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-14', 'Container Survey Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-15', 'Container Inspection Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-16', 'Container Cleaning Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-17', 'Container Damage Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-18', 'Reefer Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-19', 'Port Congestion Surcharge', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-20', 'Peak Season Surcharge', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-21', 'Emergency Bunker Surcharge', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-22', 'Currency Adjustment Factor', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-23', 'Equipment Imbalance Surcharge', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-24', 'Detention Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-25', 'Demurrage Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-26', 'Port Storage Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-27', 'Roll-over Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-28', 'Amendment Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-29', 'Switch BL Charges', 'Container & Shipping Line', 'Per 20ft container'),
    ('SHP-30', 'Destination Handling Charges (seller bears)', 'Container & Shipping Line', 'Per 20ft container'),
    ('CHA-01', 'CHA Service Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-02', 'Customs Clearance Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-03', 'Shipping Bill Filing Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-04', 'Customs Examination Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-05', 'Customs Assessment Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-06', 'Customs Documentation Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-07', 'Let Export Order (LEO) Processing Assistance', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-08', 'Customs Inspection Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-09', 'Customs Sampling Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-10', 'Customs Seal Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-11', 'EDI Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-12', 'Amendment of Shipping Bill Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-13', 'Examination Labour Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-14', 'Customs Broker Transportation Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('CHA-15', 'Additional Documentation Charges', 'Customs Clearance & CHA', 'Per shipment'),
    ('GOV-01', 'Phytosanitary Certificate Fees', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-02', 'Fumigation Certificate Fees', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-03', 'Certificate of Origin (COO) Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-04', 'APEDA RCAC Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-05', 'APEDA Registration / RCMC Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-06', 'Plant Quarantine Inspection Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-07', 'Health Certificate Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-08', 'Non-GMO Certificate Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-09', 'Certificate of Analysis (COA)', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-10', 'Quality Certificate Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-11', 'Radiation / Contamination Testing Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-12', 'Pesticide Residue Testing Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-13', 'Heavy Metal Testing Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-14', 'Aflatoxin Testing Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-15', 'Organic Certification Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-16', 'Halal Certification Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-17', 'Country-Specific Compliance Certificate Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('GOV-18', 'Certificate Attestation Charges', 'Government Certificates & Regulatory', 'Per shipment'),
    ('QC-01', 'Rice Milling Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-02', 'Paddy Processing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-03', 'Sorting Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-04', 'Grading Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-05', 'Colour Sorting Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-06', 'Polishing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-07', 'Silky Polishing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-08', 'Broken Rice Separation Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-09', 'Length Grading Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-10', 'Moisture Testing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-11', 'Quality Inspection Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-12', 'Lab Testing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-13', 'Sample Testing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-14', 'Third-Party Inspection Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-15', 'Pest Control Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-16', 'Quality Rejection / Reprocessing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-17', 'Weight Loss / Handling Loss', 'Rice Processing & Quality Control', 'Per MT'),
    ('QC-18', 'Batch Testing Charges', 'Rice Processing & Quality Control', 'Per MT'),
    ('PKG-01', 'PP Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-02', 'BOPP Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-03', 'Jute Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-04', 'Non-Woven Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-05', 'Vacuum Packaging Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-06', 'Printed Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-07', 'Inner Liner Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-08', 'Poly Bag Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-09', 'Stitching Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-10', 'Bag Printing Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-11', 'Label Printing Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-12', 'Barcode / QR Code Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-13', 'Brand Label Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-14', 'Pallet Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-15', 'Wooden Pallet Treatment Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-16', 'Shrink Wrapping Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-17', 'Stretch Film Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-18', 'Strapping Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-19', 'Carton Charges', 'Packaging & Labelling', 'Per MT'),
    ('PKG-20', 'Packaging Labour Charges', 'Packaging & Labelling', 'Per MT'),
    ('WHS-01', 'Warehouse Rent', 'Warehouse & Storage', 'Per MT'),
    ('WHS-02', 'Godown Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-03', 'Storage Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-04', 'Inventory Handling Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-05', 'Loading / Unloading Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-06', 'Pallet Storage Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-07', 'Forklift Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-08', 'Crane Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-09', 'Warehouse Labour Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-10', 'Stock Inspection Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-11', 'Pest Control Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-12', 'Warehouse Insurance', 'Warehouse & Storage', 'Per MT'),
    ('WHS-13', 'Inventory Damage Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-14', 'Stock Rehandling Charges', 'Warehouse & Storage', 'Per MT'),
    ('WHS-15', 'Port Warehouse Storage Charges', 'Warehouse & Storage', 'Per MT'),
    ('BNK-01', 'Bank Remittance Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-02', 'SWIFT Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-03', 'Foreign Currency Conversion Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-04', 'Forex Spread Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-05', 'Letter of Credit (LC) Opening Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-06', 'LC Advising Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-07', 'LC Confirmation Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-08', 'LC Amendment Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-09', 'LC Negotiation Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-10', 'LC Discounting Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-11', 'Bank Commission', 'Banking & Financial', 'Lumpsum'),
    ('BNK-12', 'Export Bill Collection Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-13', 'Document Handling Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-14', 'eBRC (Bank Realisation Certificate) Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-15', 'Packing Credit Interest', 'Banking & Financial', 'Lumpsum'),
    ('BNK-16', 'Export Credit Interest', 'Banking & Financial', 'Lumpsum'),
    ('BNK-17', 'Overdraft Interest', 'Banking & Financial', 'Lumpsum'),
    ('BNK-18', 'Bank Guarantee Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-19', 'ECGC Premium', 'Banking & Financial', 'Lumpsum'),
    ('BNK-20', 'Export Credit Insurance Charges', 'Banking & Financial', 'Lumpsum'),
    ('BNK-21', 'Payment Gateway Charges', 'Banking & Financial', 'Lumpsum'),
    ('INS-01', 'Marine Cargo Insurance', 'Insurance', 'Lumpsum'),
    ('INS-02', 'Transit Insurance', 'Insurance', 'Lumpsum'),
    ('INS-03', 'Warehouse Insurance', 'Insurance', 'Lumpsum'),
    ('INS-04', 'Fire Insurance', 'Insurance', 'Lumpsum'),
    ('INS-05', 'Theft Insurance', 'Insurance', 'Lumpsum'),
    ('INS-06', 'Container Insurance', 'Insurance', 'Lumpsum'),
    ('INS-07', 'Export Credit Insurance', 'Insurance', 'Lumpsum'),
    ('INS-08', 'Product Liability Insurance', 'Insurance', 'Lumpsum'),
    ('DOC-01', 'Commercial Invoice Preparation', 'Documentation & Professional', 'Per shipment'),
    ('DOC-02', 'Packing List Preparation', 'Documentation & Professional', 'Per shipment'),
    ('DOC-03', 'Shipping Instruction Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-04', 'Certificate of Origin Documentation', 'Documentation & Professional', 'Per shipment'),
    ('DOC-05', 'Export Documentation Service Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-06', 'Legal Consultancy Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-07', 'Export Consultant Fees', 'Documentation & Professional', 'Per shipment'),
    ('DOC-08', 'Customs Consultant Fees', 'Documentation & Professional', 'Per shipment'),
    ('DOC-09', 'Accounting Fees', 'Documentation & Professional', 'Per shipment'),
    ('DOC-10', 'GST Return Filing Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-11', 'Audit Fees', 'Documentation & Professional', 'Per shipment'),
    ('DOC-12', 'Digital Signature Certificate Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-13', 'Document Courier Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-14', 'Document Attestation Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-15', 'Translation Charges', 'Documentation & Professional', 'Per shipment'),
    ('DOC-16', 'Document Amendment Charges', 'Documentation & Professional', 'Per shipment'),
    ('TAX-01', 'GST on Applicable Services', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-02', 'Customs Duty', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-03', 'Export Duty', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-04', 'Cess / Applicable Levies', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-05', 'Port-related Government Charges', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-06', 'Local Municipal / Warehouse Levies', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-07', 'TDS on Applicable Services', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-08', 'Reverse Charge GST', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('TAX-09', 'GST on Freight / Logistics Services', 'Taxes, Duties & Levies', 'Lumpsum'),
    ('DST-01', 'Destination Port Handling', 'Destination Country', 'Per shipment'),
    ('DST-02', 'Destination THC', 'Destination Country', 'Per shipment'),
    ('DST-03', 'Destination Customs Clearance', 'Destination Country', 'Per shipment'),
    ('DST-04', 'Destination Customs Duty', 'Destination Country', 'Per shipment'),
    ('DST-05', 'Destination Import Tax', 'Destination Country', 'Per shipment'),
    ('DST-06', 'Destination Inspection Charges', 'Destination Country', 'Per shipment'),
    ('DST-07', 'Destination Phytosanitary Inspection', 'Destination Country', 'Per shipment'),
    ('DST-08', 'Destination Storage Charges', 'Destination Country', 'Per shipment'),
    ('DST-09', 'Destination Container Unloading', 'Destination Country', 'Per shipment'),
    ('DST-10', 'Destination Transportation', 'Destination Country', 'Per shipment'),
    ('DST-11', 'Destination Documentation', 'Destination Country', 'Per shipment'),
    ('DST-12', 'Container Detention', 'Destination Country', 'Per shipment'),
    ('DST-13', 'Container Demurrage', 'Destination Country', 'Per shipment'),
    ('DST-14', 'Destination Agent Charges', 'Destination Country', 'Per shipment'),
    ('MSC-01', 'Communication Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-02', 'Internet Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-03', 'Export Staff Salary Allocation', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-04', 'Office Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-05', 'Printing & Stationery', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-06', 'Sample Dispatch Charges', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-07', 'International Courier Charges', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-08', 'Buyer Meeting Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-09', 'Business Travel Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-10', 'Inspection Visit Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-11', 'Product Photography', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-12', 'Marketing Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-13', 'Export Commission', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-14', 'Overseas Agent Commission', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-15', 'Sales Agent Charges', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-16', 'Port Visit Expenses', 'Miscellaneous & Operational', 'Lumpsum'),
    ('MSC-17', 'Miscellaneous Operational Expenses', 'Miscellaneous & Operational', 'Lumpsum')
    ) AS v(code, name, category, unit)
    WHERE NOT EXISTS (SELECT 1 FROM "charge_heads" ch WHERE ch."company_id" = co."id" AND ch."deleted_at" IS NULL AND ch."code" = v.code)
      AND NOT EXISTS (
        SELECT 1 FROM "charge_heads" ch
         WHERE ch."deleted_at" IS NULL AND lower(ch."name") = lower(v.name) AND ch."category" = v.category
           AND (ch."company_id" = co."id"
                OR EXISTS (SELECT 1 FROM "sharing_policies" sp
                            WHERE sp."entity" = 'chargeHeads' AND sp."source_company_id" = ch."company_id"
                              AND sp."target_company_id" = co."id" AND sp."record_ids" IS NULL AND sp."deleted_at" IS NULL)));
  END LOOP;
END $$;
--> statement-breakpoint

-- Expenses permission: every role gets the same rights it has on Shipments (view also allows export).
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT rp."role_id", 'sales.expenses:' || split_part(rp."permission", ':', 2)
  FROM "role_permissions" rp
 WHERE rp."permission" IN ('sales.shipments:view', 'sales.shipments:create', 'sales.shipments:edit', 'sales.shipments:delete')
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_permissions" ("role_id", "permission")
SELECT rp."role_id", 'sales.expenses:export' FROM "role_permissions" rp WHERE rp."permission" = 'sales.shipments:view'
ON CONFLICT DO NOTHING;
