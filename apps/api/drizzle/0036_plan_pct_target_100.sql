-- The plan % is the most the plan may ship, as % of the PO (102 = up to 2% extra, the usual).
UPDATE "proforma_invoices" SET "plan_pct" = 102 WHERE "plan_pct" IN (98, 100);
