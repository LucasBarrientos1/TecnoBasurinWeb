// Panel de administración. La seguridad real está en el servidor (requireAdmin):
// si la cuenta no es admin, la API responde 403 y esta página no muestra nada.
if (sessionStorage.getItem('userLoggedIn') !== 'true') location.replace('login.html');

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dinero = n => '$' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const fecha = t => new Date(t).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });

const ACCIONES = {
    'usuario.rol': 'Cambio de rol', 'pedido.estado': 'Estado de pedido', 'producto.crear': 'Producto creado',
    'producto.editar': 'Producto editado', 'producto.eliminar': 'Producto eliminado', 'ventas.exportar': 'Exportación de ventas'
};
let paginaVentas = 1;
let paginaAuditoria = 1;

function sinPermiso() {
    sessionStorage.setItem('rolUsuario', 'usuario'); // saca el link del menú si el rol ya no es admin
    alert('No tenés permiso para entrar a esta sección.');
    location.replace('index.html');
}

function paginador(el, destino, p) {
    el.innerHTML = p.paginas <= 1 ? '' : `
        <button type="button" class="btn panel-btn-ghost" data-pag="${destino}" data-dir="-1" ${p.page <= 1 ? 'disabled' : ''}>← Anterior</button>
        <span>Página ${p.page} de ${p.paginas}</span>
        <button type="button" class="btn panel-btn-ghost" data-pag="${destino}" data-dir="1" ${p.page >= p.paginas ? 'disabled' : ''}>Siguiente →</button>`;
}

// ---------- ventas ----------
function filtrosActuales() {
    const q = new URLSearchParams();
    [['q', 'f-q'], ['estado', 'f-estado'], ['desde', 'f-desde'], ['hasta', 'f-hasta']].forEach(([k, id]) => { if ($(id).value) q.set(k, $(id).value.trim()); });
    return q;
}

async function cargarVentas() {
    const q = filtrosActuales();
    q.set('page', paginaVentas);
    const { resumen, filtrado, pedidos, estados, pagina } = await api('/admin/ventas?' + q.toString(), { auth: true });
    if (paginaVentas > pagina.paginas) { paginaVentas = pagina.paginas; return cargarVentas(); } // la página quedó vacía (por ej. tras filtrar)

    if ($('f-estado').options.length === 1) estados.forEach(e => $('f-estado').add(new Option(e, e)));
    $('admin-resumen').innerHTML = [
        [resumen.cantidad, 'pedidos (sin cancelados)'], [dinero(resumen.total), 'ventas totales']
    ].map(([v, l]) => `<div class="card-item"><strong class="panel-stat">${esc(v)}</strong><span>${l}</span></div>`).join('');

    const hayFiltro = [...filtrosActuales().keys()].length > 0;
    $('ventas-info').textContent = hayFiltro
        ? `${filtrado.cantidad} pedido(s) coinciden con el filtro · ventas del filtro (sin cancelados): ${dinero(filtrado.total)}`
        : `${filtrado.cantidad} pedido(s) en total`;

    $('admin-pedidos').innerHTML = pedidos.map(p => `<tr>
        <td><strong>${esc(p.id)}</strong></td>
        <td>${fecha(p.creado)}</td>
        <td>${esc(p.nombre)}<br><small>${esc(p.email)} · ${esc(p.telefono)}<br>${esc(p.calle)}, ${p.localidad ? esc(p.localidad) + ', ' : ''}${esc(p.provincia)} (${esc(p.cp)})</small></td>
        <td>${p.items.map(i => `${esc(i.nombre)} x${esc(i.cantidad)}`).join('<br>')}</td>
        <td>${dinero(p.total)}</td>
        <td><select class="admin-select" data-pedido="${esc(p.id)}">${estados.map(e => `<option value="${e}"${e === p.estado ? ' selected' : ''}>${e}</option>`).join('')}</select><br><small>Pago: ${esc(p.pago_estado || 'sin pagar')}</small></td>
    </tr>`).join('') || `<tr><td colspan="6" class="panel-empty">${hayFiltro ? 'Ningún pedido coincide con el filtro.' : 'Todavía no hay pedidos.'}</td></tr>`;
    paginador($('ventas-pag'), 'ventas', pagina);
}

async function exportarCSV() {
    const res = await fetch('/api/admin/ventas.csv?' + filtrosActuales().toString(), { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('token') } });
    if (res.status === 401) { sessionStorage.clear(); location.href = 'login.html'; return; }
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || 'No se pudo exportar.'); }
    const blob = await res.blob();
    const m = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '');
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = m ? m[1] : 'ventas.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- productos ----------
async function cargarProductos() {
    const { productos } = await api('/admin/productos', { auth: true });
    $('admin-productos').innerHTML = productos.map(p => `<tr data-producto="${esc(p.id)}">
        <td><input type="text" class="admin-input" data-campo="nombre" value="${esc(p.nombre)}" maxlength="150" aria-label="Nombre"></td>
        <td><input type="number" class="admin-input" data-campo="precio" value="${esc(Number(p.precio))}" min="1" step="0.01" aria-label="Precio"></td>
        <td><input type="checkbox" data-campo="activo" ${p.activo ? 'checked' : ''} aria-label="Activo"></td>
        <td class="admin-acciones">
            <button type="button" class="btn panel-btn-ghost" data-accion="guardar">Guardar</button>
            <button type="button" class="btn btn-danger" data-accion="eliminar">Eliminar</button>
        </td>
    </tr>`).join('') || '<tr><td colspan="4" class="panel-empty">Todavía no hay productos.</td></tr>';
}

// ---------- usuarios ----------
async function cargarUsuarios() {
    const { usuarios, yo } = await api('/admin/usuarios', { auth: true });
    $('admin-usuarios').innerHTML = usuarios.map(u => `<tr>
        <td>${esc(u.nombre)}${u.id === yo ? ' <small>(vos)</small>' : ''}</td>
        <td>${esc(u.email)}</td>
        <td>${fecha(u.creado)}</td>
        <td><select class="admin-select" data-usuario="${esc(u.id)}" ${u.id === yo ? 'disabled title="No podés cambiar tu propio rol"' : ''}>
            <option value="usuario"${u.rol === 'usuario' ? ' selected' : ''}>Usuario</option>
            <option value="admin"${u.rol === 'admin' ? ' selected' : ''}>Administrador</option>
        </select></td>
    </tr>`).join('');
}

// ---------- auditoría ----------
async function cargarAuditoria() {
    const { registros, pagina } = await api('/admin/auditoria?page=' + paginaAuditoria, { auth: true });
    if (paginaAuditoria > pagina.paginas) { paginaAuditoria = pagina.paginas; return cargarAuditoria(); }
    $('admin-auditoria').innerHTML = registros.map(r => `<tr>
        <td>${fecha(r.creado)}</td><td>${esc(r.usuario_nombre)}</td>
        <td>${esc(ACCIONES[r.accion] || r.accion)}</td><td>${esc(r.detalle)}</td>
    </tr>`).join('') || '<tr><td colspan="4" class="panel-empty">Todavía no hay cambios registrados.</td></tr>';
    paginador($('auditoria-pag'), 'auditoria', pagina);
}

const CARGAS = { ventas: cargarVentas, productos: cargarProductos, usuarios: cargarUsuarios, auditoria: cargarAuditoria };
const errorDe = err => { if (/permiso/i.test(err.message)) sinPermiso(); else alert(err.message); };

// ---------- eventos ----------
document.addEventListener('change', async e => {
    const el = e.target;
    try {
        if (el.dataset.pedido) {
            await api('/admin/pedidos/' + encodeURIComponent(el.dataset.pedido) + '/estado', { method: 'PUT', auth: true, body: { estado: el.value } });
            await cargarVentas();
        } else if (el.dataset.usuario) {
            const nombre = el.closest('tr').children[0].textContent;
            if (el.value === 'admin' && !confirm('¿Dar permisos de administrador a ' + nombre + '?')) { await cargarUsuarios(); return; }
            await api('/admin/usuarios/' + encodeURIComponent(el.dataset.usuario) + '/rol', { method: 'PUT', auth: true, body: { rol: el.value } });
            await cargarUsuarios();
        }
    } catch (err) {
        alert(err.message);
        cargarVentas().catch(() => {}); cargarUsuarios().catch(() => {});
    }
});

document.addEventListener('click', async e => {
    const pag = e.target.closest('[data-pag]');
    const acc = e.target.closest('[data-accion]');
    try {
        if (pag) {
            const d = Number(pag.dataset.dir);
            if (pag.dataset.pag === 'ventas') { paginaVentas = Math.max(paginaVentas + d, 1); await cargarVentas(); }
            else { paginaAuditoria = Math.max(paginaAuditoria + d, 1); await cargarAuditoria(); }
        } else if (acc) {
            const fila = acc.closest('tr');
            const id = fila.dataset.producto;
            if (acc.dataset.accion === 'guardar') {
                await api('/admin/productos/' + encodeURIComponent(id), { method: 'PUT', auth: true, body: {
                    nombre: fila.querySelector('[data-campo="nombre"]').value,
                    precio: fila.querySelector('[data-campo="precio"]').value,
                    activo: fila.querySelector('[data-campo="activo"]').checked
                } });
                await cargarProductos();
            } else if (acc.dataset.accion === 'eliminar') {
                const nombre = fila.querySelector('[data-campo="nombre"]').value;
                if (!confirm('¿Eliminar "' + nombre + '"? Los pedidos ya hechos no se modifican. Si solo querés dejar de venderlo, desactivalo.')) return;
                await api('/admin/productos/' + encodeURIComponent(id), { method: 'DELETE', auth: true });
                await cargarProductos();
            }
        }
    } catch (err) { errorDe(err); cargarProductos().catch(() => {}); }
});

$('filtros-ventas').addEventListener('submit', e => { e.preventDefault(); paginaVentas = 1; cargarVentas().catch(errorDe); });
$('f-limpiar').addEventListener('click', () => { $('filtros-ventas').reset(); paginaVentas = 1; cargarVentas().catch(errorDe); });
$('f-csv').addEventListener('click', () => exportarCSV().catch(errorDe));
$('form-producto').addEventListener('submit', async e => {
    e.preventDefault();
    try {
        await api('/admin/productos', { method: 'POST', auth: true, body: { nombre: $('p-nombre').value, precio: $('p-precio').value } });
        e.target.reset();
        await cargarProductos();
    } catch (err) { errorDe(err); }
});

document.querySelectorAll('.admin-tab').forEach(btn => btn.addEventListener('click', () => {
    document.querySelectorAll('.admin-tab').forEach(b => b.classList.toggle('active', b === btn));
    Object.keys(CARGAS).forEach(t => { $('tab-' + t).hidden = btn.dataset.tab !== t; });
    CARGAS[btn.dataset.tab]().catch(errorDe); // cada pestaña se actualiza al abrirla
}));

cargarVentas().catch(errorDe);
