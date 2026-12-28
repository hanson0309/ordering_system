WITH catalog AS (
  SELECT p.*,
    (SELECT json_group_array(json_array(fullkey, type, atom))
     FROM (SELECT fullkey, type, atom FROM json_tree(p.addon_config)
           WHERE key IS NOT 'id' ORDER BY fullkey)) AS semantic_addons,
    EXISTS(SELECT 1 FROM scheduled_meal_prices s WHERE s.product_id = p.id)
      OR EXISTS(SELECT 1 FROM product_images i WHERE i.product_id = p.id) AS has_references
  FROM products p WHERE p.region_id IS NOT NULL
), ranked AS (
  SELECT id, has_references,
    ROW_NUMBER() OVER (
      PARTITION BY tenant_id, region_id, name, price_sen, category_id, image_url,
        semantic_addons, kitchen_category, is_public, is_available, service_date,
        service_period, order_cutoff_at, weekly_day, weekly_cutoff_time
      ORDER BY has_references DESC, id
    ) AS position
  FROM catalog
)
UPDATE products SET region_id = NULL
WHERE id IN (SELECT id FROM ranked WHERE position > 1 AND has_references = 0);
--> statement-breakpoint
-- The older Tuesday copy lacks the drink kitchen category; retain its complete peer.
UPDATE products SET region_id = NULL
WHERE id = 'prod_04d3c171-a7d2-4583-b314-3423136cb891'
  AND region_id IS NOT NULL
  AND name = 'Tuesday Lunch Bento'
  AND NOT EXISTS (SELECT 1 FROM scheduled_meal_prices s WHERE s.product_id = products.id)
  AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = products.id)
  AND EXISTS (
    SELECT 1 FROM products complete
    WHERE complete.id = 'prod_4f4db1c1-db42-4c21-94dc-e013a4b02edb'
      AND complete.tenant_id = products.tenant_id
      AND complete.region_id = products.region_id
      AND complete.name = products.name
      AND complete.price_sen = products.price_sen
      AND complete.service_period = products.service_period
      AND complete.weekly_day = products.weekly_day
      AND complete.weekly_cutoff_time = products.weekly_cutoff_time
  );
