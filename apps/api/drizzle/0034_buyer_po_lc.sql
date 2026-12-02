ALTER TABLE "proforma_invoices" ADD COLUMN "delivery_date" date;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "our_pi_ref" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "packaging_suppliers_note" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "plan_pct" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_issuing_bank" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_amount" numeric(15, 2);--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_tolerance_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_expiry_date" date;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_latest_shipment_date" date;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_partial_shipments" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_transhipment" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_port_of_loading" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_port_of_discharge" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_goods_description" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_documents_required" text;--> statement-breakpoint
ALTER TABLE "proforma_invoices" ADD COLUMN "lc_conditions" text;--> statement-breakpoint
UPDATE "proforma_invoices" SET "plan_pct" = 98 WHERE "plan_pct" IS NULL;
