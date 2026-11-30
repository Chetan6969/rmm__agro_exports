ALTER TABLE "companies" ADD COLUMN "lut_date" date;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN "include_lut" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN "lut_date" date;