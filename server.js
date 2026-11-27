require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { enviarReserva, enviarBienvenida, enviarRecuperacion, enviarContrasenaCambiada, enviarContacto, enviarEstadoPedido, enviarPagoAprobado } = require('./mailer');
const mercadopago = require('./mercadopago');

const { DATABASE_URL, JWT_SECRET, DB_SSL, PORT = 3000 } = process.env;
if (!DATABASE_URL || !JWT_SECRET) {
    console.error('Falta DATABASE_URL o JWT_SECRET en el archivo .env (mirá .env.example).');
    process.exit(1);
}

// Dirección pública del sitio, usada en los enlaces de los mails. NO se arma con el encabezado Host de la petición
// (podría falsificarse y mandar enlaces de recuperación a otro sitio). Definí SITE_URL en producción.
const sitio = () => (process.env.SITE_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : `http://localhost:${PORT}`)
).replace(/\/+$/, '');

const pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: DB_SSL === 'true' ? { rejectUnauthorized: false } : false
});

const app = express();
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- helpers ----------
const wrap = fn => (req, res) => fn(req, res).catch(err => {
    console.error(err);
    res.status(500).json({ error: 'Error interno del servidor.' });
});
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const emailOk = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

function auth(required) {
    return (req, res, next) => {
        const h = req.headers.authorization || '';
        const token = h.startsWith('Bearer ') ? h.slice(7) : null;
        if (token) {
            try { req.user = jwt.verify(token, JWT_SECRET); } catch (e) { /* token inválido */ }
        }
        if (required && !req.user) return res.status(401).json({ error: 'Tu sesión expiró. Volvé a iniciar sesión.' });
        next();
    };
}

// Solo administradores. El rol se consulta en la base en CADA pedido (no se confía en el token ni en el navegador),
// así que quitarle el rol a alguien tiene efecto inmediato.
function requireAdmin(req, res, next) {
    auth(true)(req, res, async () => {
        try {
            const { rows } = await pool.query('SELECT rol FROM usuarios WHERE id = $1', [req.user.id]);
            if (!rows[0] || rows[0].rol !== 'admin') return res.status(403).json({ error: 'No tenés permiso para esta sección.' });
            next();
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'Error interno del servidor.' });
        }
    });
}

// ---------- registro / login ----------
app.post('/api/registro', wrap(async (req, res) => {
    const nombre = str(req.body.nombre, 100);
    const email = str(req.body.email, 150).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!nombre || !emailOk(email)) return res.status(400).json({ error: 'Nombre o correo inválido.' });
    if (password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
    const hash = await bcrypt.hash(password, 10);
    try {
        await pool.query('INSERT INTO usuarios (nombre, email, password_hash) VALUES ($1,$2,$3)', [nombre, email, hash]);
    } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'Ese correo ya está registrado.' });
        throw e;
    }
    await enviarBienvenida({ nombre, email, sitio: sitio() });
    res.status(201).json({ ok: true });
}));

app.post('/api/login', wrap(async (req, res) => {
    const email = str(req.body.email, 150).toLowerCase();
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const { rows } = await pool.query('SELECT id, nombre, email, rol, avatar, password_hash FROM usuarios WHERE email = $1', [email]);
    const u = rows[0];
    if (!u || !(await bcrypt.compare(password, u.password_hash))) {
        return res.status(401).json({ error: 'Email o contraseña incorrectos.' });
    }
    const token = jwt.sign({ id: u.id, nombre: u.nombre }, JWT_SECRET, { expiresIn: '8h' });
    res.json({ token, nombre: u.nombre, email: u.email, rol: u.rol, avatar: avatarOk(u.avatar) });
}));

// ---------- recuperar contraseña ----------
// Guarda la solicitud con un token de un solo uso (hasheado) y manda el enlace por mail.
// La respuesta es siempre la misma, exista o no el correo (así no se puede averiguar quién tiene cuenta).
app.post('/api/recuperar', wrap(async (req, res) => {
    const email = str(req.body.email, 150).toLowerCase();
    if (!emailOk(email)) return res.status(400).json({ error: 'Correo inválido.' });
    // Anti-abuso: un pedido por minuto por correo (cuida tu cuota de mails y evita spamear a terceros).
    const reciente = await pool.query(
        `SELECT 1 FROM recuperaciones WHERE email = $1 AND creado > now() - interval '1 minute' LIMIT 1`, [email]);
    if (!reciente.rowCount) {
        const { rows } = await pool.query('SELECT id, nombre FROM usuarios WHERE email = $1', [email]);
        const token = crypto.randomBytes(32).toString('hex');
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        if (rows[0]) await pool.query('UPDATE recuperaciones SET usado = true WHERE usuario_id = $1 AND usado = false', [rows[0].id]);
        await pool.query(
            `INSERT INTO recuperaciones (usuario_id, email, token_hash, expira)
             VALUES ($1,$2,$3, now() + interval '1 hour')`,
            [rows[0] ? rows[0].id : null, email, tokenHash]
        );
        if (rows[0]) {
            await enviarRecuperacion({ nombre: rows[0].nombre, email, enlace: `${sitio()}/restablecer.html?token=${token}` });
        }
    }
    res.json({ ok: true });
}));

// Cambia la contraseña usando el token del mail. El token se consume (un solo uso) dentro de una transacción.
app.post('/api/restablecer', wrap(async (req, res) => {
    const token = str(req.body.token, 200);
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    if (!/^[0-9a-f]{64}$/.test(token)) return res.status(400).json({ error: 'El enlace es inválido o venció. Pedí uno nuevo.' });
    if (password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres.' });
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const hash = await bcrypt.hash(password, 10);

    const client = await pool.connect();
    let usuario;
    try {
        await client.query('BEGIN');
        const t = await client.query(
            `UPDATE recuperaciones SET usado = true
             WHERE token_hash = $1 AND usado = false AND expira > now() AND usuario_id IS NOT NULL
             RETURNING usuario_id`, [tokenHash]);
        if (!t.rowCount) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'El enlace es inválido o venció. Pedí uno nuevo.' });
        }
        const u = await client.query('UPDATE usuarios SET password_hash = $1 WHERE id = $2 RETURNING nombre, email', [hash, t.rows[0].usuario_id]);
        await client.query('UPDATE recuperaciones SET usado = true WHERE usuario_id = $1 AND usado = false', [t.rows[0].usuario_id]);
        await client.query('COMMIT');
        usuario = u.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
    await enviarContrasenaCambiada({ nombre: usuario.nombre, email: usuario.email, sitio: sitio() });
    res.json({ ok: true });
}));

// ---------- contacto ----------
app.post('/api/contacto', wrap(async (req, res) => {
    const nombre = str(req.body.nombre, 100);
    const email = str(req.body.email, 150);
    const tema = str(req.body.tema, 150);
    const mensaje = str(req.body.mensaje, 2000);
    if (!nombre || !emailOk(email) || !mensaje) return res.status(400).json({ error: 'Completá nombre, email y mensaje.' });
    const reciente = await pool.query(
        `SELECT 1 FROM contactos WHERE email = $1 AND creado > now() - interval '1 minute' LIMIT 1`, [email]);
    if (reciente.rowCount) return res.status(429).json({ error: 'Ya recibimos tu mensaje. Esperá un minuto antes de enviar otro.' });
    await pool.query('INSERT INTO contactos (nombre, email, tema, mensaje) VALUES ($1,$2,$3,$4)', [nombre, email, tema, mensaje]);
    await enviarContacto({ nombre, email, tema, mensaje });
    res.status(201).json({ ok: true });
}));

// ---------- pedidos (checkout) ----------
// El precio y el total los calcula el servidor: nunca se confía en lo que manda el navegador.
// Los datos de tarjeta NO se reciben ni se guardan.
app.post('/api/pedidos', auth(false), wrap(async (req, res) => {
    const s = req.body.solicitante || {};
    const e = req.body.entrega || {};
    const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 20) : [];
    const datos = {
        nombre: str(s.nombre, 100), documento: str(s.documento, 30), telefono: str(s.telefono, 30), email: str(s.email, 150),
        calle: str(e.calle, 150), depto: str(e.depto, 30), localidad: str(e.localidad, 100), provincia: str(e.provincia, 60), cp: str(e.cp, 10)
    };
    if (!datos.nombre || !datos.documento || !datos.telefono || !emailOk(datos.email) || !datos.calle || !datos.provincia || !datos.cp) {
        return res.status(400).json({ error: 'Faltan datos obligatorios del pedido.' });
    }
    if (!items.length) return res.status(400).json({ error: 'El carrito está vacío.' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        let total = 0;
        const lineas = [];
        for (const it of items) {
            const cantidad = parseInt(it.cantidad, 10);
            if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 100) throw Object.assign(new Error('Cantidad inválida.'), { status: 400 });
            const p = await client.query('SELECT nombre, precio FROM productos WHERE nombre = $1', [str(it.nombre, 150)]);
            if (!p.rows[0]) throw Object.assign(new Error('Producto inexistente.'), { status: 400 });
            const precio = Number(p.rows[0].precio);
            total += precio * cantidad;
            lineas.push({ nombre: p.rows[0].nombre, precio, cantidad });
        }
        const id = 'TB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
        await client.query(
            `INSERT INTO pedidos (id, usuario_id, nombre, documento, telefono, email, calle, depto, localidad, provincia, cp, total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [id, req.user ? req.user.id : null, datos.nombre, datos.documento, datos.telefono, datos.email,
             datos.calle, datos.depto, datos.localidad, datos.provincia, datos.cp, total]
        );
        for (const l of lineas) {
            await client.query('INSERT INTO pedido_items (pedido_id, nombre, precio, cantidad) VALUES ($1,$2,$3,$4)', [id, l.nombre, l.precio, l.cantidad]);
        }
        await client.query('COMMIT');
        // Mail de confirmación. En Vercel (serverless) hay que ESPERAR el envío antes de responder:
        // si se responde antes, la función puede congelarse y el mail no sale. Si falla, el pedido igual queda guardado.
        try { await enviarReserva({ id, total, datos, lineas, sitio: sitio() }); }
        catch (err) { console.error('Error enviando mail de reserva:', err); }
        res.status(201).json({ id, total });
    } catch (err) {
        await client.query('ROLLBACK');
        if (err.status) return res.status(err.status).json({ error: err.message });
        throw err;
    } finally {
        client.release();
    }
}));

// ---------- direcciones: Georef Argentina (API oficial y gratuita) ----------
// Se consulta desde el servidor (y no desde el navegador) para controlar los parámetros y poder cachear la respuesta.
const GEOREF = 'https://apis.datos.gob.ar/georef/api/v2.0';
async function georef(ruta) {
    const r = await fetch(GEOREF + ruta, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('Georef respondió ' + r.status);
    return r.json();
}

app.get('/api/georef/provincias', wrap(async (req, res) => {
    const d = await georef('/provincias?campos=id,nombre&orden=nombre&max=30');
    res.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    res.json({ provincias: d.provincias.map(p => ({ id: p.id, nombre: p.nombre })) });
}));

app.get('/api/georef/localidades', wrap(async (req, res) => {
    const prov = String(req.query.provincia || '');
    if (!/^\d{2}$/.test(prov)) return res.status(400).json({ error: 'Provincia inválida.' });
    const nombres = new Set();
    let inicio = 0;
    for (let i = 0; i < 4; i++) { // hasta 4 páginas de 5000 (alcanza para cualquier provincia)
        const d = await georef(`/localidades?provincia=${prov}&campos=nombre&orden=nombre&max=5000&inicio=${inicio}`);
        d.localidades.forEach(l => nombres.add(l.nombre));
        inicio += d.cantidad;
        if (!d.cantidad || inicio >= d.total) break;
    }
    res.set('Cache-Control', 'public, max-age=86400, s-maxage=86400');
    res.json({ localidades: [...nombres].sort((a, b) => a.localeCompare(b, 'es')) });
}));

// ---------- pagos: Mercado Pago (Checkout Pro) ----------
const ID_PEDIDO = /^TB-[0-9A-F]{8}$/;

// Crea el link de pago de un pedido ya registrado. Devuelve { url }.
app.post('/api/pagos/preferencia', wrap(async (req, res) => {
    if (!mercadopago.configurado()) return res.status(503).json({ error: 'El pago online no está disponible en este momento.' });
    const pedidoId = str(req.body.pedido_id, 30);
    if (!ID_PEDIDO.test(pedidoId)) return res.status(400).json({ error: 'Pedido inválido.' });
    const p = await pool.query('SELECT estado, pago_estado FROM pedidos WHERE id = $1', [pedidoId]);
    if (!p.rows[0]) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (p.rows[0].pago_estado === 'approved') return res.status(409).json({ error: 'Este pedido ya está pagado.' });
    if (p.rows[0].estado === 'cancelado') return res.status(400).json({ error: 'Este pedido fue cancelado.' });
    const items = await pool.query('SELECT nombre, precio, cantidad FROM pedido_items WHERE pedido_id = $1', [pedidoId]);
    const url = await mercadopago.crearPreferencia({ pedidoId, items: items.rows, sitio: sitio() });
    res.json({ url });
}));

// Consulta el pago a Mercado Pago y actualiza el pedido. Es idempotente: se puede llamar varias veces sin duplicar nada.
async function aplicarPago(paymentId) {
    const pago = await mercadopago.obtenerPago(paymentId);
    const pedidoId = str(pago.external_reference, 64);
    if (!ID_PEDIDO.test(pedidoId)) return null;
    const cur = await pool.query('SELECT id, nombre, email, total FROM pedidos WHERE id = $1', [pedidoId]);
    const ped = cur.rows[0];
    if (!ped) return null;
    const aprobado = pago.status === 'approved';
    // El importe pagado tiene que coincidir con el total del pedido (que sale de la base, no del navegador).
    if (aprobado && Math.abs(Number(pago.transaction_amount) - Number(ped.total)) > 0.01) {
        console.error('Importe distinto al del pedido', pedidoId, pago.transaction_amount, ped.total);
        return { pedido: pedidoId, pago: 'monto_invalido' };
    }
    const r = await pool.query(
        `UPDATE pedidos
         SET pago_id = $1, pago_estado = $2,
             estado = CASE WHEN $3::boolean AND estado = 'reservado' THEN 'confirmado' ELSE estado END
         WHERE id = $4 AND pago_estado IS DISTINCT FROM 'approved'
         RETURNING id`,
        [String(paymentId), String(pago.status), aprobado, pedidoId]);
    if (aprobado && r.rowCount) { // rowCount 0 = ya estaba aprobado: no se manda el mail dos veces
        await enviarPagoAprobado({ id: ped.id, nombre: ped.nombre, email: ped.email, total: ped.total });
    }
    return { pedido: pedidoId, pago: aprobado && !r.rowCount ? 'approved' : String(pago.status) };
}

// Al volver de Mercado Pago, la página de resultado confirma el pago contra Mercado Pago (no confía en la URL).
app.post('/api/pagos/confirmar', wrap(async (req, res) => {
    if (!mercadopago.configurado()) return res.status(503).json({ error: 'El pago online no está disponible en este momento.' });
    const id = str(String(req.body.payment_id ?? ''), 20);
    if (!/^\d{1,20}$/.test(id)) return res.status(400).json({ error: 'Pago inválido.' });
    const r = await aplicarPago(id);
    if (!r) return res.status(404).json({ error: 'No encontramos un pedido para ese pago.' });
    res.json(r);
}));

// Aviso automático de Mercado Pago (webhook). Se vuelve a consultar el pago a Mercado Pago antes de usarlo.
app.post('/api/pagos/webhook', wrap(async (req, res) => {
    const tipo = req.body.type || req.query.type || req.query.topic;
    const id = (req.body.data && req.body.data.id) || req.query['data.id'] || req.query.id;
    if (tipo === 'payment' && mercadopago.configurado() && /^\d{1,20}$/.test(String(id))) {
        await aplicarPago(String(id));
    }
    res.sendStatus(200);
}));

// ---------- panel (estado del dispositivo por usuario) ----------
app.get('/api/panel', auth(true), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT estado FROM panel_estado WHERE usuario_id = $1', [req.user.id]);
    res.json({ estado: rows[0] ? rows[0].estado : null });
}));

app.put('/api/panel', auth(true), wrap(async (req, res) => {
    const estado = req.body.estado;
    if (!estado || typeof estado !== 'object' || Array.isArray(estado)) return res.status(400).json({ error: 'Estado inválido.' });
    await pool.query(
        `INSERT INTO panel_estado (usuario_id, estado) VALUES ($1,$2)
         ON CONFLICT (usuario_id) DO UPDATE SET estado = EXCLUDED.estado, actualizado = now()`,
        [req.user.id, JSON.stringify(estado)]
    );
    res.json({ ok: true });
}));

// ---------- perfil (avatar predeterminado) y comunidad ----------
// Los avatares son imágenes fijas en public/Imagen/avatares/<id>.svg: nadie sube archivos.
const AVATARES = ['hoja', 'pila', 'chip', 'rayo', 'planeta', 'robot', 'contenedor', 'monitor'];
const avatarOk = a => (AVATARES.includes(a) ? a : AVATARES[0]);
// En la comunidad se muestra solo "Nombre I." (nunca el correo ni el apellido completo).
const nombreCorto = n => { const p = String(n).trim().split(/\s+/); return p[0] + (p[1] ? ' ' + p[1][0].toUpperCase() + '.' : ''); };
// El estado del panel lo guarda cada usuario desde el navegador: se valida antes de usarlo en el ranking.
const numSeguro = (v, max) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };

app.put('/api/perfil/avatar', auth(true), wrap(async (req, res) => {
    const avatar = req.body.avatar;
    if (!AVATARES.includes(avatar)) return res.status(400).json({ error: 'Avatar inválido.' });
    await pool.query('UPDATE usuarios SET avatar = $1 WHERE id = $2', [avatar, req.user.id]);
    res.json({ ok: true, avatar });
}));

app.get('/api/comunidad', auth(true), wrap(async (req, res) => {
    const { rows } = await pool.query(
        `SELECT u.id, u.nombre, u.avatar, u.creado, p.estado->'total' AS total, p.estado->'kg' AS kg
         FROM usuarios u LEFT JOIN panel_estado p ON p.usuario_id = u.id`);
    const miembros = rows.map(r => ({
        id: r.id, nombre: nombreCorto(r.nombre), avatar: avatarOk(r.avatar), creado: r.creado,
        residuos: Math.floor(numSeguro(r.total, 1e6)), kg: Math.round(numSeguro(r.kg, 1e6) * 100) / 100
    }));
    const publico = ({ id, creado, ...m }) => ({ ...m, soyYo: id === req.user.id }); // nunca se envía el id de otras personas
    const ranking = [...miembros].sort((a, b) => b.kg - a.kg || b.residuos - a.residuos || a.id - b.id)
        .map((m, i) => ({ posicion: i + 1, ...m }));
    const yo = ranking.find(m => m.id === req.user.id);
    res.json({
        miembros: miembros.length,
        totales: {
            residuos: miembros.reduce((t, m) => t + m.residuos, 0),
            kg: Math.round(miembros.reduce((t, m) => t + m.kg, 0) * 100) / 100
        },
        ranking: ranking.slice(0, 10).map(publico),
        miPosicion: yo ? yo.posicion : null,
        nuevos: [...miembros].sort((a, b) => new Date(b.creado) - new Date(a.creado)).slice(0, 6)
            .map(m => { const { posicion, residuos, kg, ...resto } = publico(m); return resto; })
    });
}));

// ---------- administración (solo rol admin) ----------
const ESTADOS_PEDIDO = ['reservado', 'confirmado', 'enviado', 'entregado', 'cancelado'];

// Devuelve el rol actual desde la base (el frontend lo usa para decidir si muestra el menú).
app.get('/api/me', auth(true), wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT nombre, email, rol, avatar FROM usuarios WHERE id = $1', [req.user.id]);
    if (!rows[0]) return res.status(401).json({ error: 'Tu sesión expiró. Volvé a iniciar sesión.' });
    res.json({ ...rows[0], avatar: avatarOk(rows[0].avatar) });
}));

app.get('/api/admin/usuarios', requireAdmin, wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id, nombre, email, rol, creado FROM usuarios ORDER BY creado DESC');
    res.json({ usuarios: rows, yo: req.user.id });
}));

app.put('/api/admin/usuarios/:id/rol', requireAdmin, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const rol = req.body.rol;
    if (!Number.isInteger(id) || !['usuario', 'admin'].includes(rol)) return res.status(400).json({ error: 'Datos inválidos.' });
    // Un admin no puede quitarse el rol a sí mismo: así siempre queda al menos uno.
    if (id === req.user.id && rol !== 'admin') return res.status(400).json({ error: 'No podés quitarte el rol de administrador a vos mismo.' });
    const r = await pool.query('UPDATE usuarios SET rol = $1 WHERE id = $2', [rol, id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Usuario no encontrado.' });
    res.json({ ok: true });
}));

app.get('/api/admin/ventas', requireAdmin, wrap(async (req, res) => {
    const resumen = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE estado <> 'cancelado')::int AS cantidad,
                COALESCE(SUM(total) FILTER (WHERE estado <> 'cancelado'), 0) AS total
         FROM pedidos`);
    const { rows } = await pool.query(
        `SELECT p.id, p.nombre, p.email, p.telefono, p.calle, p.localidad, p.provincia, p.cp, p.total, p.estado, p.pago_estado, p.creado,
                COALESCE(json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad, 'precio', i.precio))
                         FILTER (WHERE i.id IS NOT NULL), '[]') AS items
         FROM pedidos p LEFT JOIN pedido_items i ON i.pedido_id = p.id
         GROUP BY p.id ORDER BY p.creado DESC LIMIT 200`);
    res.json({ resumen: resumen.rows[0], pedidos: rows, estados: ESTADOS_PEDIDO });
}));

app.put('/api/admin/pedidos/:id/estado', requireAdmin, wrap(async (req, res) => {
    const estado = req.body.estado;
    if (!ESTADOS_PEDIDO.includes(estado)) return res.status(400).json({ error: 'Estado inválido.' });
    const r = await pool.query(
        `UPDATE pedidos p SET estado = $1
         FROM (SELECT id, estado AS anterior FROM pedidos WHERE id = $2) o
         WHERE p.id = o.id
         RETURNING p.id, p.nombre, p.email, o.anterior`, [estado, str(req.params.id, 30)]);
    if (!r.rowCount) return res.status(404).json({ error: 'Pedido no encontrado.' });
    if (r.rows[0].anterior !== estado) { // solo avisa si el estado realmente cambió
        await enviarEstadoPedido({ id: r.rows[0].id, nombre: r.rows[0].nombre, email: r.rows[0].email, estado });
    }
    res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada.' }));

if (require.main === module) {
    app.listen(PORT, () => console.log(`TecnoBasurin en http://localhost:${PORT}`));
}
module.exports = app;
