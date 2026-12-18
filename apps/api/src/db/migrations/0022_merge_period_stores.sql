CREATE TABLE branch_aliases (
  region_id text NOT NULL REFERENCES regions(id),
  slug text NOT NULL,
  branch_id text NOT NULL REFERENCES branches(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX branch_aliases_region_slug_unique ON branch_aliases(region_id, slug);

-- Preserve every existing UPM link before changing the visible store slugs.
INSERT INTO branch_aliases (region_id, slug, branch_id)
SELECT b.region_id, b.slug, COALESCE(am.id, b.id)
FROM branches b
JOIN regions r ON r.id = b.region_id
LEFT JOIN branches am ON b.slug LIKE '%-pm' AND am.region_id = b.region_id
  AND am.slug = substr(b.slug, 1, length(b.slug) - 3) || '-am'
WHERE r.slug = 'upm' AND (b.slug LIKE '%-am' OR b.slug LIKE '%-pm');

-- Historical orders keep their item/date/period snapshots and become visible
-- under the unified delivery point, including through old receipt links.
UPDATE orders SET branch_id = (
  SELECT a.branch_id FROM branch_aliases a JOIN branches b ON b.region_id = a.region_id AND b.slug = a.slug
  WHERE b.id = orders.branch_id
) WHERE branch_id IN (
  SELECT b.id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);

-- Transfer menu items that are not already present at the morning store.
-- Existing duplicates stay on the archived row for rollback and old IDs.
UPDATE products SET branch_id = (
  SELECT a.branch_id FROM branch_aliases a JOIN branches b ON b.region_id = a.region_id AND b.slug = a.slug
  WHERE b.id = products.branch_id
) WHERE branch_id IN (
  SELECT b.id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
) AND NOT EXISTS (
  SELECT 1 FROM products existing
  WHERE existing.branch_id = (
    SELECT a.branch_id FROM branch_aliases a JOIN branches b ON b.region_id = a.region_id AND b.slug = a.slug
    WHERE b.id = products.branch_id
  ) AND existing.name = products.name
    AND existing.service_period IS products.service_period
    AND existing.weekly_day IS products.weekly_day
    AND existing.service_date IS products.service_date
);

UPDATE categories SET branch_id = (
  SELECT a.branch_id FROM branch_aliases a JOIN branches b ON b.region_id = a.region_id AND b.slug = a.slug
  WHERE b.id = categories.branch_id
) WHERE branch_id IN (
  SELECT b.id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);

-- Delete the repeated afternoon menu only after moving its unique items.
DELETE FROM product_images WHERE product_id IN (
  SELECT p.id FROM products p JOIN branches b ON b.id = p.branch_id
  JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);
DELETE FROM scheduled_meal_prices WHERE product_id IN (
  SELECT p.id FROM products p JOIN branches b ON b.id = p.branch_id
  JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);
DELETE FROM products WHERE branch_id IN (
  SELECT b.id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);

UPDATE branches SET is_default = 1 WHERE id IN (
  SELECT a.branch_id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id AND b.is_default = 1
);
DELETE FROM branches WHERE id IN (
  SELECT b.id FROM branches b JOIN branch_aliases a ON a.region_id = b.region_id AND a.slug = b.slug
  WHERE a.branch_id <> b.id
);

UPDATE branches SET
  name = substr(name, 1, length(name) - 3),
  slug = substr(slug, 1, length(slug) - 3),
  delivery_period = NULL
WHERE id IN (SELECT branch_id FROM branch_aliases)
  AND (slug LIKE '%-am' OR slug LIKE '%-pm');
