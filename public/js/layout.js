(function () {
    // Número de WhatsApp en formato internacional, solo dígitos (54 = Argentina, 9 = celular, luego código de área y número sin el 15).
    const WHATSAPP_NUMERO = '5493815294612';
    const WHATSAPP_MENSAJE = 'Hola TecnoBasurin, quisiera hacer una consulta.';
    const waLink = 'https://wa.me/' + WHATSAPP_NUMERO + '?text=' + encodeURIComponent(WHATSAPP_MENSAJE);
    const logueado = sessionStorage.getItem('userLoggedIn') === 'true';
    const pagina = location.pathname.split('/').pop() || 'index.html';
    const links = [
        ['index.html', 'Inicio'], 
        ['producto.html', 'Producto'], 
        ['comofunciona.html', 'Cómo Funciona'],
        ['galeria.html', 'Galería'],
        ['nosotros.html', 'Sobre Nosotros'], 
        ['contacto.html', 'Contactos']
    ];
    if (logueado) links.push(['panel.html', 'Mi Panel']);
    // Solo cosmético: la seguridad real está en el servidor (requireAdmin). Un usuario común no pasa de admin.html.
    if (logueado && sessionStorage.getItem('rolUsuario') === 'admin') links.push(['admin.html', 'Administración']);
    const nav = links.map(([h, t]) => `<li><a href="${h}"${h === pagina ? ' class="active"' : ''}>${t}</a></li>`).join('');

    const header = document.getElementById('site-header');
    if (header) {
        header.innerHTML = `
        <div class="container header-flex">
            <div class="logo"><a href="index.html"><img src="Imagen/tecnobasurinlogo.png" alt="TecnoBasurin" class="nav-logo-img"></a></div>
            <nav><ul>${nav}</ul></nav>
            <div class="header-action-group">
                <button class="cart-toggle-btn" onclick="toggleCart()" aria-label="Abrir carrito">
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"></circle><circle cx="20" cy="21" r="1"></circle><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"></path></svg>
                    <span id="cart-badge" class="cart-badge">0</span>
                </button>
                <div class="header-action" id="auth-container"></div>
            </div>
        </div>`;
        const auth = document.getElementById('auth-container');
        if (logueado) {
            const saludo = document.createElement('span');
            saludo.className = 'user-welcome';
            saludo.textContent = 'Hola, ' + (sessionStorage.getItem('nombreUsuario') || 'usuario');
            const salir = document.createElement('button');
            salir.className = 'btn btn-nav-login';
            salir.style.marginLeft = '10px';
            salir.textContent = 'Cerrar sesión';
            salir.addEventListener('click', () => { sessionStorage.clear(); location.href = 'index.html'; });
            const avId = sessionStorage.getItem('avatarUsuario') || '';
            const avatar = document.createElement('img');
            avatar.className = 'user-avatar';
            avatar.alt = '';
            avatar.src = 'Imagen/avatares/' + (/^[a-z]+$/.test(avId) ? avId : 'hoja') + '.svg';
            avatar.onerror = () => { avatar.onerror = null; avatar.src = 'Imagen/avatares/hoja.svg'; };
            auth.append(avatar, saludo, salir);
        } else {
            auth.innerHTML = '<a href="login.html" class="btn btn-nav-login">Iniciar sesión</a>';
        }
    }

    const footer = document.getElementById('site-footer');
    if (footer) {
        footer.innerHTML = `
        <div class="container footer-grid">
            <div class="footer-col footer-about">
                <img src="Imagen/tecnobasurinlogo.png" alt="TecnoBasurin Logo" class="footer-logo">
                <p class="footer-tagline">Gestión automatizada y sustentable de residuos tecnológicos.</p>
            </div>
            <div class="footer-col"><h4>Contacto</h4><ul class="footer-info-list">
                <li><strong>Correo:</strong> contacto@tecnobasurin.com</li>
                <li><strong>Teléfono:</strong> +54 381 529-4612</li>
                <li><strong>WhatsApp:</strong> <a href="${waLink}" target="_blank" rel="noopener" style="color:var(--accent-green);">Escribinos</a></li>
                <li><strong>Dirección:</strong> Virgen de la Merced 232, San Miguel de Tucumán</li></ul></div>
            
            <!-- Columna Legal e integrada en todas las vistas -->
            <div class="footer-col">
                <h4>Legales y Políticas</h4>
                <div class="footer-help-links">
                    <a href="legal.html#terminos" class="social-link">Términos y Condiciones</a>
                    <a href="legal.html#privacidad" class="social-link">Política de Privacidad</a>
                    <a href="legal.html#bases" class="social-link">Bases y Condiciones</a>
                    <a href="legal.html#reciclaje" class="social-link">Normativa Ambiental</a>
                </div>
            </div>

            <!-- Columna Ayuda y Galería -->
            <div class="footer-col"><h4>Ayuda y Soporte</h4><div class="footer-help-links">
                <a href="galeria.html" class="social-link">Galería del Prototipo</a>
                <a href="index.html#faq-section" class="help-link-highlight">Preguntas frecuentes</a>
                <a href="contacto.html" class="social-link">Soporte Técnico</a></div></div>
            <div class="footer-col"><h4>Desarrolladores</h4><ul class="footer-team-list">
                <li>Barrientos Lucas</li><li>Pereyra Dario</li><li>Sandoval Thiago</li><li>Zelaya Alexis</li></ul></div>
        </div>
        <div class="footer-bottom"><div class="container footer-bottom-flex">
            <p>&copy; 2026 TecnoBasurin. Todos los derechos reservados.</p>
            <p class="academic-credit">Proyecto Académico &bull; IES Alfredo Coviello &bull; Tecnicatura Superior en Desarrollo de Software</p>
        </div></div>`;
    }

    document.body.insertAdjacentHTML('beforeend', `
        <div id="cart-sidebar" class="cart-sidebar">
            <div class="cart-sidebar-header"><h3>Tu Carrito</h3><button class="close-cart-btn" onclick="toggleCart()" aria-label="Cerrar carrito">✕</button></div>
            <div id="cart-items-container" class="cart-items-container"></div>
            <div class="cart-sidebar-footer">
                <div class="cart-total-row"><span>Total:</span><span id="cart-total-amount">$0</span></div>
                <button id="btn-go-checkout" class="btn btn-checkout-disabled" disabled>Proceder a la Reserva</button>
            </div>
        </div>
        <div id="cart-overlay" class="cart-overlay" onclick="toggleCart()"></div>`);

    // Botón flotante de WhatsApp + estilos de los selectores del checkout (se inyectan acá para no tocar styles.css).
    document.head.insertAdjacentHTML('beforeend', `<style>
        .whatsapp-float { position: fixed; right: 22px; bottom: 22px; z-index: 9000; width: 56px; height: 56px; border-radius: 50%; background: #25D366; display: flex; align-items: center; justify-content: center; box-shadow: 0 6px 18px rgba(0,0,0,.35); transition: transform .15s; }
        .whatsapp-float:hover { transform: scale(1.08); }
        .whatsapp-float svg { width: 30px; height: 30px; fill: #fff; }
        @media screen and (max-width: 768px) { .whatsapp-float { right: 14px; bottom: 14px; width: 52px; height: 52px; } }
        .input-group select { width: 100%; background-color: #0a0f12; border: 1px solid rgba(255,255,255,0.08); padding: 12px 15px; border-radius: 8px; color: #fff; font-size: 14px; }
        .input-group select:focus { outline: none; border-color: var(--accent-green); }
        .input-group select:disabled { opacity: .55; cursor: not-allowed; }
    </style>`);
    document.body.insertAdjacentHTML('beforeend', `
        <a class="whatsapp-float" href="${waLink}" target="_blank" rel="noopener" aria-label="Escribinos por WhatsApp" title="Escribinos por WhatsApp">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM8 11a1.3 1.3 0 1 1 0-2.600A1.3 1.3 0 0 1 8 11zm4 0a1.3 1.3 0 1 1 0-2.600A1.3 1.3 0 0 1 12 11zm4 0a1.3 1.3 0 1 1 0-2.600A1.3 1.3 0 0 1 16 11z"/></svg>
        </a>`);

    if (typeof initCart === 'function') {
        initCart();
    }
})();