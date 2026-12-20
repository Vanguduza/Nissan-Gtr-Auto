-- Rename WH2 from 'Warehouse 2 (Remote)' to 'Warehouse' across all platforms.
UPDATE public.warehouses
SET name = 'Warehouse',
    collection_point = 'Warehouse collection point'
WHERE code = 'WH2';

COMMENT ON COLUMN public.warehouses.role_code IS
  'WH1 = Shop Stock (store warehouse); WH2 = Warehouse (independent collection point); set by ops.';
