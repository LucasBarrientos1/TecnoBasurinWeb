(() => {
    const form = document.getElementById('checkout-form');
    const resumen = document.getElementById('checkout-summary');
    if (!form || !resumen) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    const byId = id => document.getElementById(id);

    function renderResumen() {
        const items = getCart();
        if (!items.length) {
            resumen.innerHTML = '<h3 style="color:#fff;margin-bottom:12px;">Tu carrito está vacío</h3><p style="color:var(--text-muted);margin-bottom:20px;">Agregá el contenedor para continuar con la reserva.</p><a href="producto.html" class="btn">Ver producto</a>';
            if (submitBtn) submitBtn.disabled = true;
            return;
        }
        if (submitBtn) submitBtn.disabled = false;
        const filas = items.map(i => `
            <div style="display:flex;justify-content:space-between;margin-bottom:15px;border-bottom:1px solid rgba(255,255,255,0.05);padding-bottom:15px;">
                <span style="color:var(--text-muted);">${i.nombre} x${i.cantidad}</span>
                <span style="color:#fff;font-weight:600;">${formatPrice(i.precio * i.cantidad)}</span>
            </div>`).join('');
        resumen.innerHTML = `
            <h3 style="color:#fff;margin-bottom:20px;">Resumen del Pedido</h3>${filas}
            <div style="display:flex;justify-content:space-between;margin-bottom:15px;color:var(--accent-green);"><span>Costo de Envío:</span><span>¡Gratis!</span></div>
            <div style="display:flex;justify-content:space-between;font-size:22px;font-weight:700;color:#fff;margin-top:20px;border-top:2px dashed rgba(0,255,127,0.3);padding-top:15px;">
                <span>Total Final:</span><span>${formatPrice(getCartTotal())} ARS</span>
            </div>`;
    }

    // ---------- Provincia y localidad (API Georef Argentina, a través de nuestro servidor) ----------
    function llenar(select, textoInicial, opciones) {
        select.replaceChildren(new Option(textoInicial, ''));
        opciones.forEach(([valor, texto]) => select.add(new Option(texto, valor)));
    }

    // Si Georef no responde, los selectores se cambian por campos de texto para no bloquear la compra.
    function modoManual() {
        [['f-provincia', 'Provincia'], ['f-localidad', 'Localidad']].forEach(([id, ph]) => {
            const sel = byId(id);
            if (!sel || sel.tagName !== 'SELECT') return;
            const inp = document.createElement('input');
            inp.type = 'text'; inp.id = id; inp.required = true; inp.placeholder = ph; inp.maxLength = 100;
            sel.replaceWith(inp);
        });
    }

    let pedidoLocalidades = 0; // evita que una respuesta lenta pise a una más nueva
    async function cargarLocalidades() {
        const prov = byId('f-provincia');
        const loc = byId('f-localidad');
        if (!prov || !loc || prov.tagName !== 'SELECT' || loc.tagName !== 'SELECT') return;
        const turno = ++pedidoLocalidades;
        if (!prov.value) { llenar(loc, 'Elegí primero la provincia', []); loc.disabled = true; return; }
        llenar(loc, 'Cargando localidades…', []);
        loc.disabled = true;
        try {
            const { localidades } = await api('/georef/localidades?provincia=' + encodeURIComponent(prov.value));
            if (turno !== pedidoLocalidades) return;
            llenar(loc, 'Elegí una localidad', localidades.map(n => [n, n]));
            loc.disabled = false;
        } catch (e) {
            if (turno === pedidoLocalidades) modoManual();
        }
    }

    async function cargarProvincias() {
        const prov = byId('f-provincia');
        if (!prov) return;
        try {
            const { provincias } = await api('/georef/provincias');
            llenar(prov, 'Elegí una provincia', provincias.map(p => [p.id, p.nombre]));
            const tuc = [...prov.options].find(o => o.text === 'Tucumán');
            if (tuc) { prov.value = tuc.value; cargarLocalidades(); }
            prov.addEventListener('change', cargarLocalidades);
        } catch (e) {
            modoManual();
        }
    }

    const valorProvincia = () => {
        const e = byId('f-provincia');
        if (!e) return '';
        return e.tagName === 'SELECT' ? (e.selectedOptions[0] || {}).text || '' : e.value;
    };

    // ---------- Confirmar: registra el pedido y manda a pagar con Mercado Pago ----------
    async function processReservation(event) {
        event.preventDefault();
        const items = getCart();
        if (!items.length) return;
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Procesando…';
        }
        let pedido;
        try {
            // Solo se envían nombre y cantidad: el precio y el total los calcula el servidor.
            pedido = await api('/pedidos', { method: 'POST', body: {
                items: items.map(i => ({ nombre: i.nombre, cantidad: i.cantidad })),
                solicitante: { nombre: byId('f-nombre').value, documento: byId('f-documento').value, telefono: byId('f-telefono').value, email: byId('f-email').value },
                entrega: { calle: byId('f-calle').value, depto: byId('f-depto').value, localidad: byId('f-localidad').value, provincia: valorProvincia(), cp: byId('f-cp').value }
            }});
        } catch (err) {
            alert(err.message);
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Ir a pagar con Mercado Pago';
            }
            return;
        }
        vaciarCarrito();
        try {
            const { url } = await api('/pagos/preferencia', { method: 'POST', body: { pedido_id: pedido.id } });
            location.href = url; // página de pago de Mercado Pago
        } catch (err) {
            alert(`Tu pedido ${pedido.id} quedó reservado, pero no pudimos abrir el pago ahora. Podés reintentarlo en la página siguiente.`);
            location.href = 'pago-resultado.html?external_reference=' + encodeURIComponent(pedido.id);
        }
    }

    form.addEventListener('submit', processReservation);

    // Prefill si hay sesión
    if (sessionStorage.getItem('userLoggedIn') === 'true') {
        if (byId('f-nombre')) byId('f-nombre').value = sessionStorage.getItem('nombreUsuario') || '';
        if (byId('f-email')) byId('f-email').value = sessionStorage.getItem('emailUsuario') || '';
    }
    renderResumen();
    document.addEventListener('carrito-actualizado', renderResumen); // por si cambia un precio mientras se ve el resumen
    cargarProvincias();
})();