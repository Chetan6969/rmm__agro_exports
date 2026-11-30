CREATE TABLE "self_sealing_containers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"stuffing_date" date,
	"container_number" text NOT NULL,
	"seal_number" text,
	"net_weight_mt" numeric(12, 3),
	"gross_weight_mt" numeric(12, 3),
	"total_bags" integer,
	"buyer_seal_number" text
);
--> statement-breakpoint
CREATE TABLE "self_sealings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"document_number" text NOT NULL,
	"document_date" date NOT NULL,
	"status" text NOT NULL,
	"commercial_invoice_id" uuid,
	"circular_no" text,
	"circular_date" date,
	"seal_column_title" text,
	"signature_id" uuid,
	"remark" text,
	"amount_in_words" text,
	"locked" boolean DEFAULT false NOT NULL,
	"locked_at" timestamp with time zone,
	"locked_by" uuid,
	"sort_order" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"delete_reason" text
);
--> statement-breakpoint
ALTER TABLE "self_sealing_containers" ADD CONSTRAINT "self_sealing_containers_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_sealing_containers" ADD CONSTRAINT "self_sealing_containers_document_id_self_sealings_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."self_sealings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_sealings" ADD CONSTRAINT "self_sealings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_sealings" ADD CONSTRAINT "self_sealings_commercial_invoice_id_commercial_invoices_id_fk" FOREIGN KEY ("commercial_invoice_id") REFERENCES "public"."commercial_invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "self_sealings" ADD CONSTRAINT "self_sealings_signature_id_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."signatures"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "self_sealing_containers_document_idx" ON "self_sealing_containers" USING btree ("document_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "self_sealings_number_uq" ON "self_sealings" USING btree ("company_id","document_number") WHERE deleted_at is null;--> statement-breakpoint
CREATE INDEX "self_sealings_company_date_idx" ON "self_sealings" USING btree ("company_id","document_date");--> statement-breakpoint
CREATE INDEX "self_sealings_commercial_invoice_id_idx" ON "self_sealings" USING btree ("commercial_invoice_id");--> statement-breakpoint
CREATE INDEX "self_sealings_signature_id_idx" ON "self_sealings" USING btree ("signature_id");