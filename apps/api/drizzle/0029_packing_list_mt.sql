ALTER TABLE "commercial_invoice_containers" ALTER COLUMN "seal_number" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "commercial_invoice_containers" ALTER COLUMN "total_bags" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "commercial_invoice_containers" ADD COLUMN "net_weight_mt" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "commercial_invoice_containers" ADD COLUMN "gross_weight_mt" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "commercial_invoice_containers" ADD COLUMN "buyer_seal_number" text;--> statement-breakpoint
UPDATE "commercial_invoice_containers" SET "net_weight_mt" = round("net_weight_kg" / 1000, 3), "gross_weight_mt" = round("gross_weight_kg" / 1000, 3);