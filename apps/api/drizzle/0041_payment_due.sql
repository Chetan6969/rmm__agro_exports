ALTER TABLE "proforma_invoices" ADD COLUMN IF NOT EXISTS "lc_tenor_days" integer;--> statement-breakpoint
ALTER TABLE "commercial_invoices" ADD COLUMN IF NOT EXISTS "payment_due_date" date;
