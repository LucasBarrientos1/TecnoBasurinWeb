/* ==========================================================================
   VALIDACIONES DEL FORMULARIO DE RESERVA
   --------------------------------------------------------------------------
   Este archivo se usa en DOS lugares con las mismas reglas:
     1. En el navegador (checkout.html lo carga con <script>): muestra los
        errores mientras la persona escribe.
     2. En el servidor (server.js lo carga con require): vuelve a revisar todo,
        porque cualquiera podría llamar a la API salteándose el formulario.
   Cada validador recibe el texto escrito y devuelve un objeto:
     { ok: true,  valor: 'texto normalizado' }   si está bien
     { ok: false, error: 'mensaje para mostrar' } si hay que corregirlo
   "Normalizado" quiere decir limpio y con formato uniforme (ej: el CUIT
   siempre se guarda como 20-12345678-9, sin importar cómo lo escribieron).
   ========================================================================== */
(function (raiz) {
    'use strict';

    // Atajos para armar las respuestas y no repetir el mismo objeto en cada validador.
    const bien = valor => ({ ok: true, valor });
    const mal = error => ({ ok: false, error });

    // Convierte cualquier valor a texto, saca espacios de los bordes y junta los espacios repetidos.
    // Así "  Juan    Pérez " queda "Juan Pérez" antes de validar.
    function limpiar(v) {
        return (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim();
    }

    // Deja solamente los dígitos de un texto ("20-12.345.678-9" -> "20123456789").
    function soloDigitos(v) {
        return limpiar(v).replace(/\D/g, '');
    }

    // ---------- Nombre y apellido ----------
    // Acepta letras (con tildes y ñ), espacios, apóstrofos y guiones, por ejemplo "María José O'Neill-Pérez".
    // Pide al menos dos palabras para que figure nombre y apellido en el envío.
    function nombre(v) {
        const s = limpiar(v);
        if (!s) return mal('Ingresá tu nombre y apellido.');
        if (s.length < 3) return mal('Escribí nombre y apellido.');
        if (s.length > 100) return mal('El nombre no puede superar los 100 caracteres.');
        if (!/^[A-Za-zÀ-ÖØ-öø-ÿ' -]+$/.test(s)) return mal('Usá solo letras, espacios, apóstrofos o guiones.');
        if (s.split(' ').filter(p => /[A-Za-zÀ-ÖØ-öø-ÿ]{2,}/.test(p)).length < 2) return mal('Escribí nombre y apellido.');
        return bien(s);
    }

    // ---------- CUIT / CUIL: dígito verificador ----------
    // Algoritmo oficial de AFIP: se multiplican los primeros 10 dígitos por 5,4,3,2,7,6,5,4,3,2,
    // se suma todo y se calcula 11 - (suma % 11). Si da 11 el dígito es 0; si da 10 el número no es válido.
    // Devuelve true si el último dígito coincide con el calculado.
    function cuitValido(digitos) {
        const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
        const suma = pesos.reduce((acc, peso, i) => acc + peso * Number(digitos[i]), 0);
        let verificador = 11 - (suma % 11);
        if (verificador === 11) verificador = 0;
        if (verificador === 10) return false;
        return verificador === Number(digitos[10]);
    }

    // ---------- DNI o CUIT/CUIL ----------
    // Se puede escribir con o sin puntos, guiones o espacios.
    //   - 7 u 8 dígitos  -> DNI (mínimo 1.000.000). Se guarda solo con dígitos: "30123456".
    //   - 11 dígitos     -> CUIT/CUIL. Se controla el prefijo y el dígito verificador.
    //                       Se guarda con guiones: "20-30123456-7".
    function documento(v) {
        const s = limpiar(v);
        if (!s) return mal('Ingresá tu DNI o CUIT.');
        if (!/^[\d.\- ]+$/.test(s)) return mal('Usá solo números (podés separarlos con puntos o guiones).');
        const d = soloDigitos(s);
        if (d.length === 7 || d.length === 8) {
            if (Number(d) < 1000000) return mal('El DNI no es válido.');
            return bien(d);
        }
        if (d.length === 11) {
            const prefijos = ['20', '23', '24', '25', '26', '27', '30', '33', '34'];
            if (!prefijos.includes(d.slice(0, 2))) return mal('El CUIT/CUIL debe empezar con 20, 23, 24, 27, 30, 33 o 34.');
            if (!cuitValido(d)) return mal('El CUIT/CUIL no es válido: revisá el último dígito.');
            return bien(`${d.slice(0, 2)}-${d.slice(2, 10)}-${d.slice(10)}`);
        }
        return mal('El DNI tiene 7 u 8 números y el CUIT/CUIL tiene 11.');
    }

    // ---------- Teléfono argentino ----------
    // Acepta las formas habituales y las lleva todas a "código de área + número" (10 dígitos):
    //   +54 9 381 529-4612   ·   0381 15 529-4612   ·   381 5294612   ·   (011) 4567-8901
    // Pasos: se quitan los prefijos internacionales (+54 y el 9 de celulares) y el 0 de larga distancia.
    // Si quedan 12 dígitos, se busca el "15" de celular justo después del código de área (de 2, 3 o 4 cifras).
    function telefono(v) {
        const s = limpiar(v);
        if (!s) return mal('Ingresá un teléfono de contacto.');
        if (!/^\+?[\d\s()\-.]+$/.test(s)) return mal('Usá solo números, espacios, guiones o paréntesis.');
        let d = soloDigitos(s);
        if (d.startsWith('54') && d.length >= 12) d = d.slice(2);    // código de país
        if (d.startsWith('9') && d.length === 11) d = d.slice(1);    // 9 de celular en formato internacional
        if (d.startsWith('0')) d = d.slice(1);                       // 0 de larga distancia
        if (d.length === 12) {
            for (const largoArea of [2, 3, 4]) {
                if (d.slice(largoArea, largoArea + 2) === '15') {
                    d = d.slice(0, largoArea) + d.slice(largoArea + 2);
                    break;
                }
            }
        }
        if (d.length !== 10) return mal('Escribí código de área y número (10 dígitos en total), ej: 381 5294612.');
        if (/^(\d)\1+$/.test(d)) return mal('El teléfono no es válido.');   // descarta 1111111111 y similares
        return bien(d);
    }

    // ---------- Correo electrónico ----------
    // Algo@dominio.extensión, sin espacios, con una extensión de al menos 2 letras y sin puntos dobles.
    function email(v) {
        const s = limpiar(v).toLowerCase();
        if (!s) return mal('Ingresá tu correo electrónico.');
        if (s.length > 150) return mal('El correo no puede superar los 150 caracteres.');
        if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(s) || s.includes('..')) return mal('El correo no es válido, ej: nombre@correo.com.');
        return bien(s);
    }

    // ---------- Calle y número ----------
    // Tiene que haber letras (el nombre de la calle) y una altura numérica, o "S/N" si no tiene número.
    function calle(v) {
        const s = limpiar(v);
        if (!s) return mal('Ingresá la calle y el número.');
        if (s.length > 150) return mal('La dirección no puede superar los 150 caracteres.');
        if (!/[A-Za-zÀ-ÿ]{2,}/.test(s)) return mal('Falta el nombre de la calle.');
        if (!/\d/.test(s) && !/\bs\s*\/\s*n\b/i.test(s)) return mal('Falta la altura (número). Si no tiene, escribí "S/N".');
        if (!/^[A-Za-zÀ-ÿ0-9 .,°º'#/\-]+$/.test(s)) return mal('La dirección tiene caracteres no permitidos.');
        return bien(s);
    }

    // ---------- Piso / Departamento (opcional) ----------
    // Puede quedar vacío. Si se completa: letras, números, espacios y los signos ° º / - .
    function depto(v) {
        const s = limpiar(v);
        if (!s) return bien('');
        if (s.length > 30) return mal('Máximo 30 caracteres.');
        if (!/^[A-Za-zÀ-ÿ0-9 °º/\-.]+$/.test(s)) return mal('Usá solo letras y números, ej: 2B o PB.');
        return bien(s);
    }

    // ---------- Provincia y localidad ----------
    // Vienen de un selector (o de un campo de texto si la API de Georef no respondió): solo se exige que no estén vacías.
    function requerido(etiqueta, max) {
        return v => {
            const s = limpiar(v);
            if (!s) return mal(`Elegí ${etiqueta}.`);
            if (s.length > max) return mal(`Máximo ${max} caracteres.`);
            return bien(s);
        };
    }

    // ---------- Código postal ----------
    // Acepta el código de 4 dígitos (ej: 4000) o el CPA completo de 8 caracteres
    // (letra de la provincia + 4 dígitos + 3 letras, ej: T4000ABC). Se guarda en mayúsculas.
    function cp(v) {
        const s = limpiar(v).toUpperCase().replace(/\s/g, '');
        if (!s) return mal('Ingresá el código postal.');
        if (/^\d{4}$/.test(s)) {
            if (Number(s) < 1000) return mal('El código postal no es válido.');
            return bien(s);
        }
        if (/^[A-HJ-NP-Z]\d{4}[A-Z]{3}$/.test(s)) return bien(s);
        return mal('Usá 4 números (ej: 4000) o el CPA completo (ej: T4000ABC).');
    }

    // Reglas de cada campo del pedido, con el mismo nombre que usa la API.
    const reglas = {
        nombre, documento, telefono, email,
        calle, depto,
        provincia: requerido('una provincia', 60),
        localidad: requerido('una localidad', 100),
        cp
    };

    // Valida todos los campos de una vez. Recibe { nombre: '...', documento: '...', ... }
    // y devuelve { ok, valores, errores }: "valores" trae los datos normalizados y
    // "errores" un mensaje por cada campo que falló (vacío si todo está bien).
    function validarPedido(datos) {
        const valores = {};
        const errores = {};
        for (const [campo, regla] of Object.entries(reglas)) {
            const r = regla(datos ? datos[campo] : '');
            if (r.ok) valores[campo] = r.valor;
            else errores[campo] = r.error;
        }
        return { ok: Object.keys(errores).length === 0, valores, errores };
    }

    const Validaciones = { reglas, validarPedido, cuitValido };

    // En Node (servidor) se exporta con module.exports; en el navegador queda como window.Validaciones.
    if (typeof module !== 'undefined' && module.exports) module.exports = Validaciones;
    else raiz.Validaciones = Validaciones;
})(typeof window !== 'undefined' ? window : this);
