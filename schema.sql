-- TecnoBasurin - esquema PostgreSQL
-- Ejecutar una sola vez (en Supabase: SQL Editor > New query > pegar > Run)

CREATE TABLE IF NOT EXISTS usuarios (
    id            SERIAL PRIMARY KEY,
    nombre        TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,              -- nunca la contraseña en texto plano
    rol           TEXT NOT NULL DEFAULT 'usuario' CHECK (rol IN ('usuario','admin')),
    avatar        TEXT NOT NULL DEFAULT 'hoja',   -- foto de perfil predeterminada (ver AVATARES en server.js)
    creado        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recuperaciones (
    id          SERIAL PRIMARY KEY,
    usuario_id  INT REFERENCES usuarios(id) ON DELETE CASCADE,
    email       TEXT NOT NULL,
    token_hash  TEXT NOT NULL,
    expira      TIMESTAMPTZ NOT NULL,
    usado       BOOLEAN NOT NULL DEFAULT false,
    creado      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS contactos (
    id       SERIAL PRIMARY KEY,
    nombre   TEXT NOT NULL,
    email    TEXT NOT NULL,
    tema     TEXT,
    mensaje  TEXT NOT NULL,
    creado   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS productos (
    id      SERIAL PRIMARY KEY,
    nombre  TEXT NOT NULL UNIQUE,
    precio  NUMERIC(12,2) NOT NULL,
    activo  BOOLEAN NOT NULL DEFAULT true     -- desactivado = no se puede comprar (los pedidos viejos no cambian)
);

CREATE TABLE IF NOT EXISTS pedidos (
    id         TEXT PRIMARY KEY,              -- ej: TB-9F3A21C0
    usuario_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
    nombre     TEXT NOT NULL,
    documento  TEXT NOT NULL,
    telefono   TEXT NOT NULL,
    email      TEXT NOT NULL,
    calle      TEXT NOT NULL,
    depto      TEXT,
    localidad  TEXT,
    provincia  TEXT NOT NULL,
    cp         TEXT NOT NULL,
    total      NUMERIC(12,2) NOT NULL,
    estado     TEXT NOT NULL DEFAULT 'reservado',
    pago_id     TEXT,                         -- id del pago en Mercado Pago
    pago_estado TEXT,                         -- approved, pending, in_process, rejected...
    creado     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pedido_items (
    id         SERIAL PRIMARY KEY,
    pedido_id  TEXT NOT NULL REFERENCES pedidos(id) ON DELETE CASCADE,
    nombre     TEXT NOT NULL,
    precio     NUMERIC(12,2) NOT NULL,
    cantidad   INT NOT NULL CHECK (cantidad > 0)
);

CREATE TABLE IF NOT EXISTS panel_estado (
    usuario_id  INT PRIMARY KEY REFERENCES usuarios(id) ON DELETE CASCADE,
    estado      JSONB NOT NULL,
    actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Registro de quién hizo cada cambio en la administración.
CREATE TABLE IF NOT EXISTS auditoria (
    id             SERIAL PRIMARY KEY,
    usuario_id     INT REFERENCES usuarios(id) ON DELETE SET NULL,
    usuario_nombre TEXT NOT NULL,
    accion         TEXT NOT NULL,
    detalle        TEXT,
    creado         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditoria_creado_idx ON auditoria (creado DESC);
CREATE INDEX IF NOT EXISTS pedidos_usuario_idx ON pedidos (usuario_id, creado DESC);
CREATE INDEX IF NOT EXISTS pedidos_creado_idx  ON pedidos (creado DESC);

-- El servidor cobra el precio de ESTA tabla (se puede cambiar desde Administración > Productos):
INSERT INTO productos (nombre, precio)
VALUES ('Contenedor Automatizado TecnoBasurin V1', 410000)
ON CONFLICT (nombre) DO NOTHING;
