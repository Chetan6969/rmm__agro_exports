-- Per-lot cost tracking: a category on each charge head, and planned/actual amounts on each
-- shipment charge. `amount` stays as the effective cost (actual if known, else planned) so existing
-- reads (e.g. the Logistics MIS) keep working.

ALTER TABLE "charge_heads" ADD COLUMN IF NOT EXISTS "category" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "category" text;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "planned_amount" numeric(15, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipment_charges" ADD COLUMN IF NOT EXISTS "actual_amount" numeric(15, 2);--> statement-breakpoint

-- Existing charges: their amount was the planned/estimated figure.
UPDATE "shipment_charges" SET "planned_amount" = "amount" WHERE "planned_amount" = 0 AND "amount" IS NOT NULL;--> statement-breakpoint
UPDATE "shipment_charges" sc SET "category" = ch."category" FROM "charge_heads" ch WHERE sc."charge_head_id" = ch."id" AND sc."category" IS NULL;--> statement-breakpoint

-- Categorise the charge heads that already exist.
UPDATE "charge_heads" SET "category" = CASE "code"
  WHEN 'OCEANFRT' THEN 'Logistics'
  WHEN 'TRANSPORT' THEN 'Logistics'
  WHEN 'LINER' THEN 'Logistics'
  WHEN 'FUMIG' THEN 'Logistics'
  WHEN 'INSPECT' THEN 'Logistics'
  WHEN 'CHA' THEN 'Port'
  ELSE 'Other' END
WHERE "category" IS NULL;--> statement-breakpoint

-- Seed the charge heads the exporter uses, for the company that already has a rate card (Rmm Agro
-- Exports). Guarded so re-running changes nothing and any head they already added is left alone.
INSERT INTO "charge_heads" ("company_id", "code", "name", "category", "unit", "default_amount", "is_active", "created_at", "version")
SELECT c."id", v.code, v.name, v.category, v.unit, 0, true, now(), 1
FROM (VALUES
  ('PACKMAT', 'Packaging material', 'Packaging', 'Per MT'),
  ('WARRISK', 'War risk surcharge', 'Risk', 'Per 20ft container'),
  ('MARINS', 'Marine insurance', 'Finance', 'Lumpsum'),
  ('DETENTION', 'Detention / Demurrage (port fine)', 'Port', 'Per shipment'),
  ('STORAGE', 'Storage / warehousing', 'Port', 'Per shipment'),
  ('DOCCHG', 'Documentation charges', 'Finance', 'Per shipment'),
  ('BANKCHG', 'Bank / LC charges', 'Finance', 'Lumpsum'),
  ('MISC', 'Miscellaneous', 'Other', 'Lumpsum')
) AS v(code, name, category, unit)
CROSS JOIN "companies" c
WHERE c."name" = 'Rmm Agro Exports' AND c."deleted_at" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "charge_heads" ch WHERE ch."company_id" = c."id" AND ch."code" = v.code AND ch."deleted_at" IS NULL);
