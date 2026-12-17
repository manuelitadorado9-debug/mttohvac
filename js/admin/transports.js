/* ===== Transportes · Tabla, registro manual, revisión GPS, cortes y PDF =====
   Solo ADMIN. Las operaciones SQL ops_transfer_* validan el rol administrador en servidor. */
(function () {
    const q = id => document.getElementById(id);
    const me = () => systemUsers.find(u => String(u.id) === String(activeUser));
    const _fmtN = (typeof hvacFmtNum === 'function') ? hvacFmtNum : (v => { const n = Math.round(Number(v) || 0); return (n < 0 ? '-' : '') + Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.'); });
    const money = n => '$ ' + _fmtN(Math.round(Number(n) || 0));
    const dmy = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : '—'; };
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    // Repara texto con codificación dañada (ej. "automático" o "→" corrompidos en registros antiguos de GPS)
    const cleanReason = s => {
        if (!s) return '—';
        let t = String(s);
        t = t.replace(/Traslado\s+autom[^\s)]*tico\s+por\s+GPS/gi, 'Traslado automático por GPS');
        t = t.replace(/(\bsalida\s+\d{1,2}:\d{2})\s*[^0-9A-Za-z\s)]+\s*(entrada\s+\d{1,2}:\d{2})/gi, '$1 → $2');
        t = t.replace(/Ã¡/g, 'á').replace(/Ã©/g, 'é').replace(/Ã­/g, 'í').replace(/Ã³/g, 'ó').replace(/Ãº/g, 'ú').replace(/Ã±/g, 'ñ').replace(/â†’/g, '→').replace(/\uFFFD/g, '');
        return t;
    };
    let rows = [], cutsList = [], busy = false, started = false, gpsPreview = null;
    const PAGE_SIZE = 15, CUTS_INITIAL_SHOW = 10;
    let openPage = 1, cutsVisibleCount = CUTS_INITIAL_SHOW;
    const expandedCuts = new Set();
    let cutDetailsCache = Object.create(null);
    let cutPages = Object.create(null);
    let cutLoading = Object.create(null);

    async function rpc(fn, body) {
        try {
            if (window.HVACSec) {
                body = HVACSec.cleanDeep(body);
                if (!(await HVACSec.throttle('POST'))) return { ok: false, msg: 'Demasiadas solicitudes. Intenta de nuevo en unos segundos.' };
            }
            const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, { method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (r.ok) { let d = null; try { d = await r.json(); } catch (_) {} return { ok: true, data: d }; }
            let m = ''; try { m = (await r.json()).message || ''; } catch (_) {}
            if (/could not find the function|PGRST202/i.test(m)) m = 'Falta ejecutar las etapas SQL de transportes: 01–04 y 09_transportes_horas_extras_logica_unificada.sql en Supabase.';
            return { ok: false, msg: m || ('Error ' + r.status) };
        } catch (e) { return { ok: false, msg: 'Sin conexión.' }; }
    }
    const auth = () => window.opsAuth();
    const isAdmin = () => { const u = me(); return !!(u && u.role === 'ADMIN' && (typeof isUserActive !== 'function' || isUserActive(u))); };

    window.trInit = function () {
        if (!started) { started = true; const t = new Date(), f = new Date(); f.setDate(f.getDate() - 30); q('tr-from').value = iso(f); q('tr-to').value = iso(t); }
        if (q('tr-status')) q('tr-status').value = '';
        trLoad();
    };

    function ensureCutsAccordionHost() {
        let host = q('tr-cuts-accordion');
        if (!host) {
            const listEl = q('tr-list');
            if (!listEl || !listEl.parentNode) return null;
            host = document.createElement('div');
            host.id = 'tr-cuts-accordion';
            host.className = 'tr-cuts-section';
            listEl.insertAdjacentElement('afterend', host);
        }
        return host;
    }

    function resetCutsAccordionCache() {
        expandedCuts.clear();
        cutDetailsCache = Object.create(null);
        cutPages = Object.create(null);
        cutLoading = Object.create(null);
    }

    window.trLoad = async function () {
        const box = q('tr-list'); if (!box) return;
        const accHost = ensureCutsAccordionHost();
        if (!isAdmin()) {
            box.innerHTML = '<div class="oc-empty">Solo el administrador puede ver los transportes.</div>';
            if (accHost) accHost.innerHTML = '';
            return;
        }
        box.innerHTML = '<div class="oc-empty">Cargando…</div>';
        if (accHost && !cutsList.length) accHost.innerHTML = '';
        resetCutsAccordionCache();
        openPage = 1;

        const [r, rCuts] = await Promise.all([
            rpc('ops_transfer_list', Object.assign(auth(), { p_from: q('tr-from').value || null, p_to: q('tr-to').value || null, p_status: q('tr-status').value || null })),
            rpc('ops_cut_list', auth())
        ]);
        if (!r.ok) {
            rows = [];
            box.innerHTML = '<div class="oc-err">' + esc(r.msg) + '</div>';
            q('tr-kpis').innerHTML = '';
        } else {
            const allRows = Array.isArray(r.data) ? r.data : [];
            // En la vista general solo se muestran los traslados que aún NO están incluidos en ningún corte.
            rows = allRows.filter(x => x && !x.cut_id);
            render();
        }
        if (rCuts.ok && rCuts.data) {
            cutDays = rCuts.data.cut_days || cutDays;
            cutsList = Array.isArray(rCuts.data.cuts) ? rCuts.data.cuts : [];
        }
        renderCutsAccordion();
    };

    function renderTransferRow(x, cutId) {
        const cls = { Pendiente: 'p', Aprobado: 'a', Rechazado: 'r' };
        const src = { general: 'Tarifa general', especial: 'Tarifa especial', manual: 'Valor manual' };
        const effectiveCutId = cutId || x.cut_id || '';
        const dblAttr = x.status === 'Aprobado'
            ? ' class="tr-row-manage" title="Doble clic para devolver a evaluación o eliminar" ondblclick="trRowDbl(\'' + esc(x.id) + '\',\'' + esc(effectiveCutId) + '\')"'
            : '';
        return '<tr' + dblAttr + '>' +
            '<td>' + dmy(x.work_date) + '<span class="tr-sub">' + (x.source === 'gps' ? 'GPS' : 'Manual') + '</span></td>' +
            '<td><b>' + esc(x.employee_name) + '</b>' + (x.employee_role ? '<span class="tr-sub">' + esc(x.employee_role) + '</span>' : '') + '</td>' +
            '<td>' + esc(x.from_client_name || '—') + ' → ' + esc(x.to_client_name || '—') + '</td>' +
            '<td>' + esc(cleanReason(x.reason)) + '</td>' +
            '<td class="num">' + money(x.amount) + (x.rate_source ? '<span class="tr-sub" style="font-weight:600">' + esc(src[x.rate_source] || '') + '</span>' : '') + '</td>' +
            '<td><span class="tr-st ' + (cls[x.status] || 'a') + '">' + esc(x.status || 'Aprobado') + '</span>' + (x.status === 'Rechazado' && x.reject_reason ? '<span class="tr-sub tr-rej" title="' + esc(cleanReason(x.reject_reason)) + '">' + esc(cleanReason(x.reject_reason)) + '</span>' : '') + (effectiveCutId ? '<span class="tr-sub"><i class="fa-solid fa-lock"></i> En corte</span>' : '') + '</td>' +
            '<td>' + (!effectiveCutId && x.status === 'Pendiente'
                ? '<div class="tr-act"><button type="button" class="ok" onclick="trDecide(\'' + esc(x.id) + '\',\'Aprobado\')">Aprobar</button><button type="button" class="no" onclick="trDecide(\'' + esc(x.id) + '\',\'Rechazado\')">Rechazar</button></div>'
                : '') + '</td></tr>';
    }

    function renderPagerHtml(page, totalItems, pageSize, onPrevExpr, onNextExpr, label) {
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        const from = totalItems ? ((page - 1) * pageSize + 1) : 0;
        const to = Math.min(page * pageSize, totalItems);
        return '<div class="tr-pager">' +
            '<span class="tr-pager-meta">Mostrando ' + from + '–' + to + ' de ' + totalItems + ' ' + label + '</span>' +
            '<div class="tr-pager-ctrl">' +
            '<button type="button" class="tr-pager-btn" ' + (page <= 1 ? 'disabled ' : '') + 'onclick="' + onPrevExpr + '"><i class="fa-solid fa-chevron-left"></i> Anterior</button>' +
            '<span class="tr-pager-page">Página ' + page + ' / ' + totalPages + '</span>' +
            '<button type="button" class="tr-pager-btn" ' + (page >= totalPages ? 'disabled ' : '') + 'onclick="' + onNextExpr + '">Siguiente <i class="fa-solid fa-chevron-right"></i></button>' +
            '</div></div>';
    }

    function render() {
        const sum = st => rows.filter(x => x.status === st).reduce((a, x) => a + Number(x.amount || 0), 0);
        const cnt = st => rows.filter(x => x.status === st).length;
        q('tr-kpis').innerHTML =
            '<div class="tr-kpi"><span>Pendientes (sin corte)</span><b>' + cnt('Pendiente') + '</b></div>' +
            '<div class="tr-kpi"><span>Valor pendiente</span><b>' + money(sum('Pendiente')) + '</b></div>' +
            '<div class="tr-kpi"><span>Aprobados (sin corte)</span><b>' + money(sum('Aprobado')) + '</b></div>' +
            '<div class="tr-kpi"><span>Rechazados</span><b>' + cnt('Rechazado') + '</b></div>';

        const header = '<div class="tr-section-bar">' +
            '<div class="tr-section-title"><i class="fa-solid fa-route"></i> Traslados sin corte <span class="tr-count-pill">' + rows.length + '</span></div>' +
            '<span class="tr-section-hint">Solo se muestran traslados pendientes de incluir en un corte.</span>' +
            '</div>';

        if (!rows.length) {
            q('tr-list').innerHTML = header + '<div class="oc-empty">No hay traslados sin corte con estos filtros. Los traslados ya cortados están disponibles en los cortes desplegables de abajo.</div>';
            return;
        }
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        openPage = Math.min(Math.max(1, openPage), totalPages);
        const start = (openPage - 1) * PAGE_SIZE;
        const pageRows = rows.slice(start, start + PAGE_SIZE);

        const tableHtml = '<div class="overflow-x-auto"><table class="tr-table"><thead><tr><th>Fecha</th><th>Empleado</th><th>Origen → Destino</th><th>Motivo</th><th style="text-align:right">Valor</th><th>Estado</th><th></th></tr></thead><tbody>' +
            pageRows.map(x => renderTransferRow(x, '')).join('') +
            '</tbody></table></div>';

        const pagerHtml = rows.length > PAGE_SIZE
            ? renderPagerHtml(openPage, rows.length, PAGE_SIZE, 'trGoPage(' + (openPage - 1) + ')', 'trGoPage(' + (openPage + 1) + ')', 'traslados sin corte')
            : '';

        q('tr-list').innerHTML = header + tableHtml + pagerHtml;
    }

    window.trGoPage = function (p) {
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        openPage = Math.min(Math.max(1, Number(p) || 1), totalPages);
        render();
        const el = q('tr-list');
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    function renderCutsAccordion() {
        const host = ensureCutsAccordionHost();
        if (!host) return;
        if (!cutsList.length) {
            host.innerHTML = '';
            return;
        }
        const visibleCuts = cutsList.slice(0, cutsVisibleCount);
        const itemsHtml = visibleCuts.map(c => {
            const cutId = String(c.id);
            const isOpen = expandedCuts.has(cutId);
            const cons = (c.cons_from != null && c.cons_to != null)
                ? ' · LT-' + String(c.cons_from).padStart(4, '0') + (c.cons_to !== c.cons_from ? ' a LT-' + String(c.cons_to).padStart(4, '0') : '')
                : '';
            const lbl = esc(dmy(c.period_start)) + ' – ' + esc(dmy(c.period_end));
            const statusClass = c.status === 'pagado' ? 'ok' : 'sch';
            const statusText = c.status === 'pagado' ? 'Pagado' : 'Cerrado';

            let bodyHtml = '';
            if (isOpen) {
                if (cutLoading[cutId]) {
                    bodyHtml = '<div class="tr-cut-acc-body"><div class="oc-empty">Cargando traslados del corte…</div></div>';
                } else {
                    const cached = cutDetailsCache[cutId];
                    if (!cached || cached.err) {
                        bodyHtml = '<div class="tr-cut-acc-body"><div class="oc-err">' + esc((cached && cached.err) || 'No se pudo cargar el detalle del corte.') + '</div></div>';
                    } else {
                        const cutRows = Array.isArray(cached.rows) ? cached.rows : [];
                        const totalCutPages = Math.max(1, Math.ceil(cutRows.length / PAGE_SIZE));
                        const curPage = Math.min(Math.max(1, cutPages[cutId] || 1), totalCutPages);
                        cutPages[cutId] = curPage;
                        const slice = cutRows.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
                        const tbl = cutRows.length
                            ? '<div class="overflow-x-auto"><table class="tr-table"><thead><tr><th>Fecha</th><th>Empleado</th><th>Origen → Destino</th><th>Motivo</th><th style="text-align:right">Valor</th><th>Estado</th><th></th></tr></thead><tbody>' +
                              slice.map(x => renderTransferRow(x, cutId)).join('') + '</tbody></table></div>'
                            : '<div class="oc-empty">Este corte no contiene traslados.</div>';
                        const pg = cutRows.length > PAGE_SIZE
                            ? renderPagerHtml(curPage, cutRows.length, PAGE_SIZE,
                                'trCutGoPage(\'' + esc(cutId) + '\',' + (curPage - 1) + ')',
                                'trCutGoPage(\'' + esc(cutId) + '\',' + (curPage + 1) + ')',
                                'traslados en este corte')
                            : '';
                        bodyHtml = '<div class="tr-cut-acc-body">' + tbl + pg + '</div>';
                    }
                }
            }

            return '<div class="tr-cut-acc' + (isOpen ? ' is-open' : '') + '">' +
                '<div class="tr-cut-acc-head" role="button" tabindex="0" aria-expanded="' + (isOpen ? 'true' : 'false') + '" onclick="trToggleCut(\'' + esc(cutId) + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();trToggleCut(\'' + esc(cutId) + '\');}">' +
                '<div class="tr-cut-acc-left">' +
                '<span class="tr-cut-chev"><i class="fa-solid fa-chevron-right"></i></span>' +
                '<div class="tr-cut-acc-info">' +
                '<div class="tr-cut-acc-title"><span>Corte ' + dmy(c.period_start) + ' → ' + dmy(c.period_end) + '</span>' +
                '<span class="oc-badge ' + statusClass + '">' + statusText + '</span></div>' +
                '<div class="tr-cut-acc-meta">' + c.n + ' traslado(s)' + (c.techs ? ' · ' + c.techs + ' técnico(s)' : '') + cons +
                (c.closed_at ? ' · Cerrado ' + dmy(c.closed_at) : '') +
                (c.status === 'pagado' && c.paid_at ? ' · Pagado ' + dmy(c.paid_at) : '') +
                (c.note ? ' · ' + esc(c.note) : '') + '</div>' +
                '</div></div>' +
                '<div class="tr-cut-acc-right">' +
                '<span class="tr-cut-acc-total">' + money(c.total) + '</span>' +
                '<div class="tr-cut-acc-btns" onclick="event.stopPropagation()">' +
                '<button type="button" class="oc-mini" onclick="trCutOpenDetail(\'' + esc(cutId) + '\')"><i class="fa-solid fa-eye"></i> Detalle</button>' +
                '<button type="button" class="oc-mini tr-pdf-btn" onclick="trCutPDF(\'' + esc(cutId) + '\',\'' + lbl + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button>' +
                (c.status === 'cerrado' ? '<button type="button" class="oc-mini" onclick="trCutRevert(\'' + esc(cutId) + '\')">Revertir</button>' : '') +
                '</div></div></div>' +
                bodyHtml +
                '</div>';
        }).join('');

        const moreHtml = cutsList.length > cutsVisibleCount
            ? '<div class="tr-cuts-more"><button type="button" class="tr-pager-btn" onclick="trShowMoreCuts()">Ver más cortes (' + (cutsList.length - cutsVisibleCount) + ' restantes)</button></div>'
            : '';

        host.innerHTML = '<div class="tr-cuts-head-bar">' +
            '<div class="tr-section-title"><i class="fa-solid fa-layer-group"></i> Cortes anteriores <span class="tr-count-pill">' + cutsList.length + '</span></div>' +
            '<span class="tr-section-hint">Toca un corte para desplegar y consultar sus traslados.</span>' +
            '</div>' +
            '<div class="tr-cuts-acc-list">' + itemsHtml + '</div>' +
            moreHtml;
    }

    window.trToggleCut = async function (cutId) {
        const id = String(cutId);
        if (expandedCuts.has(id)) {
            expandedCuts.delete(id);
            renderCutsAccordion();
            return;
        }
        expandedCuts.add(id);
        if (!cutDetailsCache[id] && !cutLoading[id]) {
            cutLoading[id] = true;
            renderCutsAccordion();
            try {
                const r = await rpc('ops_tr_cut_detail', Object.assign(auth(), { p_cut_id: id }));
                if (!r.ok) {
                    cutDetailsCache[id] = { err: r.msg || 'No se pudo cargar el detalle del corte.' };
                } else {
                    const d = r.data || {};
                    const cutRows = Array.isArray(d.rows) ? d.rows.slice().sort((a, b) => String(b.work_date || '').localeCompare(String(a.work_date || '')) || String(a.employee_name || '').localeCompare(String(b.employee_name || ''), 'es')) : [];
                    cutDetailsCache[id] = { cut: d.cut || {}, rows: cutRows };
                    cutPages[id] = 1;
                }
            } finally {
                delete cutLoading[id];
            }
        }
        renderCutsAccordion();
    };

    window.trCutGoPage = function (cutId, p) {
        const id = String(cutId);
        const cached = cutDetailsCache[id];
        const total = cached && Array.isArray(cached.rows) ? cached.rows.length : 0;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        cutPages[id] = Math.min(Math.max(1, Number(p) || 1), totalPages);
        renderCutsAccordion();
    };

    window.trShowMoreCuts = function () {
        cutsVisibleCount += CUTS_INITIAL_SHOW;
        renderCutsAccordion();
    };

    window.trRowDbl = function (id, cutId) {
        let x = rows.find(r => String(r.id) === String(id));
        let resolvedCutId = x ? x.cut_id : (cutId || null);
        if (!x && cutId && cutDetailsCache[String(cutId)] && Array.isArray(cutDetailsCache[String(cutId)].rows)) {
            x = cutDetailsCache[String(cutId)].rows.find(r => String(r.id) === String(id));
            resolvedCutId = cutId;
        }
        if (!x || x.status !== 'Aprobado') return;
        if (typeof window.opsRecordManageOpen === 'function') {
            window.opsRecordManageOpen('transport', x.id, x.employee_name + ' · ' + dmy(x.work_date) + ' · ' + (x.from_client_name || '—') + ' → ' + (x.to_client_name || '—'), resolvedCutId);
        }
    };

    window.trDecide = async function (id, decision) {
        if (busy) return;
        let reason = null;
        if (decision === 'Rechazado') {
            reason = prompt('Motivo del rechazo:');
            if (reason === null) return;
            if (!reason.trim()) return showToast('Indica el motivo del rechazo.', 'error');
        }
        busy = true;
        try {
            const r = await rpc('ops_transfer_decide', Object.assign(auth(), { p_id: id, p_decision: decision, p_reason: reason }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria(decision === 'Aprobado' ? 'UPDATE' : 'UPDATE', 'hvac_transfers', decision + ' traslado ' + id);
            showToast(decision === 'Aprobado' ? 'Traslado aprobado.' : 'Traslado rechazado.');
        } finally { busy = false; }
        trLoad();
    };

    /* 2B · Detección GPS en dos pasos: previsualizar solo pares nuevos y luego importar. */
    let gpsIncludeOor = false;
    window.trToggleOor = function (on) { gpsIncludeOor = !!on; window.trDetect(); };
    window.trDetect = async function () {
        if (busy) return;
        if (!isAdmin()) return showToast('Solo el administrador puede detectar traslados.', 'error');
        const f = q('tr-from').value, t = q('tr-to').value;
        if (!f || !t) return showToast('Indica el rango de fechas.', 'error');
        if (t < f) return showToast('La fecha final no puede ser anterior a la inicial.', 'error');
        const btn = q('tr-detect-btn'); busy = true; if (btn) btn.disabled = true;
        q('tr-preview-body').innerHTML = '<div class="oc-empty">Revisando secuencia GPS y comparando con los transportes ya registrados…</div>';
        q('tr-preview-modal').classList.remove('hidden');
        try {
            const r = await rpc('ops_transfers_preview', Object.assign(auth(), { p_from: f, p_to: t, p_max_gap_min: 1439, p_include_out_of_range: gpsIncludeOor }));
            if (!r.ok) {
                gpsPreview = null;
                q('tr-preview-body').innerHTML = '<div class="oc-err">' + esc(r.msg || 'No se pudo revisar la asistencia.') + '</div>';
                return;
            }
            gpsPreview = r.data || null;
            trPreviewRender(gpsPreview);
        } finally { busy = false; if (btn) btn.disabled = false; }
    };

    function trPreviewRender(d) {
        if (!d) return;
        const items = Array.isArray(d.items) ? d.items : [];
        const nf = n => _fmtN(Number(n || 0));
        const kpi = (label, value, note) => '<div class="tr-kpi"><span>' + label + '</span><b>' + nf(value) + '</b>' + (note ? '<span class="tr-preview-note">' + note + '</span>' : '') + '</div>';
        let h = '<div class="tr-preview-intro">Se compararon las parejas GPS con los transportes guardados. Solo se muestran aquí los pares que todavía no existen en el listado.</div>';
        h += '<div class="tr-kpis tr-preview-kpis">' +
            kpi('Pares detectados', d.pairs) +
            kpi('Nuevos para traer', d.new) +
            kpi('Ya registrados', d.existing) +
            kpi('Fuera de rango', d.out_of_range) +
            kpi('Sin tarifa', d.no_rate) + '</div>';
        if (d.out_of_range) h += '<label class="oc-hint" style="display:flex;gap:8px;align-items:flex-start;cursor:pointer"><input type="checkbox" ' + (gpsIncludeOor ? 'checked ' : '') + 'onchange="trToggleOor(this.checked)" style="margin-top:3px"><span><b>Incluir también los traslados fuera de rango</b> (' + nf(d.out_of_range) + '). Entran como Pendientes, igual que los demás, para que los revises antes de aprobar.</span></label>';
        if (items.length) {
            h += '<div class="tr-preview-list">' + items.map(x => {
                const missingRate = x.status === 'sin_tarifa', outOfRange = x.status === 'fuera_rango', newOor = x.status === 'nuevo_fuera_rango';
                const timing = esc(x.from_time || '—') + ' salida → ' + esc(x.to_time || '—') + ' entrada';
                const dm = (d, r) => d == null ? '—' : nf(d) + ' m' + (r != null ? ' (máx. ' + nf(r) + ' m)' : '');
                const dist = x.from_distance_m != null || x.to_distance_m != null
                    ? '<span class="tr-sub">Distancia a la sede · salida: ' + dm(x.from_distance_m, x.from_radius_m) + ' · entrada: ' + dm(x.to_distance_m, x.to_radius_m) + '</span>' : '';
                return '<div class="oc-row"><div class="l"><b>' + esc(x.employee_name || 'Técnico') + ' · ' + dmy(x.date) + '</b>' +
                    '<span>' + esc(x.from || '—') + ' → ' + esc(x.to || '—') + '</span><span>' + timing + ' · ' + nf(x.gap_minutes) + ' min' + '</span>' + dist +
                    '</div><div class="tr-preview-item-right">' + (outOfRange ? '<span class="oc-badge off">Fuera de rango</span>' : missingRate ? '<span class="oc-badge off">Sin tarifa</span>' : '<b>' + money(x.amount) + '</b><span class="oc-badge ok">' + (newOor ? 'Nuevo · fuera de rango' : 'Nuevo') + '</span>') + '</div></div>';
            }).join('') + '</div>';
        } else {
            h += '<div class="oc-empty">No hay pares nuevos para importar con estos filtros.</div>';
        }
        if (d.out_of_range) h += '<div class="oc-hint">Fuera de rango = la marcación se hizo más lejos de la sede del cliente que el radio permitido (150 m por defecto, o el radio configurado del cliente). ' + (gpsIncludeOor ? 'Se incluirán en la importación.' : 'No se importan salvo que marques la casilla.') + ' La distancia se calcula con las coordenadas y el radio actuales de cada cliente.</div>';
        if (d.no_rate) h += '<div class="oc-hint">Los pares sin tarifa aparecen para revisión, pero no se importarán hasta configurar una tarifa vigente.</div>';
        if (d.truncated) h += '<div class="oc-hint">La vista muestra los primeros 300 pares nuevos o sin tarifa. La importación volverá a comprobar todos los pares válidos del rango.</div>';
        h += '<div class="tr-preview-actions"><button type="button" class="mx-btn mx-btn-sec" onclick="trPreviewClose()">Cerrar</button>' +
            '<button type="button" id="tr-preview-import" class="mx-btn mx-btn-pri" onclick="trImportGps()"' + (Number(d.new || 0) > 0 ? '' : ' disabled') + '><i class="fa-solid fa-download"></i> Traer solo nuevos (' + nf(d.new) + ')</button></div>';
        q('tr-preview-body').innerHTML = h;
    }

    window.trPreviewClose = function () {
        q('tr-preview-modal').classList.add('hidden');
        gpsPreview = null;
        gpsIncludeOor = false;
    };

    window.trImportGps = async function () {
        if (busy || !gpsPreview) return;
        const rg = gpsPreview.range || {};
        if (!Number(gpsPreview.new || 0)) return showToast('No hay traslados nuevos con tarifa para importar.', 'error');
        if (!confirm('Se traerán únicamente los traslados GPS que aún no figuran en el listado, como Pendientes de aprobación. ¿Continuar?')) return;
        busy = true;
        const btn = q('tr-preview-import'); if (btn) btn.disabled = true;
        try {
            const r = await rpc('ops_transfers_detect', Object.assign(auth(), {
                p_from: rg.from, p_to: rg.to, p_max_gap_min: 1439, p_include_out_of_range: gpsIncludeOor
            }));
            if (!r.ok) return showToast(r.msg || 'No se pudieron importar los traslados.', 'error');
            const d = r.data || {};
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'hvac_transfers', 'Importación GPS ' + rg.from + ' a ' + rg.to + ': ' + (d.created || 0) + ' nuevos');
            showToast((d.created || 0) + ' traslado(s) nuevo(s) importado(s); ' + (d.duplicates || 0) + ' ya existían.');
            if (q('tr-status') && q('tr-status').value !== 'Pendiente') q('tr-status').value = '';
            q('tr-from').value = rg.from || q('tr-from').value;
            q('tr-to').value = rg.to || q('tr-to').value;
            q('tr-preview-modal').classList.add('hidden');
            gpsPreview = null;
            gpsIncludeOor = false;
            await trLoad();
        } finally { busy = false; if (btn) btn.disabled = false; }
    };

    /* 2C · Cortes de periodo */
    let cutDays = { start_day: 26, end_day: 25 };
    const lastDay = (y, m) => new Date(y, m + 1, 0).getDate();
    function nextDayIso(dateStr) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
        if (!m) return null;
        return iso(new Date(+m[1], +m[2] - 1, +m[3] + 1));
    }
    function suggestPeriod(cuts) {
        const t = new Date(), todayStr = iso(t);
        const ends = (Array.isArray(cuts) ? cuts : []).map(c => String(c && c.period_end || '').slice(0, 10)).filter(Boolean).sort();
        if (ends.length) {
            const nextStart = nextDayIso(ends[ends.length - 1]);
            if (nextStart) return [nextStart, nextStart > todayStr ? nextStart : todayStr];
        }
        const sd = parseInt(cutDays.start_day, 10) || 26, ed = parseInt(cutDays.end_day, 10) || 25;
        for (let k = 0; k < 4; k++) {
            const e0 = new Date(t.getFullYear(), t.getMonth() - k, 1), y = e0.getFullYear(), m = e0.getMonth();
            const end = new Date(y, m, Math.min(ed, lastDay(y, m)));
            const s0 = sd > ed ? new Date(y, m - 1, 1) : new Date(y, m, 1);
            const start = new Date(s0.getFullYear(), s0.getMonth(), Math.min(sd, lastDay(s0.getFullYear(), s0.getMonth())));
            if (end <= t) return [iso(start), iso(end)];
        }
        return [q('tr-from').value, q('tr-to').value];
    }

    window.trOpenCuts = async function () {
        if (!isAdmin()) return showToast('Solo el administrador puede gestionar cortes.', 'error');
        q('trcut-modal').classList.remove('hidden');
        q('trcut-note').value = '';
        await trCutsLoad(true);
    };
    window.trCloseCuts = function () { q('trcut-modal').classList.add('hidden'); };

    async function trCutsLoad(setDates) {
        const box = q('trcut-list'); box.innerHTML = '<div class="oc-empty">Cargando…</div>';
        const r = await rpc('ops_cut_list', auth());
        if (!r.ok) { box.innerHTML = '<div class="oc-err">' + esc(r.msg) + '</div>'; return; }
        const d = r.data || {}; cutDays = d.cut_days || cutDays;
        const cuts = d.cuts || [];
        if (setDates) { const p = suggestPeriod(cuts); q('trcut-from').value = p[0]; q('trcut-to').value = p[1]; }
        box.innerHTML = cuts.length ? cuts.map(c => {
            const cons = (c.cons_from != null && c.cons_to != null) ? ' · LT-' + String(c.cons_from).padStart(4, '0') + (c.cons_to !== c.cons_from ? ' a LT-' + String(c.cons_to).padStart(4, '0') : '') : '';
            const lbl = esc(dmy(c.period_start)) + ' – ' + esc(dmy(c.period_end));
            return '<div class="oc-row tr-cut-row" data-cutid="' + esc(c.id) + '" title="Doble clic para ver el detalle" style="cursor:pointer"><div class="l"><b>' + dmy(c.period_start) + ' → ' + dmy(c.period_end) + ' · ' + money(c.total) + '</b>' +
            '<span>' + c.n + ' traslado(s)' + (c.techs ? ' · ' + c.techs + ' técnico(s)' : '') + cons + '</span>' +
            '<span>Cerrado ' + dmy(c.closed_at) + (c.status === 'pagado' && c.paid_at ? ' · Pagado ' + dmy(c.paid_at) : '') + (c.note ? ' · ' + esc(c.note) : '') + '</span></div>' +
            '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
            '<span class="oc-badge ' + (c.status === 'pagado' ? 'ok' : 'sch') + '">' + (c.status === 'pagado' ? 'Pagado' : 'Cerrado') + '</span>' +
            '<button type="button" class="oc-mini" onclick="trCutOpenDetail(\'' + esc(c.id) + '\')"><i class="fa-solid fa-eye"></i> Detalle</button>' +
            '<button type="button" class="oc-mini tr-pdf-btn" onclick="trCutPDF(\'' + esc(c.id) + '\',\'' + lbl + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button>' +
            (c.status === 'cerrado' ? '<button type="button" class="oc-mini" onclick="trCutRevert(\'' + esc(c.id) + '\')">Revertir</button>' : '') +
            '</div></div>';
        }).join('')
            : '<div class="oc-empty">Aún no hay cortes de transportes.</div>';
        trCutPreview();
    }

    window.trCutPreview = async function () {
        const f = q('trcut-from').value, t = q('trcut-to').value, box = q('trcut-prev'), btn = q('trcut-btn');
        btn.disabled = true;
        if (!f || !t || t < f) { box.innerHTML = '<span class="tr-warn">Revisa las fechas del periodo.</span>'; return; }
        box.textContent = 'Calculando…';
        const r = await rpc('ops_cut_preview', Object.assign(auth(), { p_from: f, p_to: t }));
        if (f !== q('trcut-from').value || t !== q('trcut-to').value) return;
        if (!r.ok) { box.innerHTML = '<span class="tr-warn">' + esc(r.msg) + '</span>'; return; }
        const d = r.data || {};
        let h = 'Entran al corte: <b>' + d.approved_n + '</b> aprobado(s) por <b>' + money(d.approved_total) + '</b>.';
        if (d.pending_n > 0) h += '<br><span class="tr-warn">Hay ' + d.pending_n + ' pendiente(s) (' + money(d.pending_total) + ') que NO entrarán. Apruébalos o recházalos antes de cortar.</span>';
        if (d.overlap) { h += '<br><span class="tr-warn">Se cruza con el corte del ' + dmy(d.overlap.from) + ' al ' + dmy(d.overlap.to) + '.</span>'; }
        else if (d.approved_n > 0) btn.disabled = false;
        if (!d.approved_n && !d.overlap) h += '<br><span class="tr-warn">No hay aprobados para cortar en este periodo.</span>';
        box.innerHTML = h;
    };

    window.trCutCreate = async function () {
        if (busy) return;
        const f = q('trcut-from').value, t = q('trcut-to').value;
        if (!f || !t || t < f) return showToast('Revisa las fechas del periodo.', 'error');
        if (!confirm('¿Cerrar el corte del ' + dmy(f) + ' al ' + dmy(t) + '?\nLos traslados aprobados quedarán bloqueados. Podrás revertirlo mientras no esté pagado.')) return;
        busy = true; const btn = q('trcut-btn'); btn.disabled = true;
        try {
            const r = await rpc('ops_cut_create', Object.assign(auth(), { p_from: f, p_to: t, p_note: q('trcut-note').value.trim() || null }));
            if (!r.ok) return showToast(r.msg, 'error');
            const d = r.data || {};
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'operational_cuts', 'Corte transportes ' + f + ' a ' + t + ': ' + d.count + ' traslados');
            showToast('Corte cerrado: ' + d.count + ' traslado(s) por ' + money(d.total) + '.' + (d.pending_left ? ' Quedaron ' + d.pending_left + ' pendiente(s) fuera.' : ''));
            q('trcut-note').value = '';
            try { if (d.id) await rpc('ops_tr_cut_detail', Object.assign(auth(), { p_cut_id: d.id })); } catch (_) {} // fija los consecutivos desde el cierre
        } finally { busy = false; }
        await trCutsLoad(true); trLoad();
    };

    window.trCutRevert = async function (id) {
        if (busy) return;
        if (!confirm('¿Revertir este corte?\nLos traslados quedarán libres (aprobados, sin corte) y podrás editarlos o volver a cortar.')) return;
        busy = true;
        try {
            const r = await rpc('ops_cut_revert', Object.assign(auth(), { p_id: id }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('UPDATE', 'operational_cuts', 'Corte revertido ' + id + ': ' + ((r.data || {}).released || 0) + ' traslados liberados');
            showToast('Corte revertido: ' + ((r.data || {}).released || 0) + ' traslado(s) liberados.');
        } finally { busy = false; }
        await trCutsLoad(true); trLoad();
    };

    /* ================================================================
       4A · PDF de liquidación de transportes
       Usa jsPDF desde CDN. Carga el script solo la primera vez.
    ================================================================ */
    function loadJsPDF() {
        return new Promise((resolve, reject) => {
            if (window.jspdf && window.jspdf.jsPDF) return resolve(window.jspdf.jsPDF);
            if (document.getElementById('jspdf-cdn')) {
                // ya se está cargando: espera
                const iv = setInterval(() => {
                    if (window.jspdf && window.jspdf.jsPDF) { clearInterval(iv); resolve(window.jspdf.jsPDF); }
                }, 80);
                return;
            }
            const s = document.createElement('script');
            s.id = 'jspdf-cdn';
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
            s.onload = () => resolve(window.jspdf.jsPDF);
            s.onerror = () => reject(new Error('No se pudo cargar jsPDF. Verifica tu conexión.'));
            document.head.appendChild(s);
        });
    }

    /* ---- Helpers compartidos (PDF y ventana de detalle) ---- */
    const clean = s => String(s == null ? '' : s).replace(/[\u2013\u2014\u2192]/g, '-').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '').trim();
    const dmyPdf = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : '-'; };
    const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const mesesDe = rowsX => {
        const set = new Map();
        rowsX.forEach(x => { const m = /^(\d{4})-(\d{2})/.exec(String(x.work_date || '')); if (m) set.set(m[1] + m[2], { y: +m[1], m: +m[2] - 1 }); });
        const list = [...set.entries()].sort((p, q2) => p[0].localeCompare(q2[0])).map(e => e[1]);
        if (!list.length) return '-';
        const years = new Set(list.map(x => x.y));
        if (years.size === 1) return list.map(x => MESES[x.m]).join('-') + ' ' + list[0].y;
        return list.map(x => MESES[x.m] + ' ' + x.y).join('-');
    };
    const cargoDe = role => {
        const v = clean(role).toUpperCase();
        if (!v || v === 'TECH' || v === 'TECNICO' || v === 'TÉCNICO') return 'Técnico';
        if (v === 'ADMIN') return 'Administrador';
        return clean(role).charAt(0).toUpperCase() + clean(role).slice(1).toLowerCase();
    };
    const docNoDe = n => 'LT-' + String(n || 0).padStart(4, '0');
    const userName = id => { const u = (typeof systemUsers !== 'undefined' ? systemUsers : []).find(x => String(x.id) === String(id)); return u && u.name ? u.name : (id || '-'); };
    const dtime = s => { try { return s ? new Date(s).toLocaleString('es-CO') : '-'; } catch (_) { return '-'; } };

    /* Trae el corte y lo agrupa: una legalización por técnico con su consecutivo real */
    async function trCutFetch(cutId) {
        const r = await rpc('ops_tr_cut_detail', Object.assign(auth(), { p_cut_id: cutId }));
        if (!r.ok) return { err: r.msg || 'Error al obtener detalle del corte.' };
        const d = r.data || {};
        const consec = new Map((d.legalizations || []).map(l => [String(l.employee_id), Number(l.consecutive)]));
        const groups = new Map();
        (d.rows || []).forEach(f => {
            const key = String(f.employee_id || f.employee_name || '-');
            if (!groups.has(key)) groups.set(key, { key, id: String(f.employee_id || ''), name: f.employee_name || '-', role: f.employee_role || '', rows: [], consecutive: consec.get(String(f.employee_id)) || 0 });
            groups.get(key).rows.push(f);
        });
        const techs = [...groups.values()].sort((x, y2) => (x.consecutive - y2.consecutive) || x.name.localeCompare(y2.name, 'es'));
        return { d, cut: d.cut || {}, techs };
    }

    /* Resuelve el número de centro de costo de un cliente por ID o por nombre */
    function resolveCostCenterNumber(clientId, clientName) {
        const cat = (typeof clientsCatalog !== 'undefined' && Array.isArray(clientsCatalog)) ? clientsCatalog : [];
        const getCC = c => c ? String(c.costCenterNumber || c.costCenterCode || c.costCenter || '').trim() : '';
        if (clientId != null && String(clientId).trim() !== '') {
            const byId = cat.find(c => c && String(c.id) === String(clientId).trim());
            const cc = getCC(byId);
            if (cc) return cc;
        }
        const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
        const parts = String(clientName || '').split(/\s*(?:→|->|\/)\s*/).map(s => s.trim()).filter(Boolean);
        if (!parts.length) return '-';
        const found = [];
        parts.forEach(part => {
            const k = norm(part);
            if (!k) return;
            const byName = cat.find(c => c && norm(c.name) === k);
            const cc = getCC(byName);
            if (cc && !found.includes(cc)) found.push(cc);
        });
        return found.length ? found.join(' / ') : '-';
    }

    async function ensureClientsLoadedForPdf() {
        if ((typeof clientsCatalog === 'undefined' || !Array.isArray(clientsCatalog) || !clientsCatalog.length)
            && typeof hvacRefreshOfficialClients === 'function') {
            try { await hvacRefreshOfficialClients(); } catch (_) {}
        }
    }

    window.trCutPDF = async function (cutId, label, onlyEmployeeId) {
        if (busy) return;
        busy = true;
        showToast('Generando PDF…');
        try {
            let JsPDF;
            try { JsPDF = await loadJsPDF(); }
            catch (e) { return showToast(e.message, 'error'); }

            /* Membrete oficial (mismo encabezado y pie del recibo de caja menor) */
            let letterhead;
            try {
                if (typeof afcLoadCajaReceiptLetterhead !== 'function') throw new Error('No se pudo cargar el membrete oficial. Recarga la página.');
                letterhead = await afcLoadCajaReceiptLetterhead();
            } catch (e) { return showToast(e && e.message ? e.message : 'No se pudo cargar el encabezado y pie de página.', 'error'); }

            await ensureClientsLoadedForPdf();

            const res = await trCutFetch(cutId);
            if (res.err) return showToast(res.err, 'error');
            const cut = res.cut;
            let techs = res.techs;
            if (!techs.length) return showToast('Este corte no tiene traslados.', 'error');
            if (techs.some(x => !x.consecutive)) return showToast('Falta ejecutar el SQL 15 (consecutivos de legalización) en Supabase.', 'error');
            if (onlyEmployeeId) techs = techs.filter(x => x.id === String(onlyEmployeeId));
            if (!techs.length) return showToast('No se encontró ese técnico en el corte.', 'error');

            const doc = new JsPDF('portrait', 'mm', 'letter');
            const PW = doc.internal.pageSize.getWidth();
            const PH = doc.internal.pageSize.getHeight();
            const M = 15, CW = PW - 2 * M;
            const IMG_H = CW * 93 / 1241;
            const HEAD_Y = 6, FOOT_Y = PH - 6 - IMG_H;
            const TOP = HEAD_Y + IMG_H + 7, BOTTOM = FOOT_Y - 7;
            const AVAIL_H = BOTTOM - TOP;
            const NAVY = [27, 54, 93];
            const moneyPdf = n => '$ ' + _fmtN(Math.round(Number(n) || 0));

            /* Perfiles de densidad (Carta, siempre legible):
               0 = Normal (espacioso) · 1 = Compacto · 2 = Ajustado (evita páginas con solo firmas) */
            const PROFILES = [
                { titleH: 15.5, infoFs: 9, infoLh: 4.2, infoPad: 9,   gap: 5.5, secH: 6.4, thH: 6.0, tdFs: 7.2, tdLh: 3.5, tdPad: 3.4, sigGap: 20, sigH: 11 },
                { titleH: 13.0, infoFs: 8.5, infoLh: 3.8, infoPad: 7.5, gap: 4.0, secH: 5.8, thH: 5.4, tdFs: 7.0, tdLh: 3.2, tdPad: 2.3, sigGap: 14, sigH: 10 },
                { titleH: 11.5, infoFs: 8.2, infoLh: 3.5, infoPad: 6.5, gap: 3.0, secH: 5.4, thH: 5.0, tdFs: 6.8, tdLh: 3.0, tdPad: 1.7, sigGap: 11, sigH: 9.5 }
            ];

            const measureInfoH = (info, pf) => {
                const colW = CW / 2;
                let total = 0;
                for (let i = 0; i < info.length; i += 2) {
                    const cells = [info[i], info[i + 1]];
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(pf.infoFs);
                    const lines = cells.map(c => doc.splitTextToSize(clean(c[1]), colW - 8));
                    total += Math.max(...lines.map(l => l.length), 1) * pf.infoLh + pf.infoPad;
                }
                return total;
            };

            const measureRowsH = (cols, rowsData, pf) => rowsData.map(row => {
                const wrapped = row.map((cell, ci) => {
                    doc.setFont('helvetica', ci === cols.length - 1 ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs);
                    return doc.splitTextToSize(clean(cell), cols[ci].w - 3.5);
                });
                return Math.max(...wrapped.map(l => l.length), 1) * pf.tdLh + pf.tdPad;
            });

            let y = TOP;
            let techFirstPage = 1;
            const pageRanges = [];

            const decorate = () => {
                doc.addImage(letterhead.header, 'JPEG', M, HEAD_Y, CW, IMG_H);
                doc.addImage(letterhead.footer, 'JPEG', M, FOOT_Y, CW, IMG_H);
            };
            const newPage = () => { doc.addPage(); decorate(); y = TOP; };

            const detailCols = [
                { h: 'Fecha',    w: 22 },
                { h: 'Origen',   w: 47 },
                { h: 'C. Costo', w: 22, center: true },
                { h: 'Destino',  w: 47 },
                { h: 'C. Costo', w: 22, center: true },
                { h: 'Valor',    w: CW - 160, right: true }
            ];
            const sumCols = [{ h: 'Concepto', w: CW - 50 }, { h: 'Valor', w: 50, right: true }];

            techs.forEach((tech, ti) => {
                if (ti === 0) decorate(); else newPage();
                techFirstPage = doc.getNumberOfPages();
                const total = tech.rows.reduce((s, x) => s + (Number(x.amount) || 0), 0);
                const docNo = docNoDe(tech.consecutive);

                const info = [
                    ['Técnico', tech.name],
                    ['Cargo', cargoDe(tech.role)],
                    ['Periodo del corte', dmyPdf(cut.period_start) + ' al ' + dmyPdf(cut.period_end)],
                    ['Mes', mesesDe(tech.rows)],
                    ['Traslados', String(tech.rows.length)],
                    ['Total a legalizar', moneyPdf(total)]
                ];
                const detailRows = tech.rows.map(x => [
                    dmyPdf(x.work_date),
                    x.from_client_name || '-',
                    resolveCostCenterNumber(x.from_client_id, x.from_client_name),
                    x.to_client_name || '-',
                    resolveCostCenterNumber(x.to_client_id, x.to_client_name),
                    moneyPdf(x.amount)
                ]);
                const summaryRows = [
                    ['Cantidad de traslados', String(tech.rows.length)],
                    ['Valor total transportes', moneyPdf(total)]
                ];

                /* Selección inteligente de densidad:
                   1) Intenta encajar todo en 1 sola página (Normal -> Compacto -> Ajustado).
                   2) Si realmente requiere 2+ páginas, usa Normal para aprovechar bien la siguiente página. */
                let pf = PROFILES[0];
                let fitsOnePage = false;
                for (let pi = 0; pi < PROFILES.length; pi++) {
                    const cand = PROFILES[pi];
                    const hInfo = measureInfoH(info, cand);
                    const hDet  = measureRowsH(detailCols, detailRows, cand).reduce((a, b) => a + b, 0);
                    const hSum  = measureRowsH(sumCols, summaryRows, cand).reduce((a, b) => a + b, 0);
                    const totalH = cand.titleH + hInfo + cand.gap
                        + cand.secH + cand.thH + hDet + cand.gap
                        + cand.secH + cand.thH + hSum
                        + cand.sigGap + cand.sigH;
                    if (totalH <= AVAIL_H) {
                        pf = cand;
                        fitsOnePage = true;
                        break;
                    }
                }
                if (!fitsOnePage) pf = PROFILES[0];

                const sectionTitle = text => {
                    doc.setFillColor(...NAVY); doc.rect(M, y, CW, pf.secH, 'F');
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.8); doc.setTextColor(255, 255, 255);
                    doc.text(text.toUpperCase(), M + 3, y + pf.secH * 0.69);
                    y += pf.secH;
                };

                const drawTableHeader = cols => {
                    doc.setFillColor(226, 232, 240); doc.rect(M, y, CW, pf.thH, 'F');
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(pf.tdFs); doc.setTextColor(15, 23, 42);
                    let x = M;
                    cols.forEach(c => {
                        if (c.right) doc.text(c.h, x + c.w - 2, y + pf.thH * 0.68, { align: 'right' });
                        else if (c.center) doc.text(c.h, x + c.w / 2, y + pf.thH * 0.68, { align: 'center' });
                        else doc.text(c.h, x + 2, y + pf.thH * 0.68);
                        x += c.w;
                    });
                    y += pf.thH;
                };

                const drawTable = (cols, rowsData, forceBreakBeforeIdx) => {
                    drawTableHeader(cols);
                    rowsData.forEach((row, i) => {
                        const wrapped = row.map((cell, ci) => {
                            doc.setFont('helvetica', ci === cols.length - 1 ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs);
                            return doc.splitTextToSize(clean(cell), cols[ci].w - 3.5);
                        });
                        const rowH = Math.max(...wrapped.map(l => l.length), 1) * pf.tdLh + pf.tdPad;
                        if ((forceBreakBeforeIdx != null && i === forceBreakBeforeIdx) || (y + rowH > BOTTOM)) {
                            newPage();
                            drawTableHeader(cols);
                        }
                        if (i % 2 === 1) { doc.setFillColor(244, 247, 251); doc.rect(M, y, CW, rowH, 'F'); }
                        let x = M;
                        const textY = y + pf.tdLh + pf.tdPad * 0.25;
                        wrapped.forEach((lines, ci) => {
                            const last = ci === cols.length - 1;
                            doc.setFont('helvetica', last ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs); doc.setTextColor(30, 41, 59);
                            if (cols[ci].right) doc.text(lines, x + cols[ci].w - 2, textY, { align: 'right' });
                            else if (cols[ci].center) doc.text(lines, x + cols[ci].w / 2, textY, { align: 'center' });
                            else doc.text(lines, x + 2, textY);
                            x += cols[ci].w;
                        });
                        doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.2); doc.line(M, y + rowH, M + CW, y + rowH);
                        y += rowH;
                    });
                };

                /* Título */
                doc.setFont('helvetica', 'bold'); doc.setFontSize(13.5); doc.setTextColor(15, 23, 42);
                doc.text('LEGALIZACIÓN DE TRANSPORTES', PW / 2, y + 4.5, { align: 'center' });
                doc.setFont('helvetica', 'normal'); doc.setFontSize(8.2); doc.setTextColor(100, 116, 139);
                doc.text('Documento N.º ' + docNo, PW / 2, y + 9.5, { align: 'center' });
                y += pf.titleH;

                /* Ficha del técnico */
                const colW = CW / 2;
                for (let i = 0; i < info.length; i += 2) {
                    const cells = [info[i], info[i + 1]];
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(pf.infoFs);
                    const lines = cells.map(c => doc.splitTextToSize(clean(c[1]), colW - 8));
                    const h = Math.max(...lines.map(l => l.length), 1) * pf.infoLh + pf.infoPad;
                    cells.forEach((c, k) => {
                        const x = M + k * colW;
                        doc.setDrawColor(203, 213, 225); doc.setLineWidth(0.25); doc.rect(x, y, colW, h);
                        doc.setFont('helvetica', 'normal'); doc.setFontSize(6.3); doc.setTextColor(100, 116, 139);
                        doc.text(c[0].toUpperCase(), x + 3, y + 3.6);
                        doc.setFont('helvetica', 'bold'); doc.setFontSize(pf.infoFs); doc.setTextColor(15, 23, 42);
                        doc.text(lines[k], x + 3, y + 3.6 + pf.infoLh + 0.5);
                    });
                    y += h;
                }
                y += pf.gap;

                /* Regla anti-huérfanas (solo cuando requiere 2+ páginas):
                   Si todas las filas caben en la pág 1 pero Resumen + Firmas no, pasa las últimas 3 filas a la pág 2
                   para que la pág 2 quede equilibrada y nunca con solo firmas. */
                const sumBlockH = pf.gap + pf.secH + pf.thH + measureRowsH(sumCols, summaryRows, pf).reduce((a, b) => a + b, 0) + pf.sigGap + pf.sigH;
                let forceBreakIdx = null;
                if (!fitsOnePage && detailRows.length > 4) {
                    const rowHeights = measureRowsH(detailCols, detailRows, pf);
                    const tableEndY = y + pf.secH + pf.thH + rowHeights.reduce((a, b) => a + b, 0);
                    if (tableEndY <= BOTTOM && (tableEndY + sumBlockH > BOTTOM)) {
                        forceBreakIdx = Math.max(1, detailRows.length - 3);
                    }
                }

                sectionTitle('Detalle de traslados');
                drawTable(detailCols, detailRows, forceBreakIdx);

                /* Resumen + Firmas siempre juntos (nunca firmas solas en página aparte) */
                if (!fitsOnePage && (y + sumBlockH > BOTTOM)) newPage();
                else y += pf.gap;

                sectionTitle('Resumen');
                drawTable(sumCols, summaryRows, null);

                /* Firmas: Técnico y Director de Mantenimiento */
                y += pf.sigGap;
                const sigW = 74, sigGap = 22;
                const sx1 = M + (CW - (sigW * 2 + sigGap)) / 2;
                const sx2 = sx1 + sigW + sigGap;
                doc.setDrawColor(100, 116, 139); doc.setLineWidth(0.3);
                doc.line(sx1, y, sx1 + sigW, y);
                doc.line(sx2, y, sx2 + sigW, y);

                doc.setFont('helvetica', 'bold'); doc.setFontSize(8.3); doc.setTextColor(15, 23, 42);
                doc.text(doc.splitTextToSize(clean(tech.name), sigW - 2).slice(0, 2), sx1 + sigW / 2, y + 4.4, { align: 'center' });
                doc.text('Director de Mantenimiento', sx2 + sigW / 2, y + 4.4, { align: 'center' });

                doc.setFont('helvetica', 'normal'); doc.setFontSize(6.8); doc.setTextColor(100, 116, 139);
                doc.text('Firma del Técnico', sx1 + sigW / 2, y + 8.8, { align: 'center' });
                doc.text('Firma y Aprobación', sx2 + sigW / 2, y + 8.8, { align: 'center' });

                pageRanges.push([techFirstPage, doc.getNumberOfPages()]);
            });

            /* Numeración por legalización (cada técnico cuenta sus propias páginas) */
            pageRanges.forEach(([from, to]) => {
                for (let p = from; p <= to; p++) {
                    doc.setPage(p);
                    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(100, 116, 139);
                    doc.text('Página ' + (p - from + 1) + ' de ' + (to - from + 1), PW - M, FOOT_Y - 2, { align: 'right' });
                }
            });

            const fname = 'Legalizacion_Transportes_' + (onlyEmployeeId ? docNoDe(techs[0].consecutive) + '_' : '') + String(cut.period_start || '').replace(/-/g, '') + '_' + String(cut.period_end || '').replace(/-/g, '') + '.pdf';
            doc.save(fname);
            showToast('PDF descargado: ' + fname + ' (' + techs.length + ' legalización(es))');
        } catch (e) {
            showToast('Error al generar PDF: ' + (e.message || e), 'error');
        } finally { busy = false; }
    };

    /* ================================================================
       Detalle del corte (doble clic en la lista) + marcar como pagado
    ================================================================ */
    function ensureDetailModal() {
        let m = q('trcutd-modal');
        if (m) return m;
        const st = document.createElement('style');
        st.textContent = '#trcutd-modal{z-index:100050}#trcutd-modal .mx-sheet{max-width:760px;max-height:92vh;overflow-y:auto}' +
            '.trd-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:12px 14px}' +
            '.trd-kpi{border:1px solid rgba(148,163,184,.35);border-radius:12px;padding:9px 11px}.trd-kpi small{display:block;font-size:10px;opacity:.65;text-transform:uppercase;font-weight:700}.trd-kpi b{font-size:14px}' +
            '.trd-act{display:flex;gap:8px;flex-wrap:wrap;margin:0 14px 12px}' +
            '.trd-tech{border:1px solid rgba(148,163,184,.35);border-radius:14px;margin:0 14px 10px;overflow:hidden}.trd-tech summary{cursor:pointer;padding:11px 13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}' +
            '.trd-tech summary .sp{flex:1}.trd-tbl{width:100%;border-collapse:collapse;font-size:12px}.trd-tbl th,.trd-tbl td{padding:6px 8px;border-top:1px solid rgba(148,163,184,.3);text-align:left;vertical-align:top}.trd-tbl th{font-size:10px;text-transform:uppercase;opacity:.65}.trd-tbl .r{text-align:right;white-space:nowrap}';
        document.head.appendChild(st);
        m = document.createElement('div');
        m.id = 'trcutd-modal'; m.className = 'mx-modal hidden';
        m.onclick = e => { if (e.target === m) trCutCloseDetail(); };
        m.innerHTML = '<div class="mx-sheet" role="dialog" aria-modal="true"><div class="mx-head"><h3><i class="fa-solid fa-scissors text-teal-600"></i> <span id="trcutd-title">Detalle del corte</span></h3><button type="button" class="mx-x" onclick="trCutCloseDetail()" aria-label="Cerrar">×</button></div><div id="trcutd-body"></div></div>';
        document.body.appendChild(m);
        return m;
    }
    window.trCutCloseDetail = function () { const m = q('trcutd-modal'); if (m) m.classList.add('hidden'); };

    window.trCutOpenDetail = async function (cutId) {
        const m = ensureDetailModal(), body = q('trcutd-body');
        m.classList.remove('hidden');
        body.innerHTML = '<div class="oc-empty">Cargando…</div>';
        const res = await trCutFetch(cutId);
        if (res.err) { body.innerHTML = '<div class="oc-err" style="margin:14px">' + esc(res.err) + '</div>'; if (/no encontrado|revertido/i.test(res.err)) { setTimeout(trCutCloseDetail, 1600); trCutsLoad(false); } return; }
        const { d, cut, techs } = res;
        const paid = cut.status === 'pagado';
        q('trcutd-title').textContent = 'Corte ' + dmy(cut.period_start) + ' al ' + dmy(cut.period_end);
        const grand = Number(d.grand_total || 0), n = (d.rows || []).length;
        const kpi = (l, v) => '<div class="trd-kpi"><small>' + l + '</small><b>' + v + '</b></div>';
        let h = '<div class="trd-kpis">' +
            kpi('Estado', paid ? 'Pagado' : 'Cerrado (pendiente de pago)') +
            kpi('Total del corte', money(grand)) +
            kpi('Traslados', n) + kpi('Técnicos', techs.length) +
            kpi('Cerrado', esc(dtime(cut.closed_at)) + '<br><span style="font-weight:500;font-size:11px">por ' + esc(userName(cut.closed_by)) + '</span>') +
            (paid ? kpi('Pagado', esc(dtime(cut.paid_at)) + '<br><span style="font-weight:500;font-size:11px">por ' + esc(userName(cut.paid_by)) + '</span>') : '') +
            '</div>';
        if (cut.note) h += '<div class="oc-card" style="margin:0 14px 12px"><b>Nota:</b> ' + esc(cut.note) + '</div>';
        h += '<div class="trd-act">' +
            '<button type="button" class="mx-btn mx-btn-pri" onclick="trCutPDF(\'' + esc(cut.id) + '\')"><i class="fa-solid fa-file-pdf"></i> Descargar PDF (todos los técnicos)</button>' +
            (!paid ? '<button type="button" class="mx-btn mx-btn-pri" style="background:#059669" onclick="trCutPay(\'' + esc(cut.id) + '\')"><i class="fa-solid fa-circle-check"></i> Marcar como pagado</button>' +
                     '<button type="button" class="mx-btn" onclick="trCutRevertFromDetail(\'' + esc(cut.id) + '\')">Revertir corte</button>' : '') +
            '</div>';
        h += techs.map(tc => {
            const total = tc.rows.reduce((s, x) => s + (Number(x.amount) || 0), 0);
            return '<details class="trd-tech"><summary><b>' + docNoDe(tc.consecutive) + '</b><span>' + esc(tc.name) + ' · ' + esc(cargoDe(tc.role)) + '</span><span class="sp"></span><span>' + esc(mesesDe(tc.rows)) + '</span><span>' + tc.rows.length + ' traslado(s)</span><b>' + money(total) + '</b>' +
                '<button type="button" class="oc-mini" onclick="event.preventDefault();event.stopPropagation();trCutPDF(\'' + esc(cut.id) + '\',\'\',\'' + esc(tc.id) + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button></summary>' +
                '<div style="overflow-x:auto"><table class="trd-tbl"><thead><tr><th>Fecha</th><th>Origen</th><th>Destino</th><th>Motivo</th><th>Fuente</th><th class="r">Valor</th></tr></thead><tbody>' +
                tc.rows.map(x => '<tr><td>' + dmy(x.work_date) + '</td><td>' + esc(x.from_client_name || '—') + '</td><td>' + esc(x.to_client_name || '—') + '</td><td>' + esc(cleanReason(x.reason)) + '</td><td>' + (x.source === 'gps' ? 'GPS' : 'Manual') + '</td><td class="r"><b>' + money(x.amount) + '</b></td></tr>').join('') +
                '</tbody></table></div></details>';
        }).join('');
        body.innerHTML = h;
    };

    window.trCutPay = async function (cutId) {
        if (busy) return;
        if (!confirm('¿Confirmas que este corte ya fue PAGADO?\n\nAl marcarlo como pagado ya no podrá revertirse y sus consecutivos de legalización quedan fijos.')) return;
        busy = true;
        try {
            const r = await rpc('ops_cut_pay', Object.assign(auth(), { p_id: cutId }));
            if (!r.ok) return showToast(r.msg || 'No se pudo marcar como pagado.', 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('UPDATE', 'operational_cuts', 'Corte de transportes pagado ' + cutId);
            showToast('Corte marcado como pagado.');
        } finally { busy = false; }
        await trCutsLoad(false);
        await trLoad();
        trCutOpenDetail(cutId);
    };

    window.trCutRevertFromDetail = async function (cutId) {
        await window.trCutRevert(cutId);
        trCutOpenDetail(cutId);   // si ya no existe, la ventana se cierra sola
    };

    /* Doble clic / doble toque sobre un corte de la lista abre el detalle */
    (function () {
        const rowOf = el => el && el.closest ? el.closest('#trcut-list .tr-cut-row') : null;
        document.addEventListener('dblclick', e => {
            if (e.target.closest('button, a')) return;
            const r = rowOf(e.target); if (r) { const s = window.getSelection && window.getSelection(); if (s && s.removeAllRanges) s.removeAllRanges(); trCutOpenDetail(r.dataset.cutid); }
        });
        let last = { r: null, t: 0 };
        document.addEventListener('pointerup', e => {
            if (e.pointerType !== 'touch' || e.target.closest('button, a')) return;
            const r = rowOf(e.target); if (!r) { last.r = null; return; }
            const now = Date.now();
            if (last.r === r && now - last.t < 350) { last.r = null; trCutOpenDetail(r.dataset.cutid); } else last = { r, t: now };
        });
    })();

    /* Convierte una URL de imagen a base64 para incrustarla en jsPDF */
    async function fetchImgBase64(url) {
        try {
            const r = await fetch(url);
            if (!r.ok) return null;
            const blob = await r.blob();
            const ext = blob.type.includes('png') ? 'PNG' : blob.type.includes('gif') ? 'GIF' : 'JPEG';
            return new Promise((res, rej) => {
                const fr = new FileReader();
                fr.onload = () => res({ data: fr.result, ext });
                fr.onerror = rej;
                fr.readAsDataURL(blob);
            });
        } catch (_) { return null; }
    }

    /* ============================================================ */
    window.trOpenNew = function () {
        if (!isAdmin()) return showToast('Solo el administrador puede registrar traslados.', 'error');
        const users = (systemUsers || []).filter(u => u && u.name && (typeof isUserActive !== 'function' || isUserActive(u))).sort((a, b) => a.name.localeCompare(b.name, 'es'));
        q('tr-emp').innerHTML = '<option value="">Selecciona…</option>' + users.map(u => '<option value="' + esc(u.id) + '">' + esc(u.name) + (u.role === 'TECH' ? '' : ' (' + esc(u.role) + ')') + '</option>').join('');
        const cli = [...new Map((clientsCatalog || []).filter(c => c && c.name).map(c => [String(c.id), c.name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'));
        const opts = '<option value="">—</option>' + cli.map(c => '<option value="' + esc(c[0]) + '">' + esc(c[1]) + '</option>').join('');
        q('tr-from-cli').innerHTML = opts; q('tr-to-cli').innerHTML = opts;
        q('tr-date').value = iso(new Date()); q('tr-date').max = iso(new Date()); q('tr-amt').value = ''; q('tr-reason').value = '';
        q('tr-modal').classList.remove('hidden');
    };
    window.trCloseNew = function () { q('tr-modal').classList.add('hidden'); };

    window.trSaveNew = async function () {
        if (busy) return;
        const u = (systemUsers || []).find(x => String(x.id) === q('tr-emp').value && (typeof isUserActive !== 'function' || isUserActive(x)));
        if (!u) return showToast('Selecciona un empleado activo.', 'error');
        if (!q('tr-date').value) return showToast('Indica la fecha.', 'error');
        if (!q('tr-reason').value.trim()) return showToast('Indica el motivo del traslado.', 'error');
        const nm = id => { const s = q(id); return s.value ? s.options[s.selectedIndex].text : ''; };
        const amt = parseInt(q('tr-amt').value.replace(/\D/g, ''), 10) || null;
        busy = true;
        try {
            const r = await rpc('ops_transfer_add_manual', Object.assign(auth(), {
                p_employee_id: String(u.id), p_employee_name: u.name, p_employee_role: u.cargo || u.position || u.jobTitle || u.role || '',
                p_work_date: q('tr-date').value, p_reason: q('tr-reason').value.trim(),
                p_from_client_id: q('tr-from-cli').value, p_from_client_name: nm('tr-from-cli'),
                p_to_client_id: q('tr-to-cli').value, p_to_client_name: nm('tr-to-cli'), p_amount: amt }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'hvac_transfers', 'Traslado manual de ' + u.name);
            showToast('Traslado registrado. Queda pendiente de aprobación.');
            trCloseNew();
        } finally { busy = false; }
        if (q('tr-status') && q('tr-status').value !== 'Pendiente') q('tr-status').value = '';
        trLoad();
    };

    document.addEventListener('DOMContentLoaded', () => { const a = q('tr-amt'); if (a) a.addEventListener('input', () => { const n = parseInt(a.value.replace(/\D/g, ''), 10) || 0; a.value = n ? _fmtN(n) : ''; }); });
    document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (q('trcutd-modal') && !q('trcutd-modal').classList.contains('hidden')) { trCutCloseDetail(); return; } if (q('trcut-modal') && !q('trcut-modal').classList.contains('hidden')) trCloseCuts(); else if (q('tr-modal') && !q('tr-modal').classList.contains('hidden')) trCloseNew(); });
})();
