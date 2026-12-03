-- Ejecutar UNA vez en Supabase (SQL Editor > New query > pegar > Run) ANTES de subir el servidor nuevo.
-- Agrega lo necesario para la gestión de productos, el registro de auditoría y los pedidos por usuario.
-- No borra ni cambia ningún dato existente.

-- Productos: se pueden desactivar sin borrarlos (los pedidos viejos conservan su propia copia del nombre y el precio).
ALTER TABLE productos ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true;

-- Auditoría: quién hizo cada cambio en la administración (roles, estados de pedidos, productos, exportaciones).
CREATE TABLE IF NOT EXISTS auditoria (
    id             SERIAL PRIMARY KEY,
    usuario_id     INT REFERENCES usuarios(id) ON DELETE SET NULL,
    usuario_nombre TEXT NOT NULL,
    accion         TEXT NOT NULL,
    detalle        TEXT,
    creado         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditoria_creado_idx ON auditoria (creado DESC);

-- "Mis pedidos" y los filtros de ventas buscan por usuario y por fecha.
CREATE INDEX IF NOT EXISTS pedidos_usuario_idx ON pedidos (usuario_id, creado DESC);
CREATE INDEX IF NOT EXISTS pedidos_creado_idx  ON pedidos (creado DESC);
