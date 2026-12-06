
/* ===== Calendario interactivo (FullCalendar, carga diferida) + carga de trabajo por técnico ===== */
let planCal = null, planCalLib = null;
const PLAN_COLORS = ['#0d9488', '#2563eb', '#d97706', '#7c3aed', '#db2777', '#059669', '#dc2626', '#0891b2', '#65a30d', '#9333ea'];
const planColor = n => { let h = 0; String(n || '-').split('').forEach(c => h = (h * 31 + c.charCodeAt(0)) >>> 0); return PLAN_COLORS[h % PLAN_COLORS.length]; };
function planCalLoadLib() {
    if (window.FullCalendar) return Promise.resolve();
    if (planCalLib) return planCalLib;
    const add = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    return planCalLib = add('https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js')
        .then(() => add('https://cdn.jsdelivr.net/npm/@fullcalendar/core@6.1.15/locales/es.global.min.js').catch(() => {}));
}
const PLAN_GRACE_DAYS = 15;   // días máximos de prórroga visibles después de la fecha de fin (mientras la rutina siga sin cerrarse)
const planDay = d => String(d || '').slice(0, 10);
const planAddDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const planToday = () => new Date().toLocaleDateString('en-CA');
const planIsClosed = o => ['COMPLETED', 'BILLED'].includes(String(o.status || '').toUpperCase());
const planOrders = () => workOrders.filter(o => o && o.date && !String(o.id || '').startsWith('HIST-') && (!document.getElementById('plan-cal-tech').value || orderTechs(o).includes(document.getElementById('plan-cal-tech').value)));
/* Rango de una rutina: [inicio, fin planificado, fin con prórroga]. Sin fecha de fin = un solo día (como antes). */
function planSpan(o) {
    const start = planDay(o.date); let end = planDay(o.endDate); if (!end || end < start) end = start;
    let ext = end;
    if (!planIsClosed(o)) { const lim = planAddDays(end, PLAN_GRACE_DAYS), t = planToday(); if (t > end) ext = t < lim ? t : lim; }
    return { start, end, ext };
}
/* Equipos finalizados de una rutina (usa el avance real del técnico) */
function planDoneEq(o) {
    const n = new Set((o.equipmentIds || []).map(String).filter(Boolean)).size;
    if (planIsClosed(o)) return n;
    try {
        if (o._hvacSummaryOnly) { const pc = hvacProgressCache.get(String(o.id)); return pc && pc.ok ? Math.min(n, pc.done) : 0; }
        return hvacOrderProgress(o).done;
    } catch (e) { return 0; }
}
function planCalEvents() {
    const out = [], today = planToday();
    planOrders().forEach(o => {
        const done = planIsClosed(o), n = (o.equipmentIds || []).length, sp = planSpan(o), col = planColor(orderTechs(o)[0]);
        const title = `${done ? '✓ ' : ''}${o.technician || 'Sin técnico'} · ${o.client || ''} (${n})`;
        out.push({ id: o.id, start: sp.start, end: planAddDays(sp.end, 1), allDay: true, title, backgroundColor: col, borderColor: col, classNames: done ? ['opacity-60'] : [], extendedProps: { o } });
        if (sp.ext > sp.end) out.push({ id: o.id + '#ext', start: planAddDays(sp.end, 1), end: planAddDays(sp.ext, 1), allDay: true, title: `⏳ Prórroga · ${o.client || ''}`,
            backgroundColor: '#fef3c7', borderColor: '#d97706', textColor: '#92400e', extendedProps: { o, ext: true } });
    });
    return out;
}
async function planCalFetchRange(start, end) {
    const s = start.toLocaleDateString('en-CA'), e = end.toLocaleDateString('en-CA'), back = planAddDays(s, -(PLAN_GRACE_DAYS + 120));
    const base = '&id=not.like.HIST-*&limit=500';
    const qs = [
        `${base}&payload->>date=gte.${s}&payload->>date=lt.${e}&order=payload->>date.asc`,                                   // inician en el rango
        `${base}&payload->>date=lt.${s}&payload->>endDate=gte.${s}&order=payload->>date.asc`,                                 // empezaron antes y terminan en/después del rango
        `${base}&payload->>date=gte.${back}&payload->>date=lt.${s}&payload->>status=in.(PENDING,IN_PROGRESS)&order=payload->>date.asc`   // sin cerrar (prórroga)
    ];
    const res = await Promise.all(qs.map(q => cloudFetchOrderSummaries(q).catch(() => null)));
    const all = [].concat(...res.filter(Array.isArray));
    if (all.length) mergeOrderSummariesIntoList(all);
    try { await hvacRefreshProgress(planOrders().filter(o => planSpan(o).start < e && planSpan(o).ext >= s)); } catch (e2) {}
}
function planCalLoad() {
    if (!planCal) return;
    const v = planCal.view, from = v.currentStart.toLocaleDateString('en-CA'), to = v.currentEnd.toLocaleDateString('en-CA');
    document.getElementById('plan-load-title').textContent = v.title;
    const t = {};
    planOrders().filter(o => { const d = planDay(o.date); return d >= from && d < to; }).forEach(o => {
        const closed = planIsClosed(o), eqDone = planDoneEq(o);
        (orderTechs(o).length ? orderTechs(o) : ['Sin técnico']).forEach(k => {
            const r = t[k] = t[k] || { ord: 0, eq: 0, open: 0 };
            r.ord++; r.eq += eqDone; if (!closed) r.open++;
        });
    });
    const list = Object.entries(t).sort((a, b) => b[1].ord - a[1].ord);
    const box = (n, l, c) => `<div class="rounded-xl border border-slate-200 bg-slate-50 py-2 px-1 text-center"><div class="text-base font-black" style="color:${c}">${n}</div><div class="text-[10px] font-bold text-slate-500 leading-tight">${l}</div></div>`;
    document.getElementById('plan-load').innerHTML = list.length ? list.map(([k, r]) =>
        `<div class="rounded-2xl border border-slate-200/80 p-3"><div class="flex items-center gap-2 mb-2 text-xs font-black text-slate-800"><span class="inline-block w-2.5 h-2.5 rounded-full" style="background:${planColor(k)}"></span>${esc(k)}</div>
        <div class="grid grid-cols-3 gap-2">${box(r.ord, 'Rutinas asignadas', '#0f172a')}${box(r.eq, 'Equipos finalizados', '#16a34a')}${box(r.open, 'Pendientes por cerrar', r.open ? '#d97706' : '#64748b')}</div></div>`).join('')
        : '<div class="text-xs text-slate-400">Sin mantenimientos programados en este periodo.</div>';
}
function planCalRefresh() { if (planCal) { planCal.refetchEvents(); planCalLoad(); } }
async function planCalInit() {
    const sel = document.getElementById('plan-cal-tech'), prev = sel.value;
    sel.innerHTML = '<option value="">Todos los técnicos</option>' + systemUsers.filter(u => u.role !== 'ADMIN' && (typeof isUserActive !== 'function' || isUserActive(u))).map(u => `<option value="${esc(u.name)}">${esc(u.name)}</option>`).join('');
    sel.value = prev;
    if (planCal) { planCal.updateSize(); return planCalRefresh(); }
    try { await planCalLoadLib(); } catch (e) { document.getElementById('plan-calendar').innerHTML = '<div class="text-xs text-rose-600 p-4">No se pudo cargar el calendario (sin conexión). Reintenta al recuperar señal.</div>'; planCalLib = null; return; }
    const el = document.getElementById('plan-calendar'); el.innerHTML = '';
    planCal = new FullCalendar.Calendar(el, {
        locale: 'es', firstDay: 1, initialView: 'dayGridMonth', height: 'auto', dayMaxEvents: 3,
        dateClick: i => planDayOpen(i.dateStr),
        headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,listWeek' },
        events: (info, ok) => ok(planCalEvents()),
        datesSet: async info => { await planCalFetchRange(info.start, info.end); planCal.refetchEvents(); planCalLoad(); },
        eventClick: i => planDayOpen(String(i.event.startStr).slice(0, 10)),
        eventDidMount: i => { const o = i.event.extendedProps.o; if (o && i.event.extendedProps.ext) i.el.title = 'Prórroga: pasó la fecha de fin (' + planDay(o.endDate) + ') y la rutina aún no se cierra'; },
    });
    planCal.render();
}
/* Membretes PDF desde Supabase Storage (reemplazan los Base64 pesados) */
Promise.resolve(window.HVAC && HVAC.letterhead ? HVAC.letterhead.load() : { header: '', footer: '' }).then(r => { AFC_HEADER_IMG = r.header; AFC_FOOTER_IMG = r.footer; if (!r.header) console.warn('Membrete PDF no disponible: sube membrete/encabezado.jpg y pie.jpg al bucket.'); }).catch(e => console.warn('Membrete PDF:', e));
/* El panel admin usa el SW raíz únicamente para transportar informes PDF bajo demanda.
   El sw.js detecta clientes / e index.html y sirve sus demás recursos siempre desde red,
   sin caché offline del panel. No se precargan datos ni PDFs. */
try {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        // Retirar el worker experimental de alcance /pdf-download/ de la versión anterior.
        navigator.serviceWorker.getRegistrations().then(registrations => {
            const oldScope = new URL('./pdf-download/', document.baseURI).href;
            registrations.forEach(registration => {
                if (registration.scope === oldScope) registration.unregister().catch(() => {});
            });
        }).catch(() => {});
        window.HVAC_PDF_SW_READY = navigator.serviceWorker.register(new URL('./sw.js', document.baseURI).href, { updateViaCache: 'none' })
            .then(async registration => {
                try { await registration.update(); } catch (_) {}
                if (navigator.serviceWorker.controller) return true;
                await Promise.race([
                    new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true })),
                    new Promise(resolve => setTimeout(resolve, 10000))
                ]);
                return !!navigator.serviceWorker.controller;
            })
            .catch(error => { console.warn('[PDF] No se pudo activar el transporte seguro:', error); return false; });
    } else {
        window.HVAC_PDF_SW_READY = Promise.resolve(false);
    }
} catch (e) {
    window.HVAC_PDF_SW_READY = Promise.resolve(false);
}
