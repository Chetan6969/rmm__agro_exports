-- Directors' treasury records: currency hedges (+ their utilisation / cancellation events) and export
-- interest. Company-scoped; RLS policies are applied by migrateDatabase() from PRIVATE_COMPANY_TABLES.

CREATE TABLE IF NOT EXISTS "fx_hedges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"instrument" text NOT NULL,
	"option_type" text,
	"counterparty" text,
	"reference" text,
	"currency_code" text DEFAULT 'USD' NOT NULL,
	"booking_date" date NOT NULL,
	"maturity_from" date,
	"maturity_date" date NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"rate" numeric(12, 4) NOT NULL,
	"strike_high" numeric(12, 4),
	"premium_inr" numeric(18, 2),
	"proforma_invoice_id" uuid,
	"commercial_invoice_id" uuid,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"rolled_from_id" uuid,
	"note" text,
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
CREATE TABLE IF NOT EXISTS "fx_hedge_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"hedge_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"event_date" date NOT NULL,
	"amount" numeric(18, 2) NOT NULL,
	"rate" numeric(12, 4),
	"pnl_inr" numeric(18, 2),
	"commercial_invoice_id" uuid,
	"note" text,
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
CREATE TABLE IF NOT EXISTS "export_interest" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company_id" uuid NOT NULL,
	"commercial_invoice_id" uuid,
	"proforma_invoice_id" uuid,
	"kind" text NOT NULL,
	"counterparty" text,
	"reference" text,
	"currency_code" text DEFAULT 'USD' NOT NULL,
	"principal" numeric(18, 2) NOT NULL,
	"rate_pct" numeric(8, 4) NOT NULL,
	"from_date" date NOT NULL,
	"to_date" date NOT NULL,
	"day_basis" integer DEFAULT 360 NOT NULL,
	"computed_amount" numeric(18, 2) DEFAULT '0' NOT NULL,
	"actual_amount" numeric(18, 2),
	"status" text DEFAULT 'EXPECTED' NOT NULL,
	"settled_date" date,
	"note" text,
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
DO $$ BEGIN
 ALTER TABLE "fx_hedges" ADD CONSTRAINT "fx_hedges_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fx_hedges" ADD CONSTRAINT "fx_hedges_proforma_invoice_id_proforma_invoices_id_fk" FOREIGN KEY ("proforma_invoice_id") REFERENCES "proforma_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fx_hedges" ADD CONSTRAINT "fx_hedges_commercial_invoice_id_commercial_invoices_id_fk" FOREIGN KEY ("commercial_invoice_id") REFERENCES "commercial_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fx_hedge_events" ADD CONSTRAINT "fx_hedge_events_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fx_hedge_events" ADD CONSTRAINT "fx_hedge_events_hedge_id_fx_hedges_id_fk" FOREIGN KEY ("hedge_id") REFERENCES "fx_hedges"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fx_hedge_events" ADD CONSTRAINT "fx_hedge_events_commercial_invoice_id_commercial_invoices_id_fk" FOREIGN KEY ("commercial_invoice_id") REFERENCES "commercial_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "export_interest" ADD CONSTRAINT "export_interest_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "export_interest" ADD CONSTRAINT "export_interest_commercial_invoice_id_commercial_invoices_id_fk" FOREIGN KEY ("commercial_invoice_id") REFERENCES "commercial_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "export_interest" ADD CONSTRAINT "export_interest_proforma_invoice_id_proforma_invoices_id_fk" FOREIGN KEY ("proforma_invoice_id") REFERENCES "proforma_invoices"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_hedges_company_idx" ON "fx_hedges" ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_hedges_order_idx" ON "fx_hedges" ("proforma_invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_hedges_maturity_idx" ON "fx_hedges" ("maturity_date");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_hedge_events_hedge_idx" ON "fx_hedge_events" ("hedge_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fx_hedge_events_company_idx" ON "fx_hedge_events" ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_interest_company_idx" ON "export_interest" ("company_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_interest_invoice_idx" ON "export_interest" ("commercial_invoice_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "export_interest_order_idx" ON "export_interest" ("proforma_invoice_id");
