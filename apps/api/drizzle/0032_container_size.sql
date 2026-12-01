ALTER TABLE "commercial_invoices" ADD COLUMN "container_size" text;--> statement-breakpoint
UPDATE "commercial_invoices" ci SET "container_size" = CASE
  WHEN coalesce(ci."said_to_contain", '') ~ '(^|[^0-9])40' OR EXISTS (SELECT 1 FROM "container_types" t WHERE t."id" = ci."container_type_id" AND (t."name" || ' ' || coalesce(t."code", '')) ~ '(^|[^0-9])40') THEN '40 FT'
  ELSE '20 FT' END;
