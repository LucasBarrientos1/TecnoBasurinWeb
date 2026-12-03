/* ==========================================================================
   PANTALLA DE RESERVA (checkout.html)
   --------------------------------------------------------------------------
   - Muestra el resumen del carrito.
   - Carga provincias y localidades (API Georef, a través de nuestro servidor).
   - Valida cada campo mientras se completa, usando las reglas de js/validaciones.js
     (las mismas que vuelve a aplicar el servidor).
   - Al confirmar, registra el pedido y redirige a Mercado Pago.
   Este archivo también se carga en otras páginas: si no encuentra el formulario, no hace nada.
   ========================================================================== */
(() => {
    const form = document.getElementById('checkout-form');
    const resumen = document.getElementById('checkout-summary');
    if (!form || !resumen) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    const cajaErrores = document.getElementById('checkout-errores');
    const TEXTO_BOTON = 'Ir a pagar con Mercado Pago';

    // Atajo para buscar un elemento por id. Se busca cada vez (no se guarda) porque
    // provincia y localidad pueden cambiar de <select> a <input> si Georef no responde.
    const byId = id => document.getElementById(id);

    // Escapa texto para insertarlo dentro de HTML sin que se interprete como etiquetas.
    const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ---------- Resumen del pedido ----------

    // Dibuja la caja de la derecha con los productos del carrito y el total.
    // Si el carrito está vacío, muestra un aviso y desactiva el botón de pagar.
    function renderResumen() {
        const items = getCart();
        if (!items.length) {
            resumen.innerHTML = `
                <h3 class="summary-title">Tu carrito está vacío</h3>
                <p class="summary-empty">Agregá el contenedor para continuar con la reserva.</p>
                <a href="producto.html" class="btn">Ver producto</a>`;
            if (submitBtn) submitBtn.disabled = true;
            return;
        }
        if (submitBtn) submitBtn.disabled = false;
        const filas = items.map(i => `
            <div class="summary-row">
                <span class="summary-item">${esc(i.nombre)} <small>x${i.cantidad}</small></span>
                <span class="summary-price">${formatPrice(i.precio * i.cantidad)}</span>
            </div>`).join('');
        resumen.innerHTML = `
            <h3 class="summary-title">Resumen del Pedido</h3>${filas}
            <div class="summary-row summary-envio"><span>Costo de envío:</span><span>¡Gratis!</span></div>
            <div class="summary-total"><span>Total final:</span><span>${formatPrice(getCartTotal())} ARS</span></div>`;
    }

    // ---------- Provincia y localidad (API Georef Argentina, a través de nuestro servidor) ----------

    // Reemplaza todas las opciones de un <select>: primero una opción vacía con "textoInicial"
    // y después cada par [valor, texto] de la lista.
    function llenar(select, textoInicial, opciones) {
        select.replaceChildren(new Option(textoInicial, ''));
        opciones.forEach(([valor, texto]) => select.add(new Option(texto, valor)));
    }

    // Si Georef no responde, los selectores se cambian por campos de texto para no bloquear la compra.
    // El campo nuevo conserva el id, el name y el vínculo con su mensaje de error.
    function modoManual() {
        [['f-provincia', 'Provincia'], ['f-localidad', 'Localidad']].forEach(([id, ph]) => {
            const sel = byId(id);
            if (!sel || sel.tagName !== 'SELECT') return;
            const inp = document.createElement('input');
            inp.type = 'text'; inp.id = id; inp.name = sel.name; inp.required = true; inp.placeholder = ph; inp.maxLength = 100;
            inp.setAttribute('aria-describedby', sel.getAttribute('aria-describedby') || '');
            inp.autocomplete = id === 'f-provincia' ? 'address-level1' : 'address-level2';
            sel.replaceWith(inp);
        });
    }

    let pedidoLocalidades = 0; // evita que una respuesta lenta pise a una más nueva

    // Pide al servidor las localidades de la provincia elegida y llena el segundo selector.
    // Mientras carga, el selector queda desactivado. Si falla, pasa a modo manual.
    async function cargarLocalidades() {
        const prov = byId('f-provincia');
        const loc = byId('f-localidad');
        if (!prov || !loc || prov.tagName !== 'SELECT' || loc.tagName !== 'SELECT') return;
        const turno = ++pedidoLocalidades;
        limpiarEstado('localidad');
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

    // Carga la lista de provincias al abrir la página y deja Tucumán elegida por defecto.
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

    // ---------- Validación de los campos ----------

    // Cada campo de la API con el id de su elemento en el formulario.
    const CAMPOS = {
        nombre: 'f-nombre', documento: 'f-documento', telefono: 'f-telefono', email: 'f-email',
        calle: 'f-calle', depto: 'f-depto', provincia: 'f-provincia', localidad: 'f-localidad', cp: 'f-cp'
    };
    // Campo de la API a partir del id del elemento (lo inverso de CAMPOS), para los eventos.
    const CAMPO_POR_ID = Object.fromEntries(Object.entries(CAMPOS).map(([campo, id]) => [id, campo]));

    // Caracteres que se pueden escribir en algunos campos. Lo que no coincide se borra al tipear,
    // así no se puede poner, por ejemplo, una letra en el DNI.
    const PERMITIDOS = {
        documento: /[^\d.\- ]/g,
        telefono: /[^\d+ ()\-.]/g,
        cp: /[^A-Za-z\d]/g
    };

    // Campos que la persona ya "tocó" (salió del campo o intentó enviar). Recién ahí se muestran
    // los errores, para no marcar en rojo algo que todavía está escribiendo por primera vez.
    const tocados = new Set();

    // Devuelve lo que hay escrito/elegido en un campo. En el caso de la provincia, el <select>
    // guarda el id de Georef como valor, así que se toma el texto visible (el nombre).
    function valorCampo(campo) {
        const el = byId(CAMPOS[campo]);
        if (!el) return '';
        if (campo === 'provincia' && el.tagName === 'SELECT') return el.value ? (el.selectedOptions[0] || {}).text || '' : '';
        return el.value;
    }

    // Pinta un campo como correcto o con error y escribe (o borra) el mensaje que va debajo.
    // También actualiza aria-invalid para que los lectores de pantalla anuncien el problema.
    function marcar(campo, mensaje) {
        const el = byId(CAMPOS[campo]);
        const caja = byId('err-' + campo);
        if (!el) return;
        const hayError = Boolean(mensaje);
        el.classList.toggle('is-invalid', hayError);
        el.classList.toggle('is-valid', !hayError && el.value !== '');
        el.setAttribute('aria-invalid', hayError ? 'true' : 'false');
        if (caja) caja.textContent = mensaje || '';
        el.closest('.input-group')?.classList.toggle('has-error', hayError);
    }

    // Quita cualquier marca (verde o roja) de un campo y lo vuelve a "no tocado".
    // Se usa cuando cambia la provincia: la localidad anterior deja de tener sentido.
    function limpiarEstado(campo) {
        tocados.delete(campo);
        const el = byId(CAMPOS[campo]);
        if (el) { el.classList.remove('is-invalid', 'is-valid'); el.removeAttribute('aria-invalid'); }
        const caja = byId('err-' + campo);
        if (caja) caja.textContent = '';
        el?.closest('.input-group')?.classList.remove('has-error');
    }

    // Valida un solo campo con su regla. Si "mostrar" es true pinta el resultado en pantalla.
    // Devuelve el resultado de la regla: { ok, valor } o { ok, error }.
    function validarCampo(campo, mostrar = true) {
        const r = Validaciones.reglas[campo](valorCampo(campo));
        if (mostrar) marcar(campo, r.ok ? '' : r.error);
        return r;
    }

    // Cuando la persona sale de un campo y el dato es válido, se reescribe con un formato prolijo:
    // DNI con puntos (30.123.456), CUIT con guiones, CP y correo en su forma normalizada.
    function formatearAlSalir(campo, r) {
        const el = byId(CAMPOS[campo]);
        if (!el || !r.ok || el.tagName === 'SELECT') return;
        if (campo === 'documento') el.value = r.valor.includes('-') ? r.valor : Number(r.valor).toLocaleString('es-AR');
        else if (campo === 'cp' || campo === 'email' || campo === 'nombre' || campo === 'calle') el.value = r.valor;
    }

    // Evento "input" (cada tecla): filtra caracteres no permitidos y, si el campo ya mostraba
    // un error, lo vuelve a validar enseguida para que el mensaje desaparezca apenas se corrige.
    function alEscribir(e) {
        const campo = CAMPO_POR_ID[e.target.id];
        if (!campo) return;
        const filtro = PERMITIDOS[campo];
        if (filtro && filtro.test(e.target.value)) {
            const pos = e.target.selectionStart;
            const antes = e.target.value.length;
            e.target.value = e.target.value.replace(filtro, '');
            const nuevaPos = Math.max(0, pos - (antes - e.target.value.length));
            e.target.setSelectionRange?.(nuevaPos, nuevaPos);
        }
        if (campo === 'cp') e.target.value = e.target.value.toUpperCase();
        if (tocados.has(campo)) validarCampo(campo);
        ocultarResumenSiTodoOk();
    }

    // Evento "focusout" (al salir del campo): lo marca como tocado, lo valida y le da formato.
    // Un campo opcional vacío (Piso/Depto) no se marca ni en verde ni en rojo.
    function alSalir(e) {
        const campo = CAMPO_POR_ID[e.target.id];
        if (!campo) return;
        if (campo === 'depto' && !e.target.value.trim()) { limpiarEstado(campo); return; }
        tocados.add(campo);
        formatearAlSalir(campo, validarCampo(campo));
        ocultarResumenSiTodoOk();
    }

    // Evento "change" de los selectores (provincia/localidad): se valida apenas se elige una opción.
    function alCambiar(e) {
        const campo = CAMPO_POR_ID[e.target.id];
        if (campo !== 'provincia' && campo !== 'localidad') return;
        tocados.add(campo);
        validarCampo(campo);
        ocultarResumenSiTodoOk();
    }

    // Muestra arriba del botón un aviso con la cantidad de campos a corregir.
    function mostrarResumenErrores(cantidad) {
        if (!cajaErrores) return;
        cajaErrores.textContent = cantidad === 1
            ? 'Revisá el campo marcado en rojo para continuar.'
            : `Revisá los ${cantidad} campos marcados en rojo para continuar.`;
        cajaErrores.hidden = false;
    }

    // Esconde ese aviso cuando ya no queda ningún campo marcado con error.
    function ocultarResumenSiTodoOk() {
        if (cajaErrores && !cajaErrores.hidden && !form.querySelector('.is-invalid')) cajaErrores.hidden = true;
    }

    // Lleva la pantalla al campo con problemas y le pone el foco (útil en el celular,
    // donde el campo con error puede haber quedado bastante más arriba).
    function enfocar(campo) {
        const el = byId(CAMPOS[campo]);
        if (!el) return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.focus({ preventScroll: true });
    }

    // Valida todo el formulario de una vez (se usa al enviar). Marca todos los campos como tocados,
    // muestra los errores y devuelve { ok, valores, errores } con los datos ya normalizados.
    function validarTodo() {
        const valores = {};
        const errores = {};
        for (const campo of Object.keys(CAMPOS)) {
            tocados.add(campo);
            const r = validarCampo(campo);
            if (r.ok) valores[campo] = r.valor;
            else errores[campo] = r.error;
        }
        return { ok: Object.keys(errores).length === 0, valores, errores };
    }

    // Vuelve a dejar el botón de pago activo y con su texto original (tras un error).
    function restaurarBoton() {
        if (!submitBtn) return;
        submitBtn.disabled = false;
        submitBtn.textContent = TEXTO_BOTON;
    }

    // ---------- Confirmar: registra el pedido y manda a pagar con Mercado Pago ----------

    // Se ejecuta al enviar el formulario. Si algún dato está mal, no se manda nada al servidor.
    // Si está todo bien, crea el pedido, vacía el carrito y abre el pago en Mercado Pago.
    async function processReservation(event) {
        event.preventDefault();
        const items = getCart();
        if (!items.length) return;

        const v = validarTodo();
        if (!v.ok) {
            const campos = Object.keys(v.errores);
            mostrarResumenErrores(campos.length);
            enfocar(campos[0]);
            return;
        }
        if (cajaErrores) cajaErrores.hidden = true;

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = 'Procesando…';
        }
        const d = v.valores;
        let pedido;
        try {
            // Solo se envían nombre y cantidad: el precio y el total los calcula el servidor.
            pedido = await api('/pedidos', { method: 'POST', body: {
                items: items.map(i => ({ nombre: i.nombre, cantidad: i.cantidad })),
                solicitante: { nombre: d.nombre, documento: d.documento, telefono: d.telefono, email: d.email },
                entrega: { calle: d.calle, depto: d.depto, localidad: d.localidad, provincia: d.provincia, cp: d.cp }
            }});
        } catch (err) {
            // Si el servidor rechazó un campo puntual, se marca ese campo en lugar de mostrar un cartel.
            const errores = err.datos && err.datos.errores;
            if (errores && Object.keys(errores).some(c => CAMPOS[c])) {
                Object.entries(errores).forEach(([campo, msg]) => { if (CAMPOS[campo]) { tocados.add(campo); marcar(campo, msg); } });
                mostrarResumenErrores(Object.keys(errores).length);
                enfocar(Object.keys(errores).find(c => CAMPOS[c]));
            } else {
                alert(err.message);
            }
            restaurarBoton();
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

    // ---------- Arranque ----------
    // Los eventos se escuchan en el formulario (no en cada campo) para que también funcionen
    // con los campos de texto que aparecen si provincia/localidad pasan a modo manual.
    form.addEventListener('submit', processReservation);
    form.addEventListener('input', alEscribir);
    form.addEventListener('focusout', alSalir);
    form.addEventListener('change', alCambiar);

    // Si hay sesión iniciada, se completan nombre y correo con los datos de la cuenta.
    if (sessionStorage.getItem('userLoggedIn') === 'true') {
        if (byId('f-nombre')) byId('f-nombre').value = sessionStorage.getItem('nombreUsuario') || '';
        if (byId('f-email')) byId('f-email').value = sessionStorage.getItem('emailUsuario') || '';
    }
    renderResumen();
    document.addEventListener('carrito-actualizado', renderResumen); // por si cambia un precio mientras se ve el resumen
    cargarProvincias();
})();
