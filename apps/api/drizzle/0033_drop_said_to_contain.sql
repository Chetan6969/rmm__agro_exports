ALTER TABLE "commercial_invoices" DROP CONSTRAINT "commercial_invoices_container_type_id_container_types_id_fk";
--> statement-breakpoint
DROP INDEX "commercial_invoices_container_type_id_idx";--> statement-breakpoint
ALTER TABLE "commercial_invoices" DROP COLUMN "container_type_id";--> statement-breakpoint
ALTER TABLE "commercial_invoices" DROP COLUMN "container_type_id_text";--> statement-breakpoint
ALTER TABLE "commercial_invoices" DROP COLUMN "said_to_contain";