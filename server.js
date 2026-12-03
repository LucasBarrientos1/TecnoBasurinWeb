require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { enviarReserva, enviarBienvenida, enviarRecuperacion, enviarContrasenaCambiada, enviarContacto, enviarEstadoPedido, enviarPagoAprobado } = require('./mailer');
const mercadopago = require('./mercadopago');
// Mismas reglas de validación que usa el formulario de reserva en el navegador (un solo archivo para ambos lados).
const { validarPedido } = require('./public/js/validaciones');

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
            const { rows } = await pool.query('SELECT rol, nombre FROM usuarios WHERE id = $1', [req.user.id]);
            if (!rows[0] || rows[0].rol !== 'admin') return res.status(403).json({ error: 'No tenés permiso para esta sección.' });
            req.adminNombre = rows[0].nombre;
            next();
        } catch (err) {
            console.error(err);
            res.status(500).json({ error: 'Error interno del servidor.' });
        }
    });
}

// Registro de auditoría: guarda quién hizo cada cambio en la administración. Si falla, no corta la operación.
async function auditar(req, accion, detalle) {
    try {
        await pool.query('INSERT INTO auditoria (usuario_id, usuario_nombre, accion, detalle) VALUES ($1,$2,$3,$4)',
            [req.user.id, req.adminNombre || req.user.nombre || '', accion, String(detalle || '').slice(0, 500)]);
    } catch (err) { console.error('No se pudo registrar la auditoría:', err); }
}

// Paginación común: ?page=1&limit=20 (máximo 100 por página).
function pagina(q, porDefecto = 20) {
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || porDefecto, 1), 100);
    const page = Math.max(parseInt(q.page, 10) || 1, 1);
    return { limit, page, offset: (page - 1) * limit };
}
const infoPagina = (page, limit, total) => ({ page, limit, total, paginas: Math.max(Math.ceil(total / limit), 1) });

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
    // Se revisan de nuevo todos los campos (DNI/CUIT, teléfono, código postal, etc.) aunque el navegador ya los haya validado:
    // la API se puede llamar sin pasar por el formulario. Los valores quedan normalizados (ej: CUIT con guiones, teléfono con 10 dígitos).
    const v = validarPedido({
        nombre: str(s.nombre, 100), documento: str(s.documento, 30), telefono: str(s.telefono, 30), email: str(s.email, 150),
        calle: str(e.calle, 150), depto: str(e.depto, 30), localidad: str(e.localidad, 100), provincia: str(e.provincia, 60), cp: str(e.cp, 10)
    });
    if (!v.ok) {
        const [campo, mensaje] = Object.entries(v.errores)[0];
        return res.status(400).json({ error: mensaje, campo, errores: v.errores });
    }
    const datos = v.valores;
    if (!items.length) return res.status(400).json({ error: 'El carrito está vacío.' });

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        let total = 0;
        const lineas = [];
        for (const it of items) {
            const cantidad = parseInt(it.cantidad, 10);
            if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 100) throw Object.assign(new Error('Cantidad inválida.'), { status: 400 });
            const p = await client.query('SELECT nombre, precio FROM productos WHERE nombre = $1 AND activo', [str(it.nombre, 150)]);
            if (!p.rows[0]) throw Object.assign(new Error('Ese producto ya no está disponible.'), { status: 400 });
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
    const r = await pool.query(
        `UPDATE usuarios u SET rol = $1
         FROM (SELECT id, rol AS anterior FROM usuarios WHERE id = $2) o
         WHERE u.id = o.id
         RETURNING u.nombre, o.anterior`, [rol, id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Usuario no encontrado.' });
    if (r.rows[0].anterior !== rol) await auditar(req, 'usuario.rol', `${r.rows[0].nombre} (#${id}): ${r.rows[0].anterior} → ${rol}`);
    res.json({ ok: true });
}));

// Filtros de la lista de ventas: ?estado=&q=&desde=YYYY-MM-DD&hasta=YYYY-MM-DD (las fechas se toman en hora argentina).
const fechaOk = f => /^\d{4}-\d{2}-\d{2}$/.test(f) && !Number.isNaN(Date.parse(f));
const DIA_ARG = "(p.creado AT TIME ZONE 'America/Argentina/Buenos_Aires')::date";
function filtrosVentas(q) {
    const where = [];
    const params = [];
    const estado = str(q.estado, 20);
    if (estado) {
        if (!ESTADOS_PEDIDO.includes(estado)) return { error: 'Estado inválido.' };
        params.push(estado); where.push(`p.estado = $${params.length}`);
    }
    const texto = str(q.q, 100);
    if (texto) {
        params.push('%' + texto.replace(/[\\%_]/g, '\\$&') + '%');
        const n = params.length;
        where.push(`(p.id ILIKE $${n} OR p.nombre ILIKE $${n} OR p.email ILIKE $${n})`);
    }
    const desde = str(q.desde, 10);
    if (desde) {
        if (!fechaOk(desde)) return { error: 'La fecha "desde" es inválida.' };
        params.push(desde); where.push(`${DIA_ARG} >= $${params.length}::date`);
    }
    const hasta = str(q.hasta, 10);
    if (hasta) {
        if (!fechaOk(hasta)) return { error: 'La fecha "hasta" es inválida.' };
        params.push(hasta); where.push(`${DIA_ARG} <= $${params.length}::date`);
    }
    return { where: where.length ? 'WHERE ' + where.join(' AND ') : '', params, desde, hasta, estado, texto };
}

app.get('/api/admin/ventas', requireAdmin, wrap(async (req, res) => {
    const f = filtrosVentas(req.query);
    if (f.error) return res.status(400).json({ error: f.error });
    const { limit, page, offset } = pagina(req.query);
    const resumen = await pool.query(
        `SELECT COUNT(*) FILTER (WHERE estado <> 'cancelado')::int AS cantidad,
                COALESCE(SUM(total) FILTER (WHERE estado <> 'cancelado'), 0) AS total
         FROM pedidos`);
    const filtrado = await pool.query(
        `SELECT COUNT(*)::int AS cantidad, COALESCE(SUM(p.total) FILTER (WHERE p.estado <> 'cancelado'), 0) AS total
         FROM pedidos p ${f.where}`, f.params);
    const { rows } = await pool.query(
        `SELECT p.id, p.nombre, p.email, p.telefono, p.calle, p.localidad, p.provincia, p.cp, p.total, p.estado, p.pago_estado, p.creado,
                COALESCE((SELECT json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad, 'precio', i.precio) ORDER BY i.id)
                          FROM pedido_items i WHERE i.pedido_id = p.id), '[]') AS items
         FROM pedidos p ${f.where}
         ORDER BY p.creado DESC LIMIT $${f.params.length + 1} OFFSET $${f.params.length + 2}`,
        [...f.params, limit, offset]);
    res.json({
        resumen: resumen.rows[0], filtrado: filtrado.rows[0], pedidos: rows, estados: ESTADOS_PEDIDO,
        pagina: infoPagina(page, limit, filtrado.rows[0].cantidad)
    });
}));

// Exporta a CSV (para Excel) los pedidos que coinciden con los mismos filtros. Máximo 5000 filas.
// Las celdas que empiezan con = + - @ se neutralizan para que Excel no las ejecute como fórmulas.
const csvCelda = v => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
    return '"' + t.replace(/"/g, '""') + '"';
};
app.get('/api/admin/ventas.csv', requireAdmin, wrap(async (req, res) => {
    const f = filtrosVentas(req.query);
    if (f.error) return res.status(400).json({ error: f.error });
    const { rows } = await pool.query(
        `SELECT p.id, p.creado, p.nombre, p.email, p.telefono, p.calle, p.depto, p.localidad, p.provincia, p.cp,
                p.total, p.estado, p.pago_estado,
                COALESCE((SELECT string_agg(i.nombre || ' x' || i.cantidad, ' | ' ORDER BY i.id)
                          FROM pedido_items i WHERE i.pedido_id = p.id), '') AS productos
         FROM pedidos p ${f.where} ORDER BY p.creado DESC LIMIT 5000`, f.params);
    const cab = ['Pedido', 'Fecha', 'Cliente', 'Correo', 'Teléfono', 'Calle', 'Depto', 'Localidad', 'Provincia', 'CP', 'Productos', 'Total', 'Estado', 'Pago'];
    const fecha = t => new Date(t).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short' });
    const lineas = [cab.map(csvCelda).join(';')].concat(rows.map(r => [
        r.id, fecha(r.creado), r.nombre, r.email, r.telefono, r.calle, r.depto, r.localidad, r.provincia, r.cp,
        r.productos, Number(r.total).toFixed(2).replace('.', ','), r.estado, r.pago_estado || 'sin pagar'
    ].map(csvCelda).join(';')));
    await auditar(req, 'ventas.exportar', `${rows.length} pedidos (estado: ${f.estado || 'todos'}, búsqueda: ${f.texto || '-'}, desde: ${f.desde || '-'}, hasta: ${f.hasta || '-'})`);
    res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ventas-tecnobasurin-${new Date().toISOString().slice(0, 10)}.csv"`
    });
    res.send('\uFEFF' + lineas.join('\r\n')); // el BOM hace que Excel respete los acentos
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
        await auditar(req, 'pedido.estado', `${r.rows[0].id}: ${r.rows[0].anterior} → ${estado}`);
        await enviarEstadoPedido({ id: r.rows[0].id, nombre: r.rows[0].nombre, email: r.rows[0].email, estado });
    }
    res.json({ ok: true });
}));

// ---------- productos ----------
const ID_NUM = /^\d{1,9}$/;
const precioOk = v => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 1e9 ? Math.round(n * 100) / 100 : null; };

// Público: solo los productos activos (el sitio los usa para mostrar el precio vigente).
app.get('/api/productos', wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id, nombre, precio FROM productos WHERE activo ORDER BY id');
    res.set('Cache-Control', 'no-store');
    res.json({ productos: rows });
}));

app.get('/api/admin/productos', requireAdmin, wrap(async (req, res) => {
    const { rows } = await pool.query('SELECT id, nombre, precio, activo FROM productos ORDER BY id');
    res.json({ productos: rows });
}));

app.post('/api/admin/productos', requireAdmin, wrap(async (req, res) => {
    const nombre = str(req.body.nombre, 150);
    const precio = precioOk(req.body.precio);
    if (!nombre) return res.status(400).json({ error: 'Escribí el nombre del producto.' });
    if (precio === null) return res.status(400).json({ error: 'El precio debe ser un número mayor a 0.' });
    let id;
    try {
        const r = await pool.query('INSERT INTO productos (nombre, precio) VALUES ($1,$2) RETURNING id', [nombre, precio]);
        id = r.rows[0].id;
    } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un producto con ese nombre.' });
        throw e;
    }
    await auditar(req, 'producto.crear', `${nombre} (#${id}) a $${precio}`);
    res.status(201).json({ ok: true, id });
}));

app.put('/api/admin/productos/:id', requireAdmin, wrap(async (req, res) => {
    if (!ID_NUM.test(req.params.id)) return res.status(400).json({ error: 'Producto inválido.' });
    const id = parseInt(req.params.id, 10);
    const antes = await pool.query('SELECT nombre, precio, activo FROM productos WHERE id = $1', [id]);
    if (!antes.rows[0]) return res.status(404).json({ error: 'Producto no encontrado.' });
    const cambios = [];
    const params = [];
    const detalle = [];
    if (req.body.nombre !== undefined) {
        const nombre = str(req.body.nombre, 150);
        if (!nombre) return res.status(400).json({ error: 'El nombre no puede quedar vacío.' });
        params.push(nombre); cambios.push(`nombre = $${params.length}`);
        if (nombre !== antes.rows[0].nombre) detalle.push(`nombre: ${antes.rows[0].nombre} → ${nombre}`);
    }
    if (req.body.precio !== undefined) {
        const precio = precioOk(req.body.precio);
        if (precio === null) return res.status(400).json({ error: 'El precio debe ser un número mayor a 0.' });
        params.push(precio); cambios.push(`precio = $${params.length}`);
        if (precio !== Number(antes.rows[0].precio)) detalle.push(`precio: $${Number(antes.rows[0].precio)} → $${precio}`);
    }
    if (req.body.activo !== undefined) {
        if (typeof req.body.activo !== 'boolean') return res.status(400).json({ error: 'Dato inválido.' });
        params.push(req.body.activo); cambios.push(`activo = $${params.length}`);
        if (req.body.activo !== antes.rows[0].activo) detalle.push(req.body.activo ? 'activado' : 'desactivado');
    }
    if (!cambios.length) return res.status(400).json({ error: 'No hay nada para cambiar.' });
    params.push(id);
    try {
        await pool.query(`UPDATE productos SET ${cambios.join(', ')} WHERE id = $${params.length}`, params);
    } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'Ya existe un producto con ese nombre.' });
        throw e;
    }
    if (detalle.length) await auditar(req, 'producto.editar', `${antes.rows[0].nombre} (#${id}): ${detalle.join(', ')}`);
    res.json({ ok: true });
}));

// Los pedidos ya hechos no se ven afectados: guardan su propia copia del nombre y el precio.
app.delete('/api/admin/productos/:id', requireAdmin, wrap(async (req, res) => {
    if (!ID_NUM.test(req.params.id)) return res.status(400).json({ error: 'Producto inválido.' });
    const id = parseInt(req.params.id, 10);
    const r = await pool.query('DELETE FROM productos WHERE id = $1 RETURNING nombre', [id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Producto no encontrado.' });
    await auditar(req, 'producto.eliminar', `${r.rows[0].nombre} (#${id})`);
    res.json({ ok: true });
}));

// ---------- registro de auditoría ----------
app.get('/api/admin/auditoria', requireAdmin, wrap(async (req, res) => {
    const { limit, page, offset } = pagina(req.query, 25);
    const total = (await pool.query('SELECT COUNT(*)::int AS n FROM auditoria')).rows[0].n;
    const { rows } = await pool.query(
        'SELECT id, usuario_nombre, accion, detalle, creado FROM auditoria ORDER BY creado DESC, id DESC LIMIT $1 OFFSET $2', [limit, offset]);
    res.json({ registros: rows, pagina: infoPagina(page, limit, total) });
}));

// ---------- mis pedidos (cada usuario ve solo los suyos) ----------
// Solo aparecen los pedidos hechos con la sesión iniciada. No se busca por correo: como el correo no se verifica,
// alguien podría registrarse con el mail de otra persona y ver sus compras.
app.get('/api/mis-pedidos', auth(true), wrap(async (req, res) => {
    const { rows } = await pool.query(
        `SELECT p.id, p.total, p.estado, p.pago_estado, p.creado, p.calle, p.localidad, p.provincia, p.cp,
                COALESCE((SELECT json_agg(json_build_object('nombre', i.nombre, 'cantidad', i.cantidad, 'precio', i.precio) ORDER BY i.id)
                          FROM pedido_items i WHERE i.pedido_id = p.id), '[]') AS items
         FROM pedidos p WHERE p.usuario_id = $1 ORDER BY p.creado DESC LIMIT 50`, [req.user.id]);
    res.json({ pedidos: rows });
}));

// Solo se puede cancelar un pedido propio que sigue "reservado" y todavía no tiene un pago aprobado.
app.post('/api/mis-pedidos/:id/cancelar', auth(true), wrap(async (req, res) => {
    const id = str(req.params.id, 30);
    if (!ID_PEDIDO.test(id)) return res.status(400).json({ error: 'Pedido inválido.' });
    const p = await pool.query('SELECT estado, pago_estado FROM pedidos WHERE id = $1 AND usuario_id = $2', [id, req.user.id]);
    if (!p.rows[0]) return res.status(404).json({ error: 'Pedido no encontrado.' });
    const noSePuede = () => res.status(409).json({ error: 'Este pedido ya no se puede cancelar desde acá. Escribinos desde la página de contacto.' });
    if (p.rows[0].estado !== 'reservado' || p.rows[0].pago_estado === 'approved') return noSePuede();
    const r = await pool.query(
        `UPDATE pedidos SET estado = 'cancelado'
         WHERE id = $1 AND usuario_id = $2 AND estado = 'reservado' AND pago_estado IS DISTINCT FROM 'approved'
         RETURNING id, nombre, email`, [id, req.user.id]);
    if (!r.rowCount) return noSePuede();
    try { await enviarEstadoPedido({ id: r.rows[0].id, nombre: r.rows[0].nombre, email: r.rows[0].email, estado: 'cancelado' }); }
    catch (err) { console.error('Error enviando mail de cancelación:', err); }
    res.json({ ok: true });
}));

// ---------- perfil: datos, contraseña y eliminación de la cuenta ----------
// Si la contraseña actual es incorrecta se responde 403 (no 401), porque el navegador cierra la sesión ante un 401.
app.put('/api/perfil', auth(true), wrap(async (req, res) => {
    const nombre = str(req.body.nombre, 100);
    if (!nombre) return res.status(400).json({ error: 'Escribí tu nombre.' });
    const r = await pool.query('UPDATE usuarios SET nombre = $1 WHERE id = $2 RETURNING nombre', [nombre, req.user.id]);
    if (!r.rowCount) return res.status(401).json({ error: 'Tu sesión expiró. Volvé a iniciar sesión.' });
    const token = jwt.sign({ id: req.user.id, nombre }, JWT_SECRET, { expiresIn: '8h' }); // el token lleva el nombre: se renueva
    res.json({ ok: true, nombre, token });
}));

app.put('/api/perfil/password', auth(true), wrap(async (req, res) => {
    const actual = typeof req.body.actual === 'string' ? req.body.actual : '';
    const nueva = typeof req.body.nueva === 'string' ? req.body.nueva : '';
    if (nueva.length < 8) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 8 caracteres.' });
    if (nueva.length > 200) return res.status(400).json({ error: 'La nueva contraseña es demasiado larga.' });
    if (nueva === actual) return res.status(400).json({ error: 'La nueva contraseña tiene que ser distinta de la actual.' });
    const u = await pool.query('SELECT nombre, email, password_hash FROM usuarios WHERE id = $1', [req.user.id]);
    if (!u.rows[0]) return res.status(401).json({ error: 'Tu sesión expiró. Volvé a iniciar sesión.' });
    if (!(await bcrypt.compare(actual, u.rows[0].password_hash))) return res.status(403).json({ error: 'La contraseña actual es incorrecta.' });
    const hash = await bcrypt.hash(nueva, 10);
    await pool.query('UPDATE usuarios SET password_hash = $1 WHERE id = $2', [hash, req.user.id]);
    await pool.query('UPDATE recuperaciones SET usado = true WHERE usuario_id = $1 AND usado = false', [req.user.id]); // anula enlaces pendientes
    try { await enviarContrasenaCambiada({ nombre: u.rows[0].nombre, email: u.rows[0].email, sitio: sitio() }); }
    catch (err) { console.error('Error enviando mail de cambio de contraseña:', err); }
    res.json({ ok: true });
}));

// Elimina la cuenta, sus solicitudes de recuperación y su estado del panel. Los pedidos se conservan (como registro de
// ventas) pero quedan sin usuario asociado. El único administrador no puede eliminarse: siempre tiene que quedar uno.
app.delete('/api/perfil', auth(true), wrap(async (req, res) => {
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const u = await pool.query('SELECT rol, password_hash FROM usuarios WHERE id = $1', [req.user.id]);
    if (!u.rows[0]) return res.status(401).json({ error: 'Tu sesión expiró. Volvé a iniciar sesión.' });
    if (!(await bcrypt.compare(password, u.rows[0].password_hash))) return res.status(403).json({ error: 'La contraseña es incorrecta.' });
    if (u.rows[0].rol === 'admin') {
        const n = await pool.query("SELECT COUNT(*)::int AS n FROM usuarios WHERE rol = 'admin'");
        if (n.rows[0].n <= 1) return res.status(409).json({ error: 'Sos el único administrador. Dale ese rol a otra persona antes de eliminar tu cuenta.' });
    }
    await pool.query('DELETE FROM usuarios WHERE id = $1', [req.user.id]);
    res.json({ ok: true });
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta no encontrada.' }));

// Si el cuerpo de la petición no es JSON válido (o es demasiado grande), express.json() falla antes de llegar a la ruta.
// Sin este manejador Express responde con su página HTML por defecto y el cliente muestra "Error inesperado.".
app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'El formato de los datos enviados es inválido.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La solicitud es demasiado grande.' });
    next(err);
});

if (require.main === module) {
    app.listen(PORT, () => console.log(`TecnoBasurin en http://localhost:${PORT}`));
}
module.exports = app;
