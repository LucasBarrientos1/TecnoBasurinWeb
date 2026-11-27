// Envío de correos por la API HTTP de Brevo (funciona en Vercel/Render: no usa puertos SMTP).
// Variables de entorno: BREVO_API_KEY, MAIL_FROM_EMAIL (remitente verificado en Brevo), MAIL_FROM_NAME (opcional),
// CONTACT_TO_EMAIL (opcional: dónde llegan los mensajes del formulario de contacto; por defecto MAIL_FROM_EMAIL),
// SITE_URL (opcional: dirección pública del sitio, para los enlaces de los mails).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ars = n => Number(n).toLocaleString('es-AR');
const unaLinea = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();

// Nunca lanza error: si el mail falla, se registra y la operación principal (pedido, registro...) sigue.
async function enviarCorreo({ to, nombre, subject, html, replyTo }) {
    const { BREVO_API_KEY, MAIL_FROM_EMAIL, MAIL_FROM_NAME = 'TecnoBasurin' } = process.env;
    if (!BREVO_API_KEY || !MAIL_FROM_EMAIL) {
        console.warn('Correo no enviado: falta BREVO_API_KEY o MAIL_FROM_EMAIL en las variables de entorno.');
        return false;
    }
    try {
        const cuerpo = {
            sender: { name: MAIL_FROM_NAME, email: MAIL_FROM_EMAIL },
            to: [{ email: to, name: unaLinea(nombre) || undefined }],
            subject: unaLinea(subject),
            htmlContent: html
        };
        if (replyTo) cuerpo.replyTo = { email: replyTo.email, name: unaLinea(replyTo.nombre) || undefined };
        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
            method: 'POST',
            headers: { 'api-key': BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(cuerpo)
        });
        if (!r.ok) { console.error('Brevo error', r.status, await r.text()); return false; }
        return true;
    } catch (err) {
        console.error('Error de red enviando correo:', err);
        return false;
    }
}

// Estructura común de todos los mails.
const plantilla = (contenido) => `
  <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#222">
    <h3 style="color:#0a7a45;margin-bottom:4px">TecnoBasurin</h3>
    ${contenido}
    <hr style="border:none;border-top:1px solid #ddd;margin:24px 0">
    <p style="color:#888;font-size:12px">Este es un mensaje automático de TecnoBasurin.</p>
  </div>`;

const boton = (href, texto) =>
    `<p><a href="${esc(href)}" style="display:inline-block;background:#0a7a45;color:#fff;padding:12px 22px;border-radius:6px;text-decoration:none;font-weight:bold">${esc(texto)}</a></p>`;

// ---- Reserva (compra simulada) ----
function enviarReserva({ id, total, datos, lineas, sitio }) {
    const filas = lineas.map(l =>
        `<tr><td>${esc(l.nombre)} x${l.cantidad}</td><td style="text-align:right">$${ars(l.precio * l.cantidad)}</td></tr>`).join('');
    return enviarCorreo({
        to: datos.email, nombre: datos.nombre,
        subject: `Reserva ${id} confirmada - TecnoBasurin`,
        html: plantilla(`
            <h2>¡Gracias por tu reserva, ${esc(datos.nombre)}!</h2>
            <p>Código de pedido: <b>${esc(id)}</b></p>
            <table width="100%" cellpadding="6">${filas}</table>
            <p style="font-size:18px"><b>Total: $${ars(total)} ARS</b></p>
            <p>Entrega en: ${esc(datos.calle)}${datos.depto ? ' ' + esc(datos.depto) : ''}, ${datos.localidad ? esc(datos.localidad) + ', ' : ''}${esc(datos.provincia)} (CP ${esc(datos.cp)})</p>
            <p>Tu pedido queda <b>reservado</b> hasta que se acredite el pago con Mercado Pago. Si todavía no pagaste:</p>
            ${sitio ? boton(sitio + '/pago-resultado.html?external_reference=' + encodeURIComponent(id), 'Pagar ahora') : ''}
            <p style="color:#888;font-size:13px">Es una compra de demostración: el pago se hace en modo de prueba y no se cobra dinero real.</p>`)
    });
}

// ---- Bienvenida al registrarse ----
function enviarBienvenida({ nombre, email, sitio }) {
    return enviarCorreo({
        to: email, nombre,
        subject: '¡Bienvenido/a a TecnoBasurin!',
        html: plantilla(`
            <h2>¡Hola, ${esc(nombre)}!</h2>
            <p>Tu cuenta se creó correctamente. Ya podés iniciar sesión y usar tu panel.</p>
            ${boton(sitio + '/login.html', 'Iniciar sesión')}`)
    });
}

// ---- Recuperar contraseña ----
function enviarRecuperacion({ nombre, email, enlace }) {
    return enviarCorreo({
        to: email, nombre,
        subject: 'Restablecer tu contraseña - TecnoBasurin',
        html: plantilla(`
            <h2>Restablecer contraseña</h2>
            <p>Hola ${esc(nombre)}, recibimos un pedido para cambiar la contraseña de tu cuenta.</p>
            ${boton(enlace, 'Elegir nueva contraseña')}
            <p style="font-size:13px;color:#555">El enlace sirve una sola vez y vence en 1 hora.
            Si vos no lo pediste, ignorá este mensaje: tu contraseña no cambia.</p>`)
    });
}

function enviarContrasenaCambiada({ nombre, email, sitio }) {
    return enviarCorreo({
        to: email, nombre,
        subject: 'Tu contraseña fue cambiada - TecnoBasurin',
        html: plantilla(`
            <h2>Contraseña actualizada</h2>
            <p>Hola ${esc(nombre)}, la contraseña de tu cuenta se cambió correctamente.</p>
            <p>Si no fuiste vos, pedí otro cambio desde
            <a href="${esc(sitio)}/recuperar.html">${esc(sitio)}/recuperar.html</a> y escribinos desde la sección de contacto.</p>`)
    });
}

// ---- Formulario de contacto: aviso al equipo + copia de cortesía a quien escribió ----
async function enviarContacto({ nombre, email, tema, mensaje }) {
    const destino = process.env.CONTACT_TO_EMAIL || process.env.MAIL_FROM_EMAIL;
    const aviso = enviarCorreo({
        to: destino, nombre: 'Equipo TecnoBasurin',
        subject: `Nuevo mensaje de contacto: ${tema || 'sin tema'}`,
        replyTo: { email, nombre },
        html: plantilla(`
            <h2>Nuevo mensaje desde el sitio</h2>
            <p><b>Nombre:</b> ${esc(nombre)}<br><b>Email:</b> ${esc(email)}<br><b>Tema:</b> ${esc(tema || '-')}</p>
            <p style="white-space:pre-wrap;background:#f5f5f5;padding:12px;border-radius:6px">${esc(mensaje)}</p>
            <p style="font-size:13px;color:#555">Podés responder directamente a este correo.</p>`)
    });
    const copia = enviarCorreo({
        to: email, nombre,
        subject: 'Recibimos tu mensaje - TecnoBasurin',
        html: plantilla(`
            <h2>¡Gracias por escribirnos, ${esc(nombre)}!</h2>
            <p>Recibimos tu mensaje y te vamos a responder lo antes posible.</p>
            <p style="white-space:pre-wrap;background:#f5f5f5;padding:12px;border-radius:6px">${esc(mensaje)}</p>`)
    });
    await Promise.all([aviso, copia]);
}

// ---- Cambio de estado del pedido (lo dispara el admin) ----
const TEXTO_ESTADO = {
    confirmado: ['Tu pedido fue confirmado', 'Confirmamos tu pedido y lo estamos preparando.'],
    enviado: ['Tu pedido está en camino', 'Tu pedido ya fue despachado.'],
    entregado: ['Tu pedido fue entregado', '¡Gracias por tu compra! Esperamos que lo disfrutes.'],
    cancelado: ['Tu pedido fue cancelado', 'Tu pedido fue cancelado. Si tenés dudas, escribinos desde la sección de contacto.'],
    reservado: ['Tu pedido volvió a estado reservado', 'Tu pedido quedó nuevamente como reservado.']
};
function enviarEstadoPedido({ id, nombre, email, estado }) {
    const t = TEXTO_ESTADO[estado];
    if (!t) return Promise.resolve(false);
    return enviarCorreo({
        to: email, nombre,
        subject: `${t[0]} (${id}) - TecnoBasurin`,
        html: plantilla(`
            <h2>${esc(t[0])}</h2>
            <p>Hola ${esc(nombre)},</p>
            <p>${esc(t[1])}</p>
            <p>Pedido: <b>${esc(id)}</b> · Estado actual: <b>${esc(estado)}</b></p>`)
    });
}

// ---- Pago aprobado (Mercado Pago) ----
function enviarPagoAprobado({ id, nombre, email, total }) {
    return enviarCorreo({
        to: email, nombre,
        subject: `Pago aprobado - Pedido ${id} - TecnoBasurin`,
        html: plantilla(`
            <h2>¡Pago aprobado!</h2>
            <p>Hola ${esc(nombre)}, recibimos el pago de tu pedido <b>${esc(id)}</b> por <b>$${ars(total)} ARS</b>.</p>
            <p>Tu pedido pasó a estado <b>confirmado</b>. Te vamos a avisar por este medio cuando sea enviado.</p>
            <p style="color:#888;font-size:13px">Compra de demostración: el pago se realizó en modo de prueba y no se cobró dinero real.</p>`)
    });
}

module.exports = { enviarCorreo, enviarReserva, enviarBienvenida, enviarRecuperacion, enviarContrasenaCambiada, enviarContacto, enviarEstadoPedido, enviarPagoAprobado };
