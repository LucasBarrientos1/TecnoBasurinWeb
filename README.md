# TecnoBasurin con base de datos

## 1. Base de datos compartida (Supabase, gratis)
1. Crear un proyecto en supabase.com. Como clave de la base usá una **frase de 4 palabras** (ej: `tres-gatos-verdes-lunes`): fácil de recordar y difícil de adivinar.
2. SQL Editor > pegar `schema.sql` > Run. Es el esquema **completo y actual**: si empezás de cero, no hace falta ninguna migración.
   Si ya tenés la base creada, ejecutá las migraciones que te falten, **en este orden y una sola vez cada una, antes de subir el servidor nuevo**:

   | Orden | Archivo | Qué agrega |
   |---|---|---|
   | 1 | `migracion-admin.sql` | Columna `rol` y el primer administrador (cambiar el correo por el tuyo) |
   | 2 | `migracion-comunidad.sql` | Columna `avatar` (foto de perfil) |
   | 3 | `migracion-pagos.sql` | `localidad`, `pago_id` y `pago_estado` en `pedidos` |
   | 4 | `migracion-gestion.sql` | `productos.activo`, tabla `auditoria` e índices de pedidos |
3. Invitar a los compañeros: Organization > Team (o Project Settings > Members) con el correo de cada uno. Cada uno entra con su propia cuenta y ve/edita las tablas en **Table Editor**, sin compartir la clave.

## 2. Servidor
```
npm install
cp .env.example .env     # completar DATABASE_URL y JWT_SECRET
npm start                # http://localhost:3000
```
Cada compañero que quiera correr el sitio usa su propio `.env` (con la misma DATABASE_URL). `.env` no se sube a GitHub.

## 3. Qué guarda cada formulario
| Formulario | Tabla |
|---|---|
| Registro | usuarios (contraseña con hash bcrypt) |
| Login | lee usuarios, devuelve sesión |
| Recuperar contraseña | recuperaciones (token de un solo uso; el enlace se envía por correo) |
| Contacto | contactos |
| Checkout | pedidos + pedido_items (precio calculado en el servidor) |
| Panel | panel_estado (por usuario) |
| Mis pedidos | lee pedidos + pedido_items del usuario; cancelar cambia `pedidos.estado` |
| Mi perfil | usuarios (nombre, contraseña) y elimina la cuenta |
| Administración (solo admin) | usuarios.rol, pedidos.estado, productos, auditoria |

El sitio ahora se abre desde `http://localhost:3000` (no con doble clic en el .html).

## 4. Publicarlo en internet (Supabase + Render, gratis)
Supabase guarda la base de datos, pero **no ejecuta servidores Node/Express**. El `server.js` se publica en Render y se conecta a Supabase.

1. **Subir el proyecto a GitHub** (el `.gitignore` ya excluye `.env` y `node_modules`).
2. **Copiar la URL del pooler de Supabase**: en el proyecto, botón **Connect** > pestaña *Connection string* > **Session pooler**. Reemplazar `[YOUR-PASSWORD]` por la clave de la base.
   La conexión directa (`db.xxxx.supabase.co`) solo funciona por IPv6 y Render no la alcanza: usar siempre la del pooler.
3. **Crear el servicio en Render** (render.com, entrar con GitHub): *New* > *Web Service* > elegir el repo.
   - Runtime: Node · Build command: `npm install` · Start command: `npm start` · Plan: Free
   - En *Environment* agregar: `DATABASE_URL` (la del paso 2), `DB_SSL=true`, `JWT_SECRET` (resultado de `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`).
   - No hace falta `PORT`: Render lo pone solo.
4. *Create Web Service*. En 2-3 minutos queda en `https://<nombre>.onrender.com`.

En el plan gratis Render "duerme" el servicio tras 15 min sin visitas; la primera carga después tarda unos 30-50 segundos.


## 5. Administradores
1. Ejecutá `migracion-admin.sql` en Supabase (SQL Editor) una sola vez, cambiando el correo por el tuyo. Eso agrega la columna `rol` y te convierte en el primer admin.
2. Cerrar sesión y volver a entrar: aparece **Administración** en el menú (solo para admins). El servidor consulta el rol en la base en cada pedido, así que quitarlo tiene efecto inmediato.
3. La pantalla tiene cuatro pestañas: *Ventas*, *Productos*, *Usuarios* y *Auditoría* (detalladas en la sección 12).

## 6. Foto de perfil y comunidad
1. Ejecutá `migracion-comunidad.sql` en Supabase (una sola vez) ANTES de subir el servidor nuevo: agrega la columna `avatar` a `usuarios`.
2. En **Mi Panel** hay cuatro pestañas: *Mi contenedor*, *Comunidad* (totales, ranking y nuevos miembros), *Mis pedidos* (sección 11) y *Mi perfil* (foto entre 8 avatares predeterminados, nombre, contraseña y eliminar cuenta; sección 11).
3. Los avatares son archivos fijos en `public/Imagen/avatares/` (nadie sube imágenes). Para agregar uno: sumá el `.svg` ahí y su id a `AVATARES` en `server.js` y en `public/js/panel.js`.

## 7. Correos de confirmación de reserva (Brevo)
Al crear un pedido, el servidor envía un mail de confirmación al correo del solicitante (`mailer.js`). Se usa la **API HTTP de Brevo** porque los servicios en la nube suelen bloquear o limitar los puertos SMTP (Render gratis los bloquea), así que una API por HTTPS es más confiable que nodemailer con Gmail/Outlook. En Vercel el envío se espera antes de responder (serverless).
1. Crear cuenta en brevo.com (plan gratis: 300 mails por día).
2. **SMTP & API > API Keys**: generar una clave. **Senders**: agregar y verificar el correo remitente.
3. Agregar en `.env` y en Vercel (*Project Settings > Environment Variables*, luego redesplegar): `BREVO_API_KEY`, `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`.
4. Si faltan las variables, el pedido se guarda igual y se registra un aviso en la consola. Si el envío falla, tampoco se cancela el pedido.

## 8. Qué correos envía el sitio
| Cuándo | A quién | Archivo / ruta |
|---|---|---|
| Se crea un pedido | Cliente | `POST /api/pedidos` |
| Se registra una cuenta | Usuario nuevo | `POST /api/registro` |
| Pide recuperar contraseña | Usuario (enlace de 1 hora, un solo uso) | `POST /api/recuperar` + `restablecer.html` |
| Cambia la contraseña | Usuario (aviso) | `POST /api/restablecer` |
| Completa el formulario de contacto | Equipo (con Reply-To al cliente) y copia al cliente | `POST /api/contacto` |
| El admin cambia el estado de un pedido | Cliente | `PUT /api/admin/pedidos/:id/estado` |
| El cliente cancela su pedido | Cliente | `POST /api/mis-pedidos/:id/cancelar` |
| El usuario cambia su contraseña desde Mi perfil | Usuario (aviso) | `PUT /api/perfil/password` |

Variables opcionales: `SITE_URL` (dirección pública del sitio, para los enlaces; en Vercel agregala sin barra final) y `CONTACT_TO_EMAIL` (donde recibís los mensajes de contacto).
Límites anti-abuso: 1 pedido de recuperación por correo por minuto y 1 mensaje de contacto por correo por minuto.

## 9. Pagos con Mercado Pago (Checkout Pro, modo prueba)
Flujo: el checkout crea el pedido (`reservado`) y redirige a Mercado Pago. Al pagar, Mercado Pago avisa al servidor (`POST /api/pagos/webhook`) y además la página `pago-resultado.html` confirma el pago contra Mercado Pago (`POST /api/pagos/confirmar`). Si el pago está aprobado y el importe coincide con el total del pedido, el pedido pasa a `confirmado` y el cliente recibe un mail. Es idempotente: no se manda el mail dos veces.
1. Ejecutar **una vez** `migracion-pagos.sql` en Supabase (agrega `localidad`, `pago_id` y `pago_estado` a `pedidos`) **antes** de subir el servidor.
2. Crear una aplicación en Mercado Pago Developers (Checkout Pro) y copiar el **Access Token de prueba** en la variable `MP_ACCESS_TOKEN` (local y Vercel).
3. `SITE_URL` debe ser la dirección pública con **https**: sin https, Mercado Pago no devuelve al comprador al sitio ni manda el webhook (en `http://localhost` el pago funciona pero el pedido no se actualiza solo).
Para pasar a cobros reales habría que usar las credenciales de producción.

## 10. Direcciones (API Georef Argentina) y WhatsApp
- El checkout carga provincias y localidades desde Georef (API oficial y gratuita) a través de `GET /api/georef/provincias` y `GET /api/georef/localidades?provincia=ID`. Si Georef no responde, los campos pasan a ser de texto y la compra no se bloquea.
- El botón flotante de WhatsApp y el enlace del pie de página están en `public/js/layout.js`. El número se cambia en la constante `WHATSAPP_NUMERO` (formato internacional, solo dígitos).

## 11. Mis pedidos y Mi perfil (Mi Panel)
**Mis pedidos** (`GET /api/mis-pedidos`): lista las últimas 50 reservas hechas con la **sesión iniciada**, con su estado y su pago.
- *Pagar ahora*: aparece en los pedidos `reservado` sin pago aprobado; vuelve a abrir Mercado Pago con el mismo pedido (`POST /api/pagos/preferencia`).
- *Cancelar* (`POST /api/mis-pedidos/:id/cancelar`): solo si el pedido es propio, sigue `reservado` y no tiene un pago aprobado. Si no, responde 409 y se pide escribir desde Contacto. El cliente recibe el mail de cancelación.
- Solo aparecen los pedidos hechos con sesión iniciada. Los hechos como invitado no se asocian por correo: el correo no se verifica, y así nadie puede ver compras ajenas registrándose con un mail que no es suyo.

**Mi perfil**:
- Cambiar nombre (`PUT /api/perfil`): renueva el token de sesión porque este lleva el nombre.
- Cambiar contraseña (`PUT /api/perfil/password`): pide la actual, exige 8 caracteres o más y distinta de la anterior, anula los enlaces de recuperación pendientes y avisa por correo. Si la actual es incorrecta responde 403 (no 401, porque el navegador cierra la sesión ante un 401).
- Eliminar cuenta (`DELETE /api/perfil`): pide la contraseña. Borra la cuenta, sus solicitudes de recuperación y el estado de su panel. **Los pedidos se conservan** como registro de ventas, sin vincularse al usuario (`usuario_id` queda vacío). El único administrador no puede eliminarse: primero hay que darle el rol a otra persona.

## 12. Administración: ventas, productos, usuarios y auditoría
- **Ventas**: filtros por texto (pedido, nombre o correo), estado y rango de fechas (en hora argentina), con paginación de 20 pedidos (`GET /api/admin/ventas?estado=&q=&desde=&hasta=&page=&limit=`; máximo 100 por página). **Exportar CSV** descarga los pedidos que coinciden con el filtro (`GET /api/admin/ventas.csv`, hasta 5000 filas, separador `;` y acentos correctos en Excel). Las celdas que empiezan con `=`, `+`, `-` o `@` se neutralizan para que Excel no las ejecute como fórmulas.
- **Productos**: alta, edición de nombre y precio, activar/desactivar y eliminar (`/api/admin/productos`). El servidor cobra el precio de la tabla `productos`. Un producto desactivado no se puede comprar (`/api/pedidos` responde "Ese producto ya no está disponible."). Los pedidos ya hechos no cambian, porque guardan su propia copia del nombre y el precio.
  - El sitio pide los precios vigentes a `GET /api/productos` (público, solo activos): la página del producto, el carrito y el checkout se actualizan solos, y el carrito descarta productos que ya no se venden.
  - Hoy la página `producto.html` muestra un solo producto, el "Contenedor Automatizado TecnoBasurin V1" (constante `PRODUCTO_NOMBRE` en `public/js/cart.js`). Cambiarle el precio o desactivarlo se refleja en el sitio. Si se le cambia el nombre, hay que actualizar también esa constante. Los productos nuevos quedan en la base, pero todavía no hay una página de catálogo que los muestre.
- **Usuarios**: dar o quitar el rol de administrador (nadie puede quitárselo a sí mismo).
- **Auditoría** (`GET /api/admin/auditoria`): registro paginado de quién hizo cada cambio: roles, estados de pedidos, alta/edición/baja de productos y exportaciones de ventas. Los registros no se borran al eliminar una cuenta: conservan el nombre de quien actuó.

## 13. Pruebas automáticas
```
node --test tests/gestion_test.js
```
No necesitan base de datos ni internet: reemplazan `pg` por una base falsa y no envían correos. Comprueban permisos (401/403), filtros y paginación de ventas, el CSV, productos, auditoría, Mis pedidos y Mi perfil (19 pruebas). No validan la sintaxis SQL real: eso se comprueba al ejecutar `migracion-gestion.sql` y usar el sitio con Supabase.

## 14. Errores de la API
Todas las respuestas de error son JSON (`{ "error": "mensaje" }`), incluso si el cuerpo de la petición está mal formado (400) o es demasiado grande (413): hay un manejador de errores al final de `server.js`.
