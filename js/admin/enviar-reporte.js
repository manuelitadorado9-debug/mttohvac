'use strict';
/* POST /api/enviar-reporte
   Envía por correo (con Resend, plan gratuito) el PDF de un informe de mantenimiento.

   Variables de entorno en Vercel (Settings > Environment Variables):
     RESEND_API_KEY   (obligatoria)  clave de https://resend.com/api-keys
     EMAIL_FROM       (para producción) remitente, ej: Informes HVAC <reportes@tuempresa.com>
                                     (el dominio debe estar verificado en Resend)
     EMAIL_REPLY_TO   (opcional)     a dónde llegan las respuestas del cliente
     EMAIL_BCC        (opcional)     copia oculta interna (uno o varios, separados por coma)
     EMAIL_TEST_TO    (opcional)     MODO PRUEBA: todos los correos se envían solo a esta dirección
     COMPANY_NAME     (opcional)     nombre al pie del correo
   Opcionales: SUPABASE_URL y SUPABASE_SERVICE_KEY (si no existen se usa la llave pública de la app) y R2_PUBLIC_BASE (solo para informes pesados). */

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const list = v => String(v || '').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);

// Solo permite el envío a administradores con sesión válida (misma validación que usa Configuración Operativa).
async function sesionValida(auth) {
  // Si no existen las variables de Vercel, se usan la dirección y la llave PÚBLICA (anon) del proyecto, las mismas que ya usa la app en el navegador.
  const url = process.env.SUPABASE_URL || 'https://ahmicbkxpudqafbiuiav.supabase.co';
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFobWljYmt4cHVkcWFmYml1aWF2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM3MzAzNjAsImV4cCI6MjEwOTMwNjM2MH0.PkzGSE948meZUTinKaexHqWaTKu1Srh2gm0V7JpwZdc';
  if (!auth || !auth.p_admin_id || !auth.p_hash) return { ok: false, status: 401, error: 'Sesión no válida. Cierra sesión y vuelve a entrar.' };
  try {
    const r = await fetch(`${url}/rest/v1/rpc/ops_config_get`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_admin_id: String(auth.p_admin_id), p_hash: String(auth.p_hash) })
    });
    return r.ok ? { ok: true } : { ok: false, status: 401, error: 'Sesión de administrador no válida. Cierra sesión y vuelve a entrar.' };
  } catch (e) { return { ok: false, status: 502, error: 'No se pudo validar la sesión.' }; }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método no permitido.' });

  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  // Sin EMAIL_FROM se usa el remitente de prueba de Resend (solo entrega a tu propio correo, ver EMAIL_TEST_TO).
  const from = String(process.env.EMAIL_FROM || '').trim() || 'Informes HVAC <onboarding@resend.dev>';
  if (!apiKey) return res.status(503).json({ ok: false, error: 'Falta configurar RESEND_API_KEY en Vercel (ver EMAIL_SETUP.md).' });

  const b = req.body || {};
  const ses = await sesionValida(b.auth);
  if (!ses.ok) return res.status(ses.status).json({ ok: false, error: ses.error });

  // --- Validaciones ---
  let to = list(b.to);
  if (!to.length || to.length > 5 || to.some(e => !EMAIL_RE.test(e))) return res.status(400).json({ ok: false, error: 'Correo(s) del destinatario no válido(s).' });
  let subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  const message = String(b.message || '').slice(0, 5000);
  if (!subject || !message) return res.status(400).json({ ok: false, error: 'Falta el asunto o el texto del correo.' });
  const fileName = String(b.fileName || 'Informe.pdf').replace(/[^\w.\- ]+/g, '_').slice(0, 120);
  if (!/\.pdf$/i.test(fileName)) return res.status(400).json({ ok: false, error: 'El adjunto debe ser un PDF.' });

  const attachment = { filename: fileName };
  if (b.pdfBase64) {
    const data = String(b.pdfBase64);
    if (data.length > 4_000_000 || !/^[A-Za-z0-9+/=]+$/.test(data)) return res.status(400).json({ ok: false, error: 'PDF inválido o demasiado grande para enviarlo directo.' });
    attachment.content = data;
  } else if (b.pdfUrl) {
    const base = String(process.env.R2_PUBLIC_BASE || '').replace(/\/+$/, '');
    if (!base || !String(b.pdfUrl).startsWith(base + '/')) return res.status(400).json({ ok: false, error: 'La URL del PDF no pertenece al almacenamiento de la app.' });
    attachment.path = String(b.pdfUrl);
  } else return res.status(400).json({ ok: false, error: 'No se recibió el PDF.' });

  // --- Modo prueba: todo se redirige a una sola dirección ---
  const testTo = String(process.env.EMAIL_TEST_TO || '').trim();
  if (testTo) { subject = '[PRUEBA] ' + subject; to = [testTo]; }

  const company = esc(process.env.COMPANY_NAME || 'Alejandro Faccini y Compañía S.A.S.');
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#1a2433;max-width:620px">`
    + esc(message).replace(/\r?\n/g, '<br>')
    + `<hr style="border:none;border-top:1px solid #e2e8f0;margin:22px 0 10px">`
    + `<p style="font-size:12px;color:#64748b;margin:0">El informe va adjunto en formato PDF. · ${company}</p></div>`;

  const payload = { from, to, subject, html, text: message, attachments: [attachment] };
  const bcc = list(process.env.EMAIL_BCC).filter(e => EMAIL_RE.test(e));
  if (bcc.length && !testTo) payload.bcc = bcc;
  const reply = String(process.env.EMAIL_REPLY_TO || '').trim();
  if (EMAIL_RE.test(reply)) payload.reply_to = reply;

  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  if (b.idempotencyKey) headers['Idempotency-Key'] = String(b.idempotencyKey).slice(0, 200);

  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers, body: JSON.stringify(payload) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      let msg = j && j.message ? String(j.message) : 'Resend rechazó el envío (' + r.status + ').';
      if (/domain.*not verified|verify a domain|only send testing emails/i.test(msg)) msg = 'El dominio del remitente aún no está verificado en Resend (o estás en modo prueba). ' + msg;
      return res.status(r.status >= 500 ? 502 : 400).json({ ok: false, error: msg });
    }
    return res.status(200).json({ ok: true, id: j.id, testMode: !!testTo });
  } catch (e) {
    return res.status(502).json({ ok: false, error: 'No se pudo conectar con Resend.' });
  }
}
