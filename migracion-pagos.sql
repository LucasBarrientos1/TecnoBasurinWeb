-- Ejecutar UNA vez en Supabase (SQL Editor > New query > pegar > Run) ANTES de subir el servidor nuevo.
-- Agrega a pedidos: la localidad de entrega (Georef) y los datos del pago de Mercado Pago.
-- No borra ni cambia ningún dato existente.
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS localidad   TEXT;
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pago_id     TEXT;   -- id del pago en Mercado Pago
ALTER TABLE pedidos ADD COLUMN IF NOT EXISTS pago_estado TEXT;   -- approved, pending, in_process, rejected, etc.
