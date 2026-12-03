ALTER TABLE "packing_types" ADD COLUMN "bag_kg" numeric(10, 3);--> statement-breakpoint
ALTER TABLE "packing_types" ADD COLUMN "bag_tare_g" numeric(10, 1);--> statement-breakpoint
ALTER TABLE "packing_types" ADD COLUMN "bags_per_master" integer;--> statement-breakpoint
ALTER TABLE "packing_types" ADD COLUMN "master_bag_tare_g" numeric(10, 1);