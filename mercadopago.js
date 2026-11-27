// Mercado Pago Checkout Pro (redirección a la página de pago de Mercado Pago). Sin dependencias: usa fetch.
// Variable de entorno: MP_ACCESS_TOKEN (Tus integraciones > tu aplicación > Credenciales de prueba > Access Token).
// Con las credenciales de PRUEBA no se mueve dinero real.

const API = 'https://api.mercadopago.com';
const configurado = () => Boolean(process.env.MP_ACCESS_TOKEN);

async function mp(ruta, opciones = {}) {
    const r = await fetch(API + ruta, {
        ...opciones,
        headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10000)
    });
    if (!r.ok) {
        console.error('Mercado Pago error', r.status, ruta, await r.text());
        throw new Error('Mercado Pago respondió ' + r.status);
    }
    return r.json();
}

// Crea la preferencia de pago y devuelve la URL a la que hay que mandar al comprador.
// Los precios salen de la base de datos (nunca del navegador).
async function crearPreferencia({ pedidoId, items, sitio }) {
    const body = {
        items: items.map(i => ({
            title: i.nombre,
            quantity: Number(i.cantidad),
            unit_price: Number(i.precio),
            currency_id: 'ARS'
        })),
        external_reference: pedidoId // así sabemos a qué pedido corresponde cada pago
    };
    // Mercado Pago exige HTTPS para el regreso al sitio y las notificaciones: en http://localhost no se envían.
    if (sitio.startsWith('https://')) {
        const volver = `${sitio}/pago-resultado.html`;
        body.back_urls = { success: volver, pending: volver, failure: volver };
        body.auto_return = 'approved';
        body.notification_url = `${sitio}/api/pagos/webhook`;
    }
    const pref = await mp('/checkout/preferences', { method: 'POST', body: JSON.stringify(body) });
    return pref.init_point;
}

// Consulta un pago directamente a Mercado Pago (así no se confía en lo que manda el navegador ni el webhook).
const obtenerPago = id => mp('/v1/payments/' + encodeURIComponent(id));

module.exports = { configurado, crearPreferencia, obtenerPago };
