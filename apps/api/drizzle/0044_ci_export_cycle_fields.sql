ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "egm_number" text;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "egm_date" date;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "gateway_egm" text;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "leo_date" date;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "factory_dispatch_date" date;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "doc_dispatch_date" date;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "dhl_details" text;
