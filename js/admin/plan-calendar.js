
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
const planDay = d => String(d || '').slice(0, 10);
const planAddDays = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };
const planToday = () => new Date().toLocaleDateString('en-CA');
const planIsClosed = o => ['COMPLETED', 'BILLED'].includes(String(o.status || '').toUpperCase());
const planOrders = () => workOrders.filter(o => o && o.date && !String(o.id || '').startsWith('HIST-') && (!document.getElementById('plan-cal-tech').value || orderTechs(o).includes(document.getElementById('plan-cal-tech').value)));
/* Rango programado de una rutina: inicio y fin. Sin fecha de fin = un solo día. (Las prórrogas no se dibujan en el calendario.) */
function planSpan(o) {
    const start = planDay(o.date); let end = planDay(o.endDate); if (!end || end < start) end = start;
    return { start, end, ext: end };
}
const planCap = t => String(t || '').replace(/^\s*(\S)/, (m, c) => c.toUpperCase());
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
    return planOrders().map(o => {
        const done = planIsClosed(o), n = (o.equipmentIds || []).length, sp = planSpan(o), col = planColor(orderTechs(o)[0]);
        return { id: o.id, start: sp.start, end: planAddDays(sp.end, 1), allDay: true, title: `${o.client || 'Sin cliente'}`,
            backgroundColor: col, borderColor: col, extendedProps: { o, n, done, tech: o.technician || 'Sin técnico', multi: sp.end > sp.start, endDate: sp.end } };
    });
}
async function planCalFetchRange(start, end) {
    const s = start.toLocaleDateString('en-CA'), e = end.toLocaleDateString('en-CA');
    const base = '&id=not.like.HIST-*&limit=500';
    const qs = [
        `${base}&payload->>date=gte.${s}&payload->>date=lt.${e}&order=payload->>date.asc`,                                   // inician en el rango
        `${base}&payload->>date=lt.${s}&payload->>endDate=gte.${s}&order=payload->>date.asc`,                                 // empezaron antes y terminan en/después del rango
    ];
    const res = await Promise.all(qs.map(q => cloudFetchOrderSummaries(q).catch(() => null)));
    const all = [].concat(...res.filter(Array.isArray));
    if (all.length) mergeOrderSummariesIntoList(all);
    try { await hvacRefreshProgress(planOrders().filter(o => planSpan(o).start < e && planSpan(o).end >= s)); } catch (e2) {}
}
/* Equipos finalizados POR TÉCNICO: cada ejecución guarda quién la hizo (executedBy). Cache: orden -> [{by, n}] */
const planExecCache = new Map();
const planQ = a => a.map(x => '"' + String(x).replace(/"/g, '') + '"').join(',');
async function planFetchExec(ids) {
    const need = ids.filter(id => { const c = planExecCache.get(id); return !c || Date.now() - c.at > 60000; });
    if (!need.length) return false;
    let done = false;
    for (let i = 0; i < need.length; i += 40) {
        const chunk = need.slice(i, i + 40);
        let rows = await supabaseFetch('rpc/hvac_orders_exec_by_user', 'POST', { p_ids: chunk }, null, { quiet: true, noStore: true });
        const by = new Map(chunk.map(id => [id, []]));
        if (Array.isArray(rows)) rows.forEach(r => { if (by.has(String(r.order_id))) by.get(String(r.order_id)).push({ by: r.tecnico || '', n: Number(r.equipos) || 0 }); });
        else {   // respaldo si aún no se ejecutó el SQL 16: lee solo equipmentIds + executions de esas órdenes
            const raw = await supabaseFetch('hvac_orders?select=oid:payload->>id,eq:payload->equipmentIds,ex:payload->executions&payload->>id=in.(' + planQ(chunk) + ')', 'GET', null, null, { quiet: true, noStore: true });
            if (!Array.isArray(raw)) continue;
            raw.forEach(r => {
                const m = {}; [...new Set((r.eq || []).map(String))].forEach(e => { const x = r.ex && r.ex[e]; if (x && x.timestamp && !x.partial) { const k = x.executedBy || ''; m[k] = (m[k] || 0) + 1; } });
                by.set(String(r.oid), Object.entries(m).map(([b, n]) => ({ by: b, n })));
            });
        }
        chunk.forEach(id => planExecCache.set(id, { at: Date.now(), rows: by.get(id) || [] })); done = true;
    }
    return done;
}
let planLoadSeq = 0;
function planCalLoad() {
    if (!planCal) return;
    const v = planCal.view, from = v.currentStart.toLocaleDateString('en-CA'), to = v.currentEnd.toLocaleDateString('en-CA');
    document.getElementById('plan-load-title').textContent = planCap(v.title);
    const orders = planOrders().filter(o => { const d = planDay(o.date); return d >= from && d < to; });
    const render = () => {
        const t = {}, norm = x => String(x || '').trim().toLowerCase();
        const get = k => t[k] = t[k] || { ord: 0, eq: 0, open: 0 };
        let loaded = true, orphan = 0;
        orders.forEach(o => {
            const techs = orderTechs(o).length ? orderTechs(o) : ['Sin técnico'], closed = planIsClosed(o);
            techs.forEach(k => { const r = get(k); r.ord++; if (!closed) r.open++; });
            const c = planExecCache.get(String(o.id)); if (!c) { loaded = false; return; }
            c.rows.forEach(r => {
                if (r.by) { const k = techs.find(x => norm(x) === norm(r.by)) || r.by; get(k).eq += r.n; }
                else if (techs.length === 1) get(techs[0]).eq += r.n;       // ejecución antigua sin autor y una sola persona asignada
                else orphan += r.n;                                           // antigua, varios técnicos: no se puede saber quién fue
            });
        });
        const list = Object.entries(t).sort((a, b) => b[1].ord - a[1].ord || b[1].eq - a[1].eq);
        const lg = document.getElementById('plan-legend'); if (lg) lg.innerHTML = list.map(([k]) => `<span class="pl-lg"><i style="background:${planColor(k)}"></i>${esc(k)}</span>`).join('');
        const box = (n, l, c) => `<div class="pl-box"><div class="pl-n pl-n-${c}">${n}</div><div class="pl-l">${l}</div></div>`;
        document.getElementById('plan-load').innerHTML = (list.length ? list.map(([k, r]) =>
            `<div class="pl-card"><div class="pl-name"><span class="inline-block w-2.5 h-2.5 rounded-full" style="background:${planColor(k)}"></span>${esc(k)}</div>
            <div class="grid grid-cols-3 gap-2">${box(r.ord, 'Rutinas asignadas', 'main')}${box(loaded ? r.eq : '…', 'Equipos finalizados por él', 'ok')}${box(r.open, 'Pendientes por cerrar', r.open ? 'warn' : 'mute')}</div></div>`).join('')
            : '<div class="text-xs text-slate-400">Sin mantenimientos programados en este periodo.</div>')
            + (loaded && orphan ? `<div class="text-[11px] text-slate-500">${orphan} equipo(s) de rutinas anteriores con varios técnicos no tienen técnico registrado y no se atribuyen a nadie.</div>` : '');
    };
    render();
    const seq = ++planLoadSeq;
    planFetchExec(orders.map(o => String(o.id))).then(ch => { if (ch && seq === planLoadSeq) render(); }).catch(() => {});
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
        locale: 'es', firstDay: 1, initialView: 'dayGridMonth', height: 'auto', dayMaxEvents: 3, fixedWeekCount: false, eventDisplay: 'block',
        moreLinkText: n => '+' + n + ' más',
        buttonText: { today: 'Hoy', month: 'Mes', list: 'Lista' },
        dateClick: i => planDayOpen(i.dateStr),
        headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,listMonth' },
        events: (info, ok) => ok(planCalEvents()),
        datesSet: async info => { await planCalFetchRange(info.start, info.end); planCal.refetchEvents(); planCalLoad(); },
        eventClick: i => planDayOpen(String(i.event.startStr).slice(0, 10)),
        eventContent: a => {
            const p = a.event.extendedProps, rng = p.multi ? ` · hasta ${p.endDate.slice(8, 10)}/${p.endDate.slice(5, 7)}` : '';
            return { html: `<div class="pl-ev"><b>${p.done ? '✓ ' : ''}${esc(a.event.title)}</b><span>${esc(p.tech)} · ${p.n} eq.${rng}</span></div>` };
        },
        eventDidMount: a => { const p = a.event.extendedProps; a.el.title = `${a.event.title}\n${p.tech} · ${p.n} equipos\nInicio: ${planDay(p.o.date)}  ·  Fin: ${p.endDate}`; },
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
