-- Keep MAKE order-item references protected and inexpensive on cloud fallback.
CREATE INDEX IF NOT EXISTS idx_make_order_items_product_id
  ON public.make_order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_make_order_items_spec_id
  ON public.make_order_items(spec_id);
CREATE INDEX IF NOT EXISTS idx_make_order_items_size_id
  ON public.make_order_items(size_id);
CREATE INDEX IF NOT EXISTS idx_make_order_items_color_id
  ON public.make_order_items(color_id);

DO $$
DECLARE
  relation RECORD;
BEGIN
  FOR relation IN
    SELECT * FROM (VALUES
      ('make_order_items_product_id_fkey', 'product_id', 'make_products'),
      ('make_order_items_spec_id_fkey', 'spec_id', 'make_product_specifications'),
      ('make_order_items_size_id_fkey', 'size_id', 'make_product_sizes'),
      ('make_order_items_color_id_fkey', 'color_id', 'make_product_colors')
    ) AS refs(constraint_name, source_column, target_table)
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_constraint
      WHERE conrelid = 'public.make_order_items'::regclass
        AND conname = relation.constraint_name
    ) THEN
      EXECUTE format(
        'ALTER TABLE public.make_order_items ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE SET NULL NOT VALID',
        relation.constraint_name,
        relation.source_column,
        relation.target_table
      );
    END IF;

    EXECUTE format(
      'ALTER TABLE public.make_order_items VALIDATE CONSTRAINT %I',
      relation.constraint_name
    );
  END LOOP;
END;
$$;
