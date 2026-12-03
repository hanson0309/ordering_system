ALTER TABLE products ADD COLUMN kitchen_category text;
--> statement-breakpoint
ALTER TABLE order_items ADD COLUMN kitchen_category_snapshot text;
--> statement-breakpoint
ALTER TABLE order_items ADD COLUMN preparation_date_snapshot text;
--> statement-breakpoint
ALTER TABLE order_items ADD COLUMN preparation_period_snapshot text;
--> statement-breakpoint
CREATE INDEX order_items_tenant_preparation_date_idx ON order_items (tenant_id, preparation_date_snapshot);
