ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "origin" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "destination" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "factory_dispatch_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "egm_no" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "egm_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "gateway_egm" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "doc_dispatch_date" date;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN IF NOT EXISTS "dhl_details" text;
