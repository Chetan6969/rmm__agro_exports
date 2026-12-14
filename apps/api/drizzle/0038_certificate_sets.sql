CREATE TABLE "certificate_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"commercial_invoice_id" uuid NOT NULL,
	"set_date" date NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sections" jsonb DEFAULT '{}'::jsonb NOT NULL,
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
ALTER TABLE "certificate_sets" ADD CONSTRAINT "certificate_sets_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "certificate_sets_company_idx" ON "certificate_sets" USING btree ("company_id");--> statement-breakpoint
CREATE UNIQUE INDEX "certificate_sets_invoice_uq" ON "certificate_sets" USING btree ("commercial_invoice_id") WHERE deleted_at is null;