-- The plan % is now the target (100 = the PO quantity); the plan moves within the LC tolerance.
UPDATE "proforma_invoices" SET "plan_pct" = 100 WHERE "plan_pct" = 98;
