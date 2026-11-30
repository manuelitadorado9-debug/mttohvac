/* ===== Envío de informes por correo (Resend vía /api/enviar-reporte) =====
   Configuración → "Envío de informes por correo":
     Desactivado · Manual (botón "Enviar por correo" en cada orden terminada) · Automático (al generar el informe).
   El correo del cliente se toma del catálogo de clientes (campo Email). */
(function () {
  'use strict';
  const FINISHED = ['COMPLETED', 'BILLED'];
  const TYPE_LABEL = { REVISION: 'Revisión / Diagnóstico', PREVENTIVO: 'Mantenimiento preventivo', CORRECTIVO: 'Mantenimiento correctivo' };
  const SENT_KEY = 'HVAC_EMAIL_SENT_LOG';
  const DEFAULT_SUBJECT = 'Informe de {tipo} – Orden {orden}';
  const DEFAULT_BODY = 'Estimado(a) {cliente}:\n\nAdjuntamos el informe de {tipo} correspondiente a la orden {orden}, realizado el {fecha}.\n\nQuedamos atentos a cualquier inquietud.\n\nCordialmente,\nAlejandro Faccini y Compañía S.A.S.';
  let busy = false;

  const toast = (m, t) => { if (typeof window.showToast === 'function') window.showToast(m, t); else console.log('[Correo]', m); };
  const cfg = () => { try { return typeof hvacReadAppFeatureSettings === 'function' ? hvacReadAppFeatureSettings() : {}; } catch (_) { return {}; } };
  const mode = () => { const m = cfg().emailMode; return m === 'auto' || m === 'manual' ? m : 'off'; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // "Terminada" según la misma regla que muestra la app en la columna Estado (con respaldo al estado guardado).
  const isFinished = o => {
    if (!o) return false;
    try { if (typeof hvacOrderState === 'function' && FINISHED.includes(hvacOrderState(o))) return true; } catch (_) {}
    return FINISHED.includes(String(o.status || '').toUpperCase());
  };
  const findOrder = id => { const l = (typeof workOrders !== 'undefined' && Array.isArray(workOrders)) ? workOrders : []; return l.find(o => String(o.id) === String(id)); };

  function clientOf(order) {
    const cat = (typeof clientsCatalog !== 'undefined' && Array.isArray(clientsCatalog)) ? clientsCatalog : [];
    return (order.clientId != null && cat.find(c => c && String(c.id) === String(order.clientId)))
      || cat.find(c => c && (c.name === order.client || c.name === order.clientName)) || null;
  }
  const validMail = e => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/.test(e);
  const splitMails = s => String(s || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  const clientEmails = order => splitMails((clientOf(order) || {}).email).filter(validMail);
  const clientName = order => { const c = clientOf(order); return (c && c.name) || order.client || order.clientName || 'Cliente'; };

  const fill = (tpl, order, typeKey) => String(tpl || '')
    .replace(/\{cliente\}/g, clientName(order))
    .replace(/\{orden\}/g, String(order.id))
    .replace(/\{tipo\}/g, TYPE_LABEL[typeKey] || typeKey)
    .replace(/\{fecha\}/g, String(order.date || '—'))
    .replace(/\{tecnico\}/g, String(order.technician || ''));

  // Registro local de envíos (evita repetir el automático y avisa en el manual)
  const readLog = () => { try { return JSON.parse(localStorage.getItem(SENT_KEY) || '{}') || {}; } catch (_) { return {}; } };
  const logKey = (order, typeKey) => String(order.id) + '|' + typeKey;
  const markSent = async (order, typeKey, to) => {
    // 1. Log local (respaldo inmediato)
    try { const l = readLog(); l[logKey(order, typeKey)] = { at: Date.now(), to }; localStorage.setItem(SENT_KEY, JSON.stringify(l)); } catch (_) {}
    // 2. Guardar en el payload de la orden en Supabase para que todos los admins lo vean
    try {
      const entry = { at: new Date().toISOString(), to, type: typeKey };
      // Actualizar la orden en memoria
      const ord = findOrder(order.id);
      if (ord) {
        const prev = (ord.emailLog && typeof ord.emailLog === 'object') ? ord.emailLog : {};
        ord.emailLog = { ...prev, [typeKey]: entry };
        if (typeof cloudSaveOrder === 'function') await cloudSaveOrder(ord, { quiet: true });
      }
    } catch (_) {}
    refreshEmailViews();
  };

  // Repinta los lugares donde se ve el estado de envío: dashboard, Histórico y Avance y la ventana Revisar.
  function refreshEmailViews() {
    try { if (typeof renderDashOrdersPage === 'function') renderDashOrdersPage(); } catch (_) {}
    try {
      const h = document.getElementById('view-admin-history');
      if (h && !h.classList.contains('hidden') && typeof renderHistoryModule === 'function') renderHistoryModule();
    } catch (_) {}
    try { window.hvacEmailRefreshHubChip(); } catch (_) {}
  }

  // Chip de estado del correo dentro de la ventana «Revisar» (junto al título de la orden)
  window.hvacEmailRefreshHubChip = function () {
    const sub = document.getElementById('hub-order-subtitle');
    if (!sub) return;
    let box = document.getElementById('hub-email-chip');
    if (!box) {
      box = document.createElement('div');
      box.id = 'hub-email-chip';
      box.style.marginTop = '4px';
      sub.insertAdjacentElement('afterend', box);
    }
    const id = (typeof currentExecOrderId !== 'undefined') ? currentExecOrderId : null;
    const o = id != null ? findOrder(id) : null;
    box.innerHTML = o && typeof window.hvacEmailChipHtml === 'function' ? window.hvacEmailChipHtml(o) : '';
  };
  // Leer el estado: primero del objeto orden (Supabase), luego del log local
  const wasSent = (order, typeKey) => {
    if (order && order.emailLog && order.emailLog[typeKey]) return order.emailLog[typeKey];
    return readLog()[logKey(order, typeKey)] || null;
  };

  // Chip visual de estado de correo — se inserta en la fila de cada orden
  window.hvacEmailChipHtml = function (order) {
    if (typeof mode === 'function' && mode() === 'off') return '';
    // Buscar cualquier envío registrado (cualquier tipo)
    const log = (order && order.emailLog && typeof order.emailLog === 'object') ? order.emailLog : {};
    const localLog = readLog();
    const types = ['PREVENTIVO', 'CORRECTIVO', 'REVISION'];
    let entry = null;
    for (const t of types) {
      entry = log[t] || localLog[logKey(order, t)] || null;
      if (entry) break;
    }
    if (entry) {
      const fecha = entry.at ? new Date(entry.at).toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '';
      const title = 'Correo enviado el ' + fecha + (entry.to ? ' a ' + entry.to : '');
      return '<span title="' + title + '" style="display:inline-flex;align-items:center;gap:4px;background:#d1fae5;color:#065f46;border-radius:8px;padding:3px 8px;font-size:10px;font-weight:700;white-space:nowrap"><i class="fa-solid fa-circle-check"></i> Enviado ' + fecha + '</span>';
    }
    return '<span style="display:inline-flex;align-items:center;gap:4px;background:#f1f5f9;color:#94a3b8;border-radius:8px;padding:3px 8px;font-size:10px;font-weight:600;white-space:nowrap"><i class="fa-regular fa-envelope"></i> Sin enviar</span>';
  };

  const toBase64 = blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('No se pudo leer el PDF.'));
    r.readAsDataURL(blob);
  });

  // PDFs grandes (con muchas fotos) no caben en una función de Vercel (límite 4.5 MB): se suben a R2 y el correo toma el archivo de ahí.
  async function uploadToR2(blob, order) {
    const d = new Date();
    const key = 'informes/' + d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(order.id).replace(/[^\w-]+/g, '_') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.pdf';
    const r = await fetch('/api/r2-sign', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, contentType: 'application/pdf' }) });
    if (!r.ok) throw new Error('El PDF es muy grande y el almacenamiento R2 no está disponible (ver R2_SETUP.md).');
    const j = await r.json();
    const put = await fetch(j.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: blob });
    if (!put.ok) throw new Error('No se pudo subir el PDF grande a R2 (revisa la política CORS del bucket).');
    return j.publicUrl;
  }

  async function sendReport(order, typeKey, blob, fileName, recipients) {
    const c = cfg();
    const payload = {
      auth: (typeof window.opsAuth === 'function') ? window.opsAuth() : null,
      to: recipients.join(','),
      subject: fill(c.emailSubject || DEFAULT_SUBJECT, order, typeKey),
      message: fill(c.emailBody || DEFAULT_BODY, order, typeKey),
      fileName,
      idempotencyKey: 'rep-' + order.id + '-' + typeKey + '-' + Date.now().toString(36)
    };
    if (blob.size > 3 * 1024 * 1024) payload.pdfUrl = await uploadToR2(blob, order);
    else payload.pdfBase64 = await toBase64(blob);
    let r;
    try { r = await fetch('/api/enviar-reporte', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); }
    catch (_) { throw new Error('Sin conexión. Inténtalo de nuevo.'); }
    const j = await r.json().catch(() => ({}));
    if (r.status === 404) throw new Error('No existe /api/enviar-reporte. Sube la carpeta api/ a GitHub y espera el despliegue en Vercel.');
    if (!r.ok || !j.ok) throw new Error(j.error || ('Error ' + r.status));
    await markSent(order, typeKey, recipients.join(', '));
    return j;
  }

  // Ventana para confirmar / editar los destinatarios (modo manual)
  function askRecipients(order, typeKey, initial) {
    return new Promise(resolve => {
      const prev = wasSent(order, typeKey);
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:40000;display:flex;align-items:center;justify-content:center;padding:16px';
      ov.innerHTML = '<div style="background:#fff;color:#1a2433;border-radius:16px;max-width:440px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)">'
        + '<h3 style="font-weight:800;font-size:16px;margin:0 0 4px"><i class="fa-solid fa-envelope"></i> Enviar informe por correo</h3>'
        + '<p style="font-size:12px;color:#64748b;margin:0 0 12px">Orden <b>' + esc(order.id) + '</b> · ' + esc(TYPE_LABEL[typeKey] || typeKey) + ' · ' + esc(clientName(order)) + '</p>'
        + (isFinished(order) ? '' : '<p style="font-size:12px;background:#fef3c7;color:#92400e;border-radius:8px;padding:8px;margin:0 0 10px">Esta orden aún no figura como terminada.</p>')
        + (prev ? '<p style="font-size:12px;background:#fef3c7;color:#92400e;border-radius:8px;padding:8px;margin:0 0 10px">Ya se envió el ' + esc(new Date(prev.at).toLocaleString('es-CO')) + ' a ' + esc(prev.to) + '.</p>' : '')
        + '<label style="font-size:12px;font-weight:700">Enviar a (separa varios con coma, máx. 5)</label>'
        + '<input id="hvac-mail-to" type="text" autocomplete="off" style="width:100%;border:1px solid #cbd5e1;border-radius:10px;padding:9px 10px;font-size:14px;margin:4px 0 6px" value="' + esc(initial.join(', ')) + '" placeholder="cliente@empresa.com">'
        + (initial.length ? '' : '<p style="font-size:11px;color:#b45309;margin:0 0 6px">Este cliente no tiene correo guardado. Escríbelo aquí o agrégalo en la ficha del cliente.</p>')
        + '<p id="hvac-mail-err" style="font-size:12px;color:#dc2626;min-height:16px;margin:0 0 8px"></p>'
        + '<div style="display:flex;gap:8px;justify-content:flex-end"><button type="button" id="hvac-mail-cancel" style="padding:9px 14px;border-radius:10px;background:#f1f5f9;font-weight:700;font-size:13px">Cancelar</button>'
        + '<button type="button" id="hvac-mail-ok" style="padding:9px 14px;border-radius:10px;background:#0d9488;color:#fff;font-weight:700;font-size:13px">Generar y enviar</button></div></div>';
      document.body.appendChild(ov);
      const inp = ov.querySelector('#hvac-mail-to'), err = ov.querySelector('#hvac-mail-err');
      const close = v => { ov.remove(); resolve(v); };
      ov.querySelector('#hvac-mail-cancel').onclick = () => close(null);
      ov.querySelector('#hvac-mail-ok').onclick = () => {
        const list = splitMails(inp.value);
        if (!list.length || list.length > 5 || list.some(e => !validMail(e))) { err.textContent = 'Revisa el/los correo(s): deben ser válidos (máximo 5).'; return; }
        close(list);
      };
      setTimeout(() => inp.focus(), 50);
    });
  }

  // Botón "Enviar por correo" (manual) — se inserta en la fila de cada orden terminada
  window.hvacEmailButtonHtml = function (order, safeId) {
    if (mode() === 'off') return '';
    const selectId = 'hvac-report-type-' + safeId;
    return '<button type="button" onclick="hvacEmailOrderReport(\'' + safeId + '\', (document.getElementById(\'' + selectId + '\') || {}).value)" class="ord-btn ord-btn-mail" title="Generar el informe y enviarlo por correo al cliente"><i class="fa-solid fa-envelope"></i> <span>Enviar por correo</span></button>';
  };

  window.hvacEmailOrderReport = async function (orderId, reportType) {
    if (busy) return;
    const order = findOrder(orderId);
    if (!order) return toast('No se encontró la orden ' + orderId + '.', 'error');
    if (typeof window.generateMaintenancePDF !== 'function') return toast('El generador de informes no está disponible. Recarga la página.', 'error');
    const typeKey = window.hvacNormalizeReportType(reportType) || window.hvacOrderReportType(order);
    busy = true;
    try {
      const to = await askRecipients(order, typeKey, clientEmails(order));
      if (!to) return;
      const res = await window.generateMaintenancePDF(order.id, typeKey, { noDownload: true });
      if (!res || !res.blob) throw new Error('No se pudo generar el PDF.');
      toast('Enviando informe a ' + to.join(', ') + '…');
      const j = await sendReport(order, typeKey, res.blob, res.fileName, to);
      toast(j.testMode ? 'Modo prueba: el correo se envió solo a la dirección de prueba.' : 'Informe enviado por correo a ' + to.join(', ') + '.');
    } catch (e) {
      console.error('[Correo]', e);
      toast('No se pudo enviar el correo: ' + (e && e.message ? e.message : e), 'error');
    } finally { busy = false; }
  };

  // Envío automático: lo llama report.js justo después de generar el PDF
  window.hvacEmailAfterReport = async function (order, typeKey, blob, fileName) {
    try {
      if (mode() !== 'auto' || !isFinished(order) || !blob) return;
      if (wasSent(order, typeKey)) return;             // ya se envió automáticamente; para reenviar usa el botón
      const to = clientEmails(order);
      if (!to.length) return toast('Envío automático omitido: el cliente "' + clientName(order) + '" no tiene correo guardado.', 'error');
      toast('Enviando informe por correo a ' + to.join(', ') + '…');
      const j = await sendReport(order, typeKey, blob, fileName, to);
      toast(j.testMode ? 'Modo prueba: el correo se envió solo a la dirección de prueba.' : 'Informe enviado por correo a ' + to.join(', ') + '.');
    } catch (e) {
      console.error('[Correo]', e);
      toast('El informe se generó, pero no se pudo enviar el correo: ' + (e && e.message ? e.message : e), 'error');
    }
  };

  // El teléfono puede no haber descargado todavía la preferencia global: se consulta al abrir la app y al volver a ella.
  let lastRefresh = 0;
  async function refreshMode(force) {
    const now = Date.now();
    if (!force && now - lastRefresh < 60000) return;
    lastRefresh = now;
    const before = mode();
    try { if (typeof hvacRefreshSharedAppSettings === 'function') await hvacRefreshSharedAppSettings(); } catch (_) {}
    if (mode() !== before) { try { if (typeof renderDashOrdersPage === 'function') renderDashOrdersPage(); } catch (_) {} }
  }
  setTimeout(() => refreshMode(true), 4000);
  setTimeout(() => refreshMode(true), 15000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshMode(false); });

  // Botón "Enviar por correo" dentro de la ventana "Revisar" (donde está el botón Informe General).
  function syncHubButton() {
    const anchor = document.getElementById('btn-hub-pdf-action');
    if (!anchor) return;
    let b = document.getElementById('btn-hub-email');
    if (!b) {
      b = document.createElement('button');
      b.id = 'btn-hub-email';
      b.type = 'button';
      b.className = 'bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs px-3.5 py-2 rounded-xl flex items-center gap-2 shadow-sm transition';
      b.innerHTML = '<i class="fa-solid fa-envelope"></i> <span>Enviar por correo</span>';
      b.onclick = () => {
        const id = (typeof currentExecOrderId !== 'undefined') ? currentExecOrderId : null;
        const o = findOrder(id);
        if (!o) return toast('Abre primero una orden.', 'error');
        window.hvacEmailOrderReport(id, window.hvacOrderReportType(o));
      };
      anchor.insertAdjacentElement('afterend', b);
    }
    b.style.display = mode() === 'off' ? 'none' : '';
  }
  function watchHub() {
    syncHubButton();
    const modal = document.getElementById('order-hub-modal-backdrop');
    if (modal && window.MutationObserver) new MutationObserver(syncHubButton).observe(modal, { attributes: true, attributeFilter: ['class'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watchHub); else watchHub();
  setTimeout(syncHubButton, 5000);
  setTimeout(syncHubButton, 16000);
})();
