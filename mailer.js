// Envío de correos por la API HTTP de Brevo (funciona en Render gratis: no usa puertos SMTP).
// Variables de entorno: BREVO_API_KEY, MAIL_FROM_EMAIL (remitente verificado en Brevo), MAIL_FROM_NAME (opcional).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ars = n => Number(n).toLocaleString('es-AR');

async function enviarCorreo({ to, nombre, subject, html }) {
    const { BREVO_API_KEY, MAIL_FROM_EMAIL, MAIL_FROM_NAME = 'TecnoBasurin' } = process.env;
    if (!BREVO_API_KEY || !MAIL_FROM_EMAIL) {
        console.warn('Correo no enviado: falta BREVO_API_KEY o MAIL_FROM_EMAIL en las variables de entorno.');
        return;
    }
    const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
            sender: { name: MAIL_FROM_NAME, email: MAIL_FROM_EMAIL },
            to: [{ email: to, name: nombre }],
            subject,
            htmlContent: html
        })
    });
    if (!r.ok) console.error('Brevo error', r.status, await r.text());
}

// Correo de confirmación de la reserva (compra simulada).
async function enviarReserva({ id, total, datos, lineas }) {
    const filas = lineas.map(l =>
        `<tr><td>${esc(l.nombre)} x${l.cantidad}</td><td style="text-align:right">$${ars(l.precio * l.cantidad)}</td></tr>`).join('');
    await enviarCorreo({
        to: datos.email,
        nombre: datos.nombre,
        subject: `Reserva ${id} confirmada - TecnoBasurin`,
        html: `
          <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
            <h2>¡Gracias por tu reserva, ${esc(datos.nombre)}!</h2>
            <p>Código de pedido: <b>${esc(id)}</b></p>
            <table width="100%" cellpadding="6">${filas}</table>
            <p style="font-size:18px"><b>Total: $${ars(total)} ARS</b></p>
            <p>Entrega en: ${esc(datos.calle)}${datos.depto ? ' ' + esc(datos.depto) : ''}, ${esc(datos.provincia)} (CP ${esc(datos.cp)})</p>
            <p style="color:#888;font-size:13px">Es una compra simulada: no se realizó ningún cobro.</p>
          </div>`
    });
}

module.exports = { enviarCorreo, enviarReserva };
