# Envío de informes por correo (Resend, plan gratuito)

## MODO PRUEBA (para empezar hoy, sin dominio)
1. Crea tu cuenta en https://resend.com (con el correo donde quieres recibir las pruebas).
2. **API Keys → Create API Key** (permiso "Sending access") y copia la clave `re_...`.
3. En **Vercel → Settings → Environment Variables** crea solo estas 2:

| Nombre | Valor |
|---|---|
| `RESEND_API_KEY` | la clave `re_...` |
| `EMAIL_TEST_TO` | el mismo correo con el que creaste la cuenta de Resend |

4. **Deployments → ⋯ → Redeploy**.
5. En la app: Configuración → Envío de informes por correo → **Manual** → pulsa «Guardar para todos». Abre una orden terminada y pulsa **Enviar por correo**.
6. El correo llega a `EMAIL_TEST_TO` con el asunto "[PRUEBA] ...", sin importar el correo del cliente.

## PASAR A PRODUCCIÓN (cuando el dominio esté verificado)
Agrega `EMAIL_FROM` = `Informes HVAC <reportes@tuempresa.com>`, **borra `EMAIL_TEST_TO`** y haz Redeploy. Los pasos del dominio están más abajo.

---
## Qué hace
- En **Configuración → Accesos y facturación → Envío de informes por correo** eliges: **Desactivado**, **Manual** o **Automático**, y editas el asunto y el texto del correo.
- **Manual:** en la lista de órdenes terminadas aparece el botón verde **Enviar por correo**. Te muestra el correo del cliente (puedes cambiarlo) y envía el PDF adjunto.
- **Automático:** cada vez que se genera el informe PDF de una orden terminada, se envía solo al correo del cliente (una vez por orden y tipo de informe; para reenviar usa el botón verde).
- El correo se toma del campo **Email** de la ficha del cliente. Si el cliente no tiene correo, el automático avisa y no envía.
- Gratis: 3.000 correos al mes, máximo 100 por día.

## Pasos (una sola vez)
1. Crea una cuenta en https://resend.com
2. **Domains → Add Domain** → escribe el dominio de la empresa (ej. `tuempresa.com`). Resend te muestra 2–3 registros DNS: envíaselos a quien administre el dominio para que los cree. Luego pulsa **Verify**.
3. **API Keys → Create API Key** (permiso "Sending access") y copia la clave (empieza con `re_`).
4. En **Vercel → tu proyecto → Settings → Environment Variables** crea:

| Nombre | Valor | Obligatoria |
|---|---|---|
| `RESEND_API_KEY` | la clave `re_...` | Sí |
| `EMAIL_FROM` | `Informes HVAC <reportes@tuempresa.com>` | Sí (producción) |
| `EMAIL_REPLY_TO` | correo donde quieres recibir las respuestas | No |
| `EMAIL_BCC` | correo interno que recibe copia oculta de cada envío | No |
| `EMAIL_TEST_TO` | tu correo (MODO PRUEBA: todo se envía solo ahí) | No |

5. **Deployments → ⋯ → Redeploy** para que tome las variables.

## Notas
- Informes con muchas fotos (más de ~3 MB) se suben temporalmente a R2 (ya lo tienes configurado para las fotos; necesita `R2_PUBLIC_BASE`). Si R2 no está configurado, solo se envían informes livianos.
- Solo administradores con sesión válida pueden enviar (el servidor lo verifica).
- El registro de "ya enviado" se guarda en el navegador de quien envía.
