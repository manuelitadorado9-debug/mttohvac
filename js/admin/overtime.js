/* ===== Horas Extras · Tabla sin corte, cortes desplegables, aprobación entera, cliente y PDF por técnico =====
   Solo ADMIN. Mismas reglas de cortes y legalizaciones por técnico que Transportes. */
(function () {
    const q = id => document.getElementById(id);
    const me = () => systemUsers.find(u => String(u.id) === String(activeUser));
    const _fmtN = (typeof hvacFmtNum === 'function') ? hvacFmtNum : (v => { const n = Math.round(Number(v) || 0); return (n < 0 ? '-' : '') + Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.'); });
    const money = n => '$ ' + _fmtN(Math.round(Number(n) || 0));
    const hrs = n => (typeof hvacFmtNum === 'function' ? hvacFmtNum(Math.round(Number(n || 0) * 100) / 100) : String(Math.round(Number(n || 0) * 100) / 100).replace('.', ',')) + ' h';
    const dmy = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : '—'; };
    const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const hm = s => { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? '—' : d.toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit', hour12: false }); };
    const TYPES = { diurna: 'Diurna', nocturna: 'Nocturna', dominical: 'Dominical', festiva: 'Festiva' };

    let rows = [], cutsList = [], busy = false, started = false;
    const PAGE_SIZE = 15, CUTS_INITIAL_SHOW = 10;
    let otPage = 1, cutsVisibleCount = CUTS_INITIAL_SHOW, approveTarget = null;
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
            const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, {
                method: 'POST',
                headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            if (r.ok) { let d = null; try { d = await r.json(); } catch (_) {} return { ok: true, data: d }; }
            let m = ''; try { m = (await r.json()).message || ''; } catch (_) {}
            if (/could not find the function|PGRST202/i.test(m)) m = 'Falta ejecutar el SQL 23 de Horas Extras en Supabase.';
            return { ok: false, msg: m || ('Error ' + r.status) };
        } catch (e) { return { ok: false, msg: 'Sin conexión.' }; }
    }
    const auth = () => window.opsAuth();
    const isAdmin = () => { const u = me(); return !!(u && u.role === 'ADMIN' && (typeof isUserActive !== 'function' || isUserActive(u))); };

    window.otInit = function () {
        if (!started) {
            started = true;
            const t = new Date(), f = new Date();
            f.setDate(f.getDate() - 30);
            q('ot-from').value = iso(f);
            q('ot-to').value = iso(t);
            if (q('ot-status')) q('ot-status').value = '';
        }
        otLoad();
    };

    function ensureCutsAccordionHost() {
        let host = q('ot-cuts-accordion');
        if (!host) {
            const listEl = q('ot-list');
            if (!listEl || !listEl.parentNode) return null;
            host = document.createElement('div');
            host.id = 'ot-cuts-accordion';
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

    window.otLoad = async function () {
        const box = q('ot-list'); if (!box) return;
        const accHost = ensureCutsAccordionHost();
        if (!isAdmin()) {
            box.innerHTML = '<div class="oc-empty">Solo el administrador puede ver las horas extras.</div>';
            if (accHost) accHost.innerHTML = '';
            return;
        }
        box.innerHTML = '<div class="oc-empty">Cargando…</div>';
        if (accHost && !cutsList.length) accHost.innerHTML = '';
        resetCutsAccordionCache();
        otPage = 1;

        const [r, rCuts] = await Promise.all([
            rpc('ops_ot_list', Object.assign(auth(), { p_from: q('ot-from').value || null, p_to: q('ot-to').value || null, p_status: q('ot-status').value || null })),
            rpc('ops_ot_cut_list', auth())
        ]);

        if (!r.ok) {
            rows = [];
            box.innerHTML = '<div class="oc-err">' + esc(r.msg) + '</div>';
            q('ot-kpis').innerHTML = '';
        } else {
            const allRows = Array.isArray(r.data) ? r.data : [];
            // Igual que Transportes: arriba solo las horas extras que aún NO están en ningún corte.
            rows = allRows.filter(x => x && !x.cut_id);
            render();
        }
        if (rCuts.ok && rCuts.data) {
            cutDays = rCuts.data.cut_days || cutDays;
            cutsList = Array.isArray(rCuts.data.cuts) ? rCuts.data.cuts : [];
        }
        renderCutsAccordion();
    };

    function fmtExactDuration(hVal) {
        const num = Number(hVal || 0);
        if (!num || num <= 0) return '0 h';
        const totalMin = Math.round(num * 60);
        const h = Math.floor(totalMin / 60), m = totalMin % 60;
        if (h > 0 && m > 0) return h + ' h ' + m + ' min (' + hrs(num) + ')';
        if (h > 0) return h + (h === 1 ? ' hora' : ' horas');
        return m + ' min (' + hrs(num) + ')';
    }

    function shouldDefaultMeal(x) {
        if (!x) return false;
        if (Number(x.meal_amount) > 0) return true;
        if (['nocturna', 'dominical', 'festiva'].includes(String(x.overtime_type || ''))) return true;
        if (x.end_at) {
            const endHm = hm(x.end_at);
            const cutoff = String(x.work_date || '') < '2025-12-25' ? '21:00' : '19:00';
            if (endHm !== '—' && endHm > cutoff) return true;
        }
        return false;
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

    function renderOvertimeRow(x, cutId) {
        const cls = { Pendiente: 'p', Aprobado: 'a', Rechazado: 'r' };
        const effectiveCutId = cutId || x.cut_id || '';
        const isManual = !x.dedupe_key;
        const detHrs = x.detected_hours != null ? Number(x.detected_hours) : Number(x.hours || 0);
        const curHrs = Number(x.hours || 0);
        const showRefSub = x.status === 'Aprobado' && detHrs > 0 && Math.abs(detHrs - curHrs) >= 0.01;
        const hrsHtml = (x.status === 'Aprobado' ? '<b>' + Math.round(curHrs) + ' h</b>' : hrs(curHrs)) +
            (showRefSub ? '<span class="tr-sub">Ref: ' + hrs(detHrs) + '</span>' : '');
        const horarioTxt = (x.start_at || x.end_at) ? (hm(x.start_at) + ' – ' + hm(x.end_at)) : 'Manual';
        const dblAttr = x.status === 'Aprobado'
            ? ' class="tr-row-manage" title="Doble clic para devolver a evaluación o eliminar" ondblclick="otRowDbl(\'' + esc(x.id) + '\',\'' + esc(effectiveCutId) + '\')"'
            : '';

        return '<tr' + dblAttr + '>' +
            '<td>' + dmy(x.work_date) + '<span class="tr-sub">' + (isManual ? 'Manual' : 'Asistencia') + '</span></td>' +
            '<td><b>' + esc(x.employee_name) + '</b>' + (x.employee_role ? '<span class="tr-sub">' + esc(x.employee_role) + '</span>' : '') + '</td>' +
            '<td>' + esc(x.client_name || '—') + '</td>' +
            '<td><span class="ot-type ' + esc(x.overtime_type) + '">' + esc(TYPES[x.overtime_type] || x.overtime_type) + '</span></td>' +
            '<td>' + horarioTxt + '</td>' +
            '<td class="num">' + hrsHtml + '</td>' +
            '<td class="num">' + money(x.amount) + (x.rate_value ? '<span class="tr-sub" style="font-weight:600">' + money(x.rate_value) + '/h</span>' : '') + '</td>' +
            '<td class="num">' + (Number(x.meal_amount) > 0 ? '<span class="ot-meal-badge">' + money(x.meal_amount) + '</span>' : '—') + '</td>' +
            '<td><span class="tr-st ' + (cls[x.status] || 'a') + '">' + esc(x.status || 'Aprobado') + '</span>' +
                (x.reject_reason ? '<span class="tr-sub">Rechazo: ' + esc(x.reject_reason) + '</span>' : '') +
                (effectiveCutId ? '<span class="tr-sub"><i class="fa-solid fa-lock"></i> En corte</span>' : '') + '</td>' +
            '<td>' + (!effectiveCutId ? ('<div class="tr-act">' +
                (x.status === 'Pendiente' ? '<button type="button" class="ok" onclick="otOpenApprove(\'' + esc(x.id) + '\')">Aprobar</button><button type="button" class="no" onclick="otDecide(\'' + esc(x.id) + '\',\'Rechazado\')">Rechazar</button>' : '') +
                '<button type="button" class="no" style="background:#475569" title="Eliminar registro" onclick="otDelete(\'' + esc(x.id) + '\')"><i class="fa-solid fa-trash"></i></button>' +
                '</div>') : '') + '</td></tr>';
    }

    function render() {
        const f = st => rows.filter(x => x.status === st);
        const sumA = (a, k) => a.reduce((s, x) => s + Number(x[k] || 0), 0);
        const pen = f('Pendiente'), apr = f('Aprobado');
        const aprAmt = sumA(apr, 'amount'), aprMeal = sumA(apr, 'meal_amount');

        q('ot-kpis').innerHTML =
            '<div class="tr-kpi"><span>Pendientes (sin corte)</span><b>' + pen.length + '</b></div>' +
            '<div class="tr-kpi"><span>Horas pendientes (ref.)</span><b>' + hrs(sumA(pen, 'hours')) + '</b></div>' +
            '<div class="tr-kpi"><span>Valor pendiente</span><b>' + money(sumA(pen, 'amount')) + '</b></div>' +
            '<div class="tr-kpi"><span>HH Aprobadas (sin corte)</span><b>' + money(aprAmt) + '</b><span style="text-transform:none;font-weight:700">' + hrs(sumA(apr, 'hours')) + '</span></div>' +
            (aprMeal > 0 ? '<div class="tr-kpi ot-meal-kpi"><span>Alimentación aprobada</span><b>' + money(aprMeal) + '</b></div>' : '') +
            (aprMeal > 0 ? '<div class="tr-kpi ot-grand-kpi"><span>Total a pagar (sin corte)</span><b>' + money(aprAmt + aprMeal) + '</b></div>' : '');

        const header = '<div class="tr-section-bar">' +
            '<div class="tr-section-title"><i class="fa-solid fa-user-clock"></i> Horas extras sin corte <span class="tr-count-pill">' + rows.length + '</span></div>' +
            '<span class="tr-section-hint">Solo se muestran registros pendientes de incluir en un corte.</span>' +
            '</div>';

        if (!rows.length) {
            q('ot-list').innerHTML = header + '<div class="oc-empty">No hay horas extras sin corte con estos filtros. Usa «Detectar horas extras», «Registro manual» o consulta los cortes desplegables de abajo.</div>';
            return;
        }
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        otPage = Math.min(Math.max(1, otPage), totalPages);
        const start = (otPage - 1) * PAGE_SIZE;
        const pageRows = rows.slice(start, start + PAGE_SIZE);

        const tableHtml = '<div class="overflow-x-auto"><table class="tr-table"><thead><tr><th>Fecha</th><th>Empleado</th><th>Cliente</th><th>Tipo</th><th>Horario</th><th style="text-align:right">Horas</th><th style="text-align:right">HH Extra</th><th style="text-align:right">Aliment.</th><th>Estado</th><th></th></tr></thead><tbody>' +
            pageRows.map(x => renderOvertimeRow(x, '')).join('') +
            '</tbody></table></div>';

        const pagerHtml = rows.length > PAGE_SIZE
            ? renderPagerHtml(otPage, rows.length, PAGE_SIZE, 'otGoPage(' + (otPage - 1) + ')', 'otGoPage(' + (otPage + 1) + ')', 'registros sin corte')
            : '';

        q('ot-list').innerHTML = header + tableHtml + pagerHtml;
    }

    window.otGoPage = function (p) {
        const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
        otPage = Math.min(Math.max(1, Number(p) || 1), totalPages);
        render();
        const el = q('ot-list');
        if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    /* ---- Acordeón de Cortes Anteriores (misma experiencia que Transportes) ---- */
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
                ? ' · LH-' + String(c.cons_from).padStart(4, '0') + (c.cons_to !== c.cons_from ? ' a LH-' + String(c.cons_to).padStart(4, '0') : '')
                : '';
            const lbl = esc(dmy(c.period_start)) + ' – ' + esc(dmy(c.period_end));
            const statusClass = c.status === 'pagado' ? 'ok' : 'sch';
            const statusText = c.status === 'pagado' ? 'Pagado' : 'Cerrado';
            const grandTotal = Number(c.grand_total != null ? c.grand_total : (Number(c.total || 0) + Number(c.meal_total || 0)));

            let bodyHtml = '';
            if (isOpen) {
                if (cutLoading[cutId]) {
                    bodyHtml = '<div class="tr-cut-acc-body"><div class="oc-empty">Cargando registros del corte…</div></div>';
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
                            ? '<div class="overflow-x-auto"><table class="tr-table"><thead><tr><th>Fecha</th><th>Empleado</th><th>Cliente</th><th>Tipo</th><th>Horario</th><th style="text-align:right">Horas</th><th style="text-align:right">HH Extra</th><th style="text-align:right">Aliment.</th><th>Estado</th><th></th></tr></thead><tbody>' +
                              slice.map(x => renderOvertimeRow(x, cutId)).join('') + '</tbody></table></div>'
                            : '<div class="oc-empty">Este corte no contiene registros.</div>';
                        const pg = cutRows.length > PAGE_SIZE
                            ? renderPagerHtml(curPage, cutRows.length, PAGE_SIZE,
                                'otCutGoPage(\'' + esc(cutId) + '\',' + (curPage - 1) + ')',
                                'otCutGoPage(\'' + esc(cutId) + '\',' + (curPage + 1) + ')',
                                'registros en este corte')
                            : '';
                        bodyHtml = '<div class="tr-cut-acc-body">' + tbl + pg + '</div>';
                    }
                }
            }

            return '<div class="tr-cut-acc' + (isOpen ? ' is-open' : '') + '">' +
                '<div class="tr-cut-acc-head" role="button" tabindex="0" aria-expanded="' + (isOpen ? 'true' : 'false') + '" onclick="otToggleCut(\'' + esc(cutId) + '\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();otToggleCut(\'' + esc(cutId) + '\');}">' +
                '<div class="tr-cut-acc-left">' +
                '<span class="tr-cut-chev"><i class="fa-solid fa-chevron-right"></i></span>' +
                '<div class="tr-cut-acc-info">' +
                '<div class="tr-cut-acc-title"><span>Corte ' + dmy(c.period_start) + ' → ' + dmy(c.period_end) + '</span>' +
                '<span class="oc-badge ' + statusClass + '">' + statusText + '</span></div>' +
                '<div class="tr-cut-acc-meta">' + c.n + ' registro(s) · ' + hrs(c.hours) + (c.techs ? ' · ' + c.techs + ' técnico(s)' : '') + cons +
                (Number(c.meal_total) > 0 ? ' · Aliment: ' + money(c.meal_total) : '') +
                (c.closed_at ? ' · Cerrado ' + dmy(c.closed_at) : '') +
                (c.status === 'pagado' && c.paid_at ? ' · Pagado ' + dmy(c.paid_at) : '') +
                (c.note ? ' · ' + esc(c.note) : '') + '</div>' +
                '</div></div>' +
                '<div class="tr-cut-acc-right">' +
                '<span class="tr-cut-acc-total">' + money(grandTotal) + '</span>' +
                '<div class="tr-cut-acc-btns" onclick="event.stopPropagation()">' +
                '<button type="button" class="oc-mini" onclick="otCutOpenDetail(\'' + esc(cutId) + '\')"><i class="fa-solid fa-eye"></i> Detalle</button>' +
                '<button type="button" class="oc-mini ot-pdf-btn" onclick="otCutPDF(\'' + esc(cutId) + '\',\'' + lbl + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button>' +
                (c.status === 'cerrado' ? '<button type="button" class="oc-mini" onclick="otCutRevert(\'' + esc(cutId) + '\')">Revertir</button>' : '') +
                '</div></div></div>' +
                bodyHtml +
                '</div>';
        }).join('');

        const moreHtml = cutsList.length > cutsVisibleCount
            ? '<div class="tr-cuts-more"><button type="button" class="tr-pager-btn" onclick="otShowMoreCuts()">Ver más cortes (' + (cutsList.length - cutsVisibleCount) + ' restantes)</button></div>'
            : '';

        host.innerHTML = '<div class="tr-cuts-head-bar">' +
            '<div class="tr-section-title"><i class="fa-solid fa-layer-group"></i> Cortes anteriores <span class="tr-count-pill">' + cutsList.length + '</span></div>' +
            '<span class="tr-section-hint">Toca un corte para desplegar y consultar sus horas extras.</span>' +
            '</div>' +
            '<div class="tr-cuts-acc-list">' + itemsHtml + '</div>' +
            moreHtml;
    }

    window.otToggleCut = async function (cutId) {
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
                const r = await rpc('ops_ot_cut_detail', Object.assign(auth(), { p_cut_id: id }));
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

    window.otCutGoPage = function (cutId, p) {
        const id = String(cutId);
        const cached = cutDetailsCache[id];
        const total = cached && Array.isArray(cached.rows) ? cached.rows.length : 0;
        const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        cutPages[id] = Math.min(Math.max(1, Number(p) || 1), totalPages);
        renderCutsAccordion();
    };

    window.otShowMoreCuts = function () {
        cutsVisibleCount += CUTS_INITIAL_SHOW;
        renderCutsAccordion();
    };

    window.otRowDbl = function (id, cutId) {
        let x = rows.find(r => String(r.id) === String(id));
        let resolvedCutId = x ? x.cut_id : (cutId || null);
        if (!x && cutId && cutDetailsCache[String(cutId)] && Array.isArray(cutDetailsCache[String(cutId)].rows)) {
            x = cutDetailsCache[String(cutId)].rows.find(r => String(r.id) === String(id));
            resolvedCutId = cutId;
        }
        if (!x || x.status !== 'Aprobado') return;
        if (typeof window.opsRecordManageOpen === 'function') {
            window.opsRecordManageOpen('overtime', x.id, x.employee_name + ' · ' + dmy(x.work_date) + (x.client_name ? ' · ' + x.client_name : '') + ' · ' + (TYPES[x.overtime_type] || x.overtime_type), resolvedCutId);
        }
    };

    /* ---- Ventana de Aprobación con horas enteras lógicas + check de alimentación ---- */
    window.otOpenApprove = function (id) {
        if (busy) return;
        const x = rows.find(r => String(r.id) === String(id));
        if (!x) return showToast('No se encontró el registro.', 'error');
        if (x.status !== 'Pendiente') return showToast('Este registro ya fue gestionado.', 'error');
        approveTarget = x;

        const refNum = Math.max(0, Number(x.detected_hours != null ? x.detected_hours : x.hours) || 0);
        const suggested = Math.min(24, Math.max(1, Math.round(refNum)));
        const isWhole = refNum >= 1 && Math.abs(refNum - Math.round(refNum)) < 0.01;
        const minOpt = isWhole
            ? Math.max(1, Math.round(refNum) - 1)
            : Math.max(1, Math.floor(refNum));
        const maxOpt = Math.min(24, Math.max(minOpt + 1, (isWhole ? Math.round(refNum) : Math.ceil(refNum)) + 1));
        let opts = '';
        for (let i = minOpt; i <= maxOpt; i++) {
            opts += '<option value="' + i + '"' + (i === suggested ? ' selected' : '') + '>' + i + (i === 1 ? ' hora' : ' horas') + '</option>';
        }
        q('otapp-id').value = x.id;
        q('otapp-hours').innerHTML = opts;
        q('otapp-ref-hrs').textContent = hrs(refNum);
        q('otapp-ref-sub').textContent = fmtExactDuration(refNum) + (x.start_at || x.end_at ? ' · ' + hm(x.start_at) + ' – ' + hm(x.end_at) : ' · Registro manual');

        const mealCfg = Number(x.configured_meal_amount != null ? x.configured_meal_amount : x.meal_amount) || 0;
        const defaultMeal = mealCfg > 0 ? shouldDefaultMeal(x) : false;
        q('otapp-meal').checked = defaultMeal;
        q('otapp-meal-val').textContent = mealCfg > 0 ? '+ ' + money(mealCfg) : '$ 0 (no configurado)';
        q('otapp-meal-hint').textContent = mealCfg > 0
            ? 'Valor unitario configurado en Jornada y corte: ' + money(mealCfg) + '.'
            : 'Actualmente el valor de alimentación está en $ 0 en Configuración → Jornada y corte.';

        q('otapp-meta').innerHTML =
            '<div><b>' + esc(x.employee_name) + '</b>' + (x.employee_role ? ' <span style="opacity:.7">(' + esc(x.employee_role) + ')</span>' : '') + '</div>' +
            (x.client_name ? '<div style="margin-top:2px;font-weight:700;color:var(--text,#0f172a)"><i class="fa-solid fa-building" style="opacity:.6;margin-right:4px"></i> ' + esc(x.client_name) + '</div>' : '') +
            '<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:8px;align-items:center">' +
            '<span><i class="fa-regular fa-calendar"></i> ' + dmy(x.work_date) + '</span>' +
            '<span class="ot-type ' + esc(x.overtime_type) + '">' + esc(TYPES[x.overtime_type] || x.overtime_type) + '</span>' +
            '<span>Tarifa: <b>' + money(x.rate_value) + '/h</b></span>' +
            '</div>';

        otUpdateApprovePreview();
        q('ot-approve-modal').classList.remove('hidden');
    };

    window.otCloseApprove = function () {
        if (busy) return;
        approveTarget = null;
        const m = q('ot-approve-modal');
        if (m) m.classList.add('hidden');
    };

    window.otUpdateApprovePreview = function () {
        const x = approveTarget;
        if (!x) return;
        const selHrs = Math.max(1, parseInt(q('otapp-hours').value, 10) || 1);
        const rate = Number(x.rate_value || 0);
        const hhTotal = Math.round(selHrs * rate);
        const mealCfg = Number(x.configured_meal_amount != null ? x.configured_meal_amount : x.meal_amount) || 0;
        const withMeal = !!q('otapp-meal').checked;
        const mealVal = withMeal ? mealCfg : 0;
        const grand = hhTotal + mealVal;

        q('otapp-summary').innerHTML =
            '<div class="ot-app-sum-line"><span>Horas extras para nómina (' + selHrs + ' h × ' + money(rate) + ')</span><b>' + money(hhTotal) + '</b></div>' +
            '<div class="ot-app-sum-line"><span>Auxilio de alimentación (' + (withMeal ? 'Sí' : 'No') + ')</span><b>' + money(mealVal) + '</b></div>' +
            '<div class="ot-app-sum-line total"><span>Total aprobado del registro</span><span>' + money(grand) + '</span></div>';
    };

    window.otConfirmApprove = async function () {
        if (busy || !approveTarget) return;
        const id = approveTarget.id;
        const approvedHours = parseInt(q('otapp-hours').value, 10);
        const includeMeal = !!q('otapp-meal').checked;
        if (!approvedHours || approvedHours < 1) return showToast('Selecciona una cantidad válida de horas.', 'error');

        busy = true;
        const btn = q('otapp-submit');
        if (btn) btn.disabled = true;
        try {
            const r = await rpc('ops_ot_decide', Object.assign(auth(), {
                p_id: id,
                p_decision: 'Aprobado',
                p_reason: null,
                p_approved_hours: approvedHours,
                p_include_meal: includeMeal
            }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') {
                registrarAuditoria('UPDATE', 'hvac_overtime', 'Aprobada hora extra ' + id + ' (' + approvedHours + 'h, alim=' + (includeMeal ? 'sí' : 'no') + ')');
            }
            approveTarget = null;
            q('ot-approve-modal').classList.add('hidden');
            showToast('Hora extra aprobada (' + approvedHours + (approvedHours === 1 ? ' hora' : ' horas') + (includeMeal ? ' + alimentación' : '') + ').');
        } finally {
            busy = false;
            if (btn) btn.disabled = false;
        }
        otLoad();
    };

    window.otDecide = async function (id, decision) {
        if (busy) return;
        if (decision === 'Aprobado') {
            window.otOpenApprove(id);
            return;
        }
        let reason = null;
        if (decision === 'Rechazado') {
            reason = prompt('Motivo del rechazo:');
            if (reason === null) return;
            if (!reason.trim()) return showToast('Indica el motivo del rechazo.', 'error');
        }
        busy = true;
        try {
            const r = await rpc('ops_ot_decide', Object.assign(auth(), { p_id: id, p_decision: decision, p_reason: reason }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('UPDATE', 'hvac_overtime', decision + ' hora extra ' + id);
            showToast('Hora extra rechazada.');
        } finally { busy = false; }
        otLoad();
    };

    /* ---- Registro manual de horas extras (con selector de Cliente / Sede) ---- */
    window.otOpenNew = function () {
        if (!isAdmin()) return showToast('Solo el administrador puede registrar horas extras.', 'error');
        const users = (systemUsers || []).filter(u => u && u.name && u.role !== 'ADMIN' && (typeof isUserActive !== 'function' || isUserActive(u))).sort((a, b) => a.name.localeCompare(b.name, 'es'));
        q('otnew-emp').innerHTML = '<option value="">Selecciona un técnico…</option>' + users.map(u => '<option value="' + esc(u.id) + '">' + esc(u.name) + '</option>').join('');
        const cli = [...new Map((clientsCatalog || []).filter(c => c && c.name).map(c => [String(c.id), c.name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'));
        if (q('otnew-cli')) {
            q('otnew-cli').innerHTML = '<option value="">— Selecciona cliente / sede —</option>' + cli.map(c => '<option value="' + esc(c[0]) + '">' + esc(c[1]) + '</option>').join('');
        }
        q('otnew-date').value = iso(new Date());
        q('otnew-date').max = iso(new Date());
        q('otnew-type').value = 'diurna';
        q('otnew-hours').value = '1';
        q('otnew-meal').checked = false;
        q('ot-manual-modal').classList.remove('hidden');
    };

    window.otCloseNew = function () {
        if (busy) return;
        const m = q('ot-manual-modal');
        if (m) m.classList.add('hidden');
    };

    window.otSaveNew = async function () {
        if (busy) return;
        const u = (systemUsers || []).find(x => String(x.id) === q('otnew-emp').value && (typeof isUserActive !== 'function' || isUserActive(x)));
        if (!u) return showToast('Selecciona un técnico activo.', 'error');
        const workDate = q('otnew-date').value;
        if (!workDate) return showToast('Indica la fecha.', 'error');
        const otType = q('otnew-type').value;
        const hoursInt = parseInt(q('otnew-hours').value, 10) || 1;
        const includeMeal = !!q('otnew-meal').checked;
        const cliSel = q('otnew-cli');
        const clientId = cliSel ? cliSel.value : '';
        const clientName = (cliSel && cliSel.value && cliSel.selectedIndex >= 0) ? cliSel.options[cliSel.selectedIndex].text : '';

        busy = true;
        try {
            const r = await rpc('ops_ot_add_manual', Object.assign(auth(), {
                p_employee_id: String(u.id),
                p_employee_name: u.name,
                p_employee_role: u.cargo || u.position || u.jobTitle || u.role || '',
                p_work_date: workDate,
                p_overtime_type: otType,
                p_hours: hoursInt,
                p_include_meal: includeMeal,
                p_client_id: clientId || null,
                p_client_name: clientName || null
            }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'hvac_overtime', 'Registro manual HH extra de ' + u.name + ' (' + hoursInt + 'h)');
            showToast('Hora extra manual registrada. Queda pendiente de aprobación.');
            otCloseNew();
        } finally { busy = false; }
        if (q('ot-status') && q('ot-status').value !== 'Pendiente' && q('ot-status').value !== '') q('ot-status').value = '';
        otLoad();
    };

    window.otDelete = async function (id) {
        if (busy) return;
        const x = rows.find(r => String(r.id) === String(id));
        if (x && x.cut_id) return showToast('Este registro pertenece a un corte cerrado. Revierte el corte primero.', 'error');
        const label = x ? (x.employee_name + ' · ' + dmy(x.work_date) + ' · ' + (TYPES[x.overtime_type] || x.overtime_type)) : id;
        if (!confirm('¿Eliminar permanentemente este registro de hora extra?\n\n' + label)) return;
        busy = true;
        try {
            const r = await rpc('ops_ot_delete', Object.assign(auth(), { p_id: id }));
            if (!r.ok) return showToast(r.msg || 'No se pudo eliminar el registro.', 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('DELETE', 'hvac_overtime', 'Eliminada hora extra ' + id);
            showToast('Registro de hora extra eliminado.');
        } finally { busy = false; }
        otLoad();
    };

    /* ---- Detección en dos pasos (con cliente y opción fuera de rango GPS) ---- */
    let otPreviewData = null, otIncludeOor = false;
    window.otToggleOor = function (on) { otIncludeOor = !!on; window.otDetect(); };

    window.otDetect = async function () {
        if (busy) return;
        if (!isAdmin()) return showToast('Solo el administrador puede detectar horas extras.', 'error');
        const f = q('ot-from').value, t = q('ot-to').value;
        if (!f || !t) return showToast('Indica el rango de fechas.', 'error');
        if (t < f) return showToast('La fecha final no puede ser anterior a la inicial.', 'error');
        if ((new Date(t) - new Date(f)) / 864e5 > 92) return showToast('Máximo 92 días por detección.', 'error');
        const btn = q('ot-detect-btn'); busy = true; if (btn) btn.disabled = true;

        const prevModal = q('ot-preview-modal'), prevBody = q('ot-preview-body');
        if (prevModal && prevBody) {
            prevBody.innerHTML = '<div class="oc-empty">Analizando marcaciones de asistencia (L–V 4:30 p.m. · Sábados 12:30 p.m. · Domingos y festivos)…</div>';
            prevModal.classList.remove('hidden');
        }
        try {
            const r = await rpc('ops_ot_preview', Object.assign(auth(), {
                p_from: f, p_to: t, p_include_out_of_range: otIncludeOor
            }));
            if (!r.ok) {
                otPreviewData = null;
                if (prevBody) prevBody.innerHTML = '<div class="oc-err">' + esc(r.msg || 'No se pudo revisar la asistencia.') + '</div>';
                else showToast(r.msg || 'No se pudo detectar.', 'error');
                return;
            }
            otPreviewData = r.data || null;
            otPreviewRender(otPreviewData);
        } finally { busy = false; if (btn) btn.disabled = false; }
    };

    function otPreviewRender(d) {
        const prevBody = q('ot-preview-body');
        if (!d || !prevBody) return;
        const items = Array.isArray(d.items) ? d.items : [];
        const nf = n => _fmtN(Number(n || 0));
        const toBring = Number(d.new || 0) + Number(d.updated || 0);
        const kpi = (label, value) => '<div class="tr-kpi"><span>' + label + '</span><b>' + nf(value) + '</b></div>';

        let h = '<div class="tr-preview-intro">Se revisaron las entradas y salidas de asistencia con horario Lunes–Viernes (4:30 p.m.), Sábados (12:30 p.m.), Domingos y Festivos.</div>';
        h += '<div class="tr-kpis tr-preview-kpis">' +
            kpi('Jornadas con HH extra', d.found) +
            kpi('Nuevas / por actualizar', toBring) +
            kpi('Ya registradas', d.existing) +
            kpi('Fuera de rango GPS', d.out_of_range) +
            kpi('Sin tarifa salarial', d.no_rate) + '</div>';

        if (Number(d.out_of_range) > 0) {
            h += '<label class="oc-hint" style="display:flex;gap:8px;align-items:flex-start;cursor:pointer;margin-bottom:8px"><input type="checkbox" ' + (otIncludeOor ? 'checked ' : '') + 'onchange="otToggleOor(this.checked)" style="margin-top:3px"><span><b>Incluir también marcaciones fuera de rango GPS</b> (' + nf(d.out_of_range) + '). Entrarán como Pendientes para que las revises antes de aprobar.</span></label>';
        }

        if (items.length) {
            h += '<div class="tr-preview-list">' + items.map(x => {
                const missingRate = x.status === 'sin_tarifa', outOfRange = x.status === 'fuera_rango', isUpd = x.status === 'actualizar', newOor = x.status === 'nuevo_fuera_rango';
                const badge = outOfRange
                    ? '<span class="oc-badge off">Fuera de rango GPS</span>'
                    : missingRate
                        ? '<span class="oc-badge off">Sin salario en Horas extra</span>'
                        : '<b>' + money(x.amount) + '</b><span class="oc-badge ' + (isUpd ? 'sch' : 'ok') + '">' + (isUpd ? 'Recalcular pendiente' : (newOor ? 'Nueva · fuera de rango' : 'Nueva')) + '</span>';
                return '<div class="oc-row"><div class="l"><b>' + esc(x.employee_name || 'Técnico') + ' · ' + dmy(x.date) + '</b>' +
                    (x.client_name ? '<span>Cliente: <b>' + esc(x.client_name) + '</b></span>' : '') +
                    '<span><span class="ot-type ' + esc(x.type) + '">' + esc(TYPES[x.type] || x.type) + '</span> · ' + esc(x.start_time || '—') + ' a ' + esc(x.end_time || '—') + ' · Ref: <b>' + hrs(x.hours) + '</b></span>' +
                    '</div><div class="tr-preview-item-right">' + badge + '</div></div>';
            }).join('') + '</div>';
        } else {
            h += '<div class="oc-empty">No hay horas extras nuevas ni pendientes por recalcular en este rango de fechas.</div>';
        }

        if (Number(d.no_rate) > 0) h += '<div class="oc-hint" style="color:#b45309;font-weight:700">Los técnicos marcados "Sin salario en Horas extra" aún no tienen salario configurado en Configuración → Horas extra. Configúralo para poder traerlos.</div>';
        h += '<div class="tr-preview-actions"><button type="button" class="mx-btn mx-btn-sec" onclick="otPreviewClose()">Cerrar</button>' +
            '<button type="button" id="ot-preview-import" class="mx-btn mx-btn-pri" onclick="otImportDetected()"' + (toBring > 0 ? '' : ' disabled') + '><i class="fa-solid fa-download"></i> Traer horas extras (' + nf(toBring) + ')</button></div>';
        prevBody.innerHTML = h;
    }

    window.otPreviewClose = function () {
        const m = q('ot-preview-modal');
        if (m) m.classList.add('hidden');
        otPreviewData = null;
        otIncludeOor = false;
    };

    window.otImportDetected = async function () {
        if (busy || !otPreviewData) return;
        const rg = otPreviewData.range || {};
        const fromDate = rg.from || q('ot-from').value;
        const toDate = rg.to || q('ot-to').value;
        const toBring = Number(otPreviewData.new || 0) + Number(otPreviewData.updated || 0);
        if (!toBring) return showToast('No hay horas extras nuevas o actualizables con tarifa para traer.', 'error');
        busy = true;
        const btn = q('ot-preview-import'); if (btn) btn.disabled = true;
        let importedOk = false;
        try {
            const r = await rpc('ops_ot_detect', Object.assign(auth(), {
                p_from: fromDate, p_to: toDate, p_include_out_of_range: otIncludeOor
            }));
            if (!r.ok) return showToast(r.msg || 'No se pudieron importar las horas extras.', 'error');
            const d = r.data || {};
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'hvac_overtime', 'Detección horas extras ' + fromDate + ' a ' + toDate + ': ' + (d.created || 0) + ' nuevas, ' + (d.updated || 0) + ' actualizadas');
            showToast((d.created || 0) + ' nueva(s) importada(s)' + (d.updated ? ' · ' + d.updated + ' pendiente(s) recalculada(s)' : '') + '.');
            q('ot-from').value = fromDate;
            q('ot-to').value = toDate;
            if (q('ot-status') && q('ot-status').value !== 'Pendiente') q('ot-status').value = '';
            const m = q('ot-preview-modal'); if (m) m.classList.add('hidden');
            otPreviewData = null;
            otIncludeOor = false;
            importedOk = true;
        } finally { busy = false; if (btn) btn.disabled = false; }
        if (importedOk) await otLoad();
    };

    /* ================================================================
       Cortes de periodo de Horas Extras (mismas reglas que Transportes)
    ================================================================ */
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
        return [q('ot-from').value, q('ot-to').value];
    }

    window.otOpenCuts = async function () {
        if (!isAdmin()) return showToast('Solo el administrador puede gestionar cortes.', 'error');
        q('otcut-modal').classList.remove('hidden');
        q('otcut-note').value = '';
        await cutsLoad(true);
    };
    window.otCloseCuts = function () { q('otcut-modal').classList.add('hidden'); };

    async function cutsLoad(setDates) {
        const box = q('otcut-list'); box.innerHTML = '<div class="oc-empty">Cargando…</div>';
        const r = await rpc('ops_ot_cut_list', auth());
        if (!r.ok) { box.innerHTML = '<div class="oc-err">' + esc(r.msg) + '</div>'; return; }
        const d = r.data || {}; cutDays = d.cut_days || cutDays;
        const cuts = d.cuts || [];
        if (setDates) { const p = suggestPeriod(cuts); q('otcut-from').value = p[0]; q('otcut-to').value = p[1]; }
        box.innerHTML = cuts.length ? cuts.map(c => {
            const hasMeal = Number(c.meal_total) > 0;
            const cons = (c.cons_from != null && c.cons_to != null) ? ' · LH-' + String(c.cons_from).padStart(4, '0') + (c.cons_to !== c.cons_from ? ' a LH-' + String(c.cons_to).padStart(4, '0') : '') : '';
            const lbl = esc(dmy(c.period_start)) + ' – ' + esc(dmy(c.period_end));
            const grand = c.grand_total != null ? c.grand_total : (Number(c.total || 0) + Number(c.meal_total || 0));
            return '<div class="oc-row ot-cut-row" data-cutid="' + esc(c.id) + '" title="Doble clic para ver el detalle" style="cursor:pointer"><div class="l">' +
                '<b>' + dmy(c.period_start) + ' → ' + dmy(c.period_end) + ' · ' + money(grand) + '</b>' +
                '<span>' + c.n + ' registro(s) · ' + hrs(c.hours) + (c.techs ? ' · ' + c.techs + ' técnico(s)' : '') + cons + (hasMeal ? ' · Aliment: ' + money(c.meal_total) : '') + '</span>' +
                '<span>Cerrado ' + dmy(c.closed_at) + (c.status === 'pagado' && c.paid_at ? ' · Pagado ' + dmy(c.paid_at) : '') + (c.note ? ' · ' + esc(c.note) : '') + '</span></div>' +
                '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
                '<span class="oc-badge ' + (c.status === 'pagado' ? 'ok' : 'sch') + '">' + (c.status === 'pagado' ? 'Pagado' : 'Cerrado') + '</span>' +
                '<button type="button" class="oc-mini" onclick="otCutOpenDetail(\'' + esc(c.id) + '\')"><i class="fa-solid fa-eye"></i> Detalle</button>' +
                '<button type="button" class="oc-mini ot-pdf-btn" onclick="otCutPDF(\'' + esc(c.id) + '\',\'' + lbl + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button>' +
                (c.status === 'cerrado' ? '<button type="button" class="oc-mini" onclick="otCutRevert(\'' + esc(c.id) + '\')">Revertir</button>' : '') +
                '</div></div>';
        }).join('') : '<div class="oc-empty">Aún no hay cortes de horas extras.</div>';
        otCutPreview();
    }

    window.otCutPreview = async function () {
        const f = q('otcut-from').value, t = q('otcut-to').value, box = q('otcut-prev'), btn = q('otcut-btn');
        btn.disabled = true;
        if (!f || !t || t < f) { box.innerHTML = '<span class="tr-warn">Revisa las fechas del periodo.</span>'; return; }
        box.textContent = 'Calculando…';
        const r = await rpc('ops_ot_cut_preview', Object.assign(auth(), { p_from: f, p_to: t }));
        if (f !== q('otcut-from').value || t !== q('otcut-to').value) return;
        if (!r.ok) { box.innerHTML = '<span class="tr-warn">' + esc(r.msg) + '</span>'; return; }
        const d = r.data || {}, meal = Number(d.meal_total || 0), grand = Number(d.grand_total || 0);
        let h = 'Entran al corte: <b>' + d.approved_n + '</b> aprobado(s), <b>' + hrs(d.approved_hours) + '</b>.<br>' +
            'HH extras: <b>' + money(d.approved_total) + '</b>' +
            (meal > 0 ? ' + Alimentación: <b>' + money(meal) + '</b> = <b class="ot-grand">' + money(grand) + '</b>' : '') + '.';
        if (d.pending_n > 0) h += '<br><span class="tr-warn">Hay ' + d.pending_n + ' pendiente(s) (' + money(d.pending_total) + ') que NO entrarán. Apruébalos o recházalos antes de cortar.</span>';
        if (d.overlap) h += '<br><span class="tr-warn">Se cruza con el corte del ' + dmy(d.overlap.from) + ' al ' + dmy(d.overlap.to) + '.</span>';
        else if (d.approved_n > 0) btn.disabled = false;
        if (!d.approved_n && !d.overlap) h += '<br><span class="tr-warn">No hay aprobados para cortar en este periodo.</span>';
        box.innerHTML = h;
    };

    window.otCutCreate = async function () {
        if (busy) return;
        const f = q('otcut-from').value, t = q('otcut-to').value;
        if (!f || !t || t < f) return showToast('Revisa las fechas del periodo.', 'error');
        if (!confirm('¿Cerrar el corte del ' + dmy(f) + ' al ' + dmy(t) + '?\nLas horas extras aprobadas quedarán bloqueadas. Podrás revertirlo mientras no esté pagado.')) return;
        busy = true; const btn = q('otcut-btn'); btn.disabled = true;
        try {
            const r = await rpc('ops_ot_cut_create', Object.assign(auth(), { p_from: f, p_to: t, p_note: q('otcut-note').value.trim() || null }));
            if (!r.ok) return showToast(r.msg, 'error');
            const d = r.data || {}, meal = Number(d.meal_total || 0);
            if (typeof registrarAuditoria === 'function') registrarAuditoria('CREATE', 'operational_cuts', 'Corte horas extras ' + f + ' a ' + t + ': ' + d.count + ' registros');
            showToast('Corte cerrado: ' + d.count + ' registro(s) · HH: ' + money(d.total) +
                (meal > 0 ? ' · Aliment: ' + money(meal) + ' · Total: ' + money(d.grand_total) : '') + '.' +
                (d.pending_left ? ' Quedaron ' + d.pending_left + ' pendiente(s) fuera.' : ''));
            q('otcut-note').value = '';
            try { if (d.id) await rpc('ops_ot_cut_detail', Object.assign(auth(), { p_cut_id: d.id })); } catch (_) {} // fija consecutivos LH desde el cierre
        } finally { busy = false; }
        await cutsLoad(true); otLoad();
    };

    window.otCutRevert = async function (id) {
        if (busy) return;
        if (!confirm('¿Revertir este corte?\nLas horas extras quedarán libres (aprobadas, sin corte) y podrás volver a cortar.')) return;
        busy = true;
        try {
            const r = await rpc('ops_ot_cut_revert', Object.assign(auth(), { p_id: id }));
            if (!r.ok) return showToast(r.msg, 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('UPDATE', 'operational_cuts', 'Corte horas extras revertido ' + id + ': ' + ((r.data || {}).released || 0) + ' liberados');
            showToast('Corte revertido: ' + ((r.data || {}).released || 0) + ' registro(s) liberados.');
        } finally { busy = false; }
        await cutsLoad(true); otLoad();
    };

    /* ================================================================
       4B · PDF oficial de legalización de horas extras (mismas reglas que Transportes)
       - Papel Carta (Letter), membrete oficial superior e inferior
       - Una legalización independiente por técnico con consecutivo LH-0001
       - Numeración de páginas reiniciada por técnico y espacio de firma
    ================================================================ */
    function loadJsPDF() {
        return new Promise((resolve, reject) => {
            if (window.jspdf && window.jspdf.jsPDF) return resolve(window.jspdf.jsPDF);
            if (document.getElementById('jspdf-cdn')) {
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
    const docNoDe = n => 'LH-' + String(n || 0).padStart(4, '0');
    const userName = id => { const u = (typeof systemUsers !== 'undefined' ? systemUsers : []).find(x => String(x.id) === String(id)); return u && u.name ? u.name : (id || '-'); };
    const dtime = s => { try { return s ? new Date(s).toLocaleString('es-CO') : '-'; } catch (_) { return '-'; } };

    async function otCutFetch(cutId) {
        const r = await rpc('ops_ot_cut_detail', Object.assign(auth(), { p_cut_id: cutId }));
        if (!r.ok) return { err: r.msg || 'Error al obtener detalle del corte.' };
        const d = r.data || {};
        const consec = new Map((d.legalizations || []).map(l => [String(l.employee_id), Number(l.consecutive)]));
        const groups = new Map();
        (d.rows || []).forEach(f => {
            const key = String(f.employee_id || f.employee_name || '-');
            if (!groups.has(key)) {
                groups.set(key, {
                    key,
                    id: String(f.employee_id || ''),
                    name: f.employee_name || '-',
                    role: f.employee_role || '',
                    rows: [],
                    consecutive: consec.get(String(f.employee_id)) || 0
                });
            }
            groups.get(key).rows.push(f);
        });
        let techs = [...groups.values()].sort((x, y2) => (x.consecutive - y2.consecutive) || x.name.localeCompare(y2.name, 'es'));
        // Respaldo de numeración secuencial si un corte antiguo aún no devolvió consecutivos
        techs.forEach((tc, idx) => { if (!tc.consecutive) tc.consecutive = idx + 1; });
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

    window.otCutPDF = async function (cutId, label, onlyEmployeeId) {
        if (busy) return;
        busy = true;
        showToast('Generando PDF…');
        try {
            let JsPDF;
            try { JsPDF = await loadJsPDF(); }
            catch (e) { return showToast(e.message, 'error'); }

            let letterhead;
            try {
                if (typeof afcLoadCajaReceiptLetterhead !== 'function') throw new Error('No se pudo cargar el membrete oficial. Recarga la página.');
                letterhead = await afcLoadCajaReceiptLetterhead();
            } catch (e) { return showToast(e && e.message ? e.message : 'No se pudo cargar el encabezado y pie de página.', 'error'); }

            await ensureClientsLoadedForPdf();

            const res = await otCutFetch(cutId);
            if (res.err) return showToast(res.err, 'error');
            const cut = res.cut;
            let techs = res.techs;
            if (!techs.length) return showToast('Este corte no tiene registros de horas extras.', 'error');
            if (onlyEmployeeId) techs = techs.filter(x => x.id === String(onlyEmployeeId) || x.key === String(onlyEmployeeId));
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
            const hrsPdf = n => _fmtN(Math.round(Number(n || 0) * 100) / 100) + ' h';

            const PROFILES = [
                { titleH: 15.5, infoFs: 9, infoLh: 4.2, infoPad: 9,   gap: 5.5, secH: 6.4, thH: 6.0, tdFs: 7.4, tdLh: 3.6, tdPad: 3.4, sigGap: 20, sigH: 11 },
                { titleH: 13.0, infoFs: 8.5, infoLh: 3.8, infoPad: 7.5, gap: 4.0, secH: 5.8, thH: 5.4, tdFs: 7.1, tdLh: 3.3, tdPad: 2.3, sigGap: 14, sigH: 10 },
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
                    if (cols[ci].check) return [''];
                    const isBold = !!cols[ci].bold || (ci === cols.length - 1 && !cols[ci].check);
                    doc.setFont('helvetica', isBold ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs);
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

            const drawVectorCheck = (cx, cy) => {
                doc.setDrawColor(5, 150, 105);
                doc.setLineWidth(0.55);
                doc.line(cx - 1.5, cy + 0.1, cx - 0.35, cy + 1.25);
                doc.line(cx - 0.35, cy + 1.25, cx + 1.75, cy - 1.15);
            };

            const detailCols = [
                { h: 'Fecha',    w: 23 },
                { h: 'Cliente',  w: 63 },
                { h: 'C. Costo', w: 24, center: true },
                { h: 'Tipo',     w: 22 },
                { h: 'Horario',  w: 23, center: true },
                { h: 'Horas',    w: 15, right: true, bold: true },
                { h: 'Aliment.', w: CW - 170, center: true, check: true }
            ];
            const sumCols = [{ h: 'Concepto', w: CW - 50 }, { h: 'Cantidad', w: 50, right: true }];

            techs.forEach((tech, ti) => {
                if (ti === 0) decorate(); else newPage();
                techFirstPage = doc.getNumberOfPages();

                const totHours = tech.rows.reduce((s, x) => s + (Number(x.hours) || 0), 0);
                const mealCount = tech.rows.filter(x => Number(x.meal_amount) > 0).length;
                const docNo = docNoDe(tech.consecutive);

                const info = [
                    ['Técnico', tech.name],
                    ['Cargo', cargoDe(tech.role)],
                    ['Periodo del corte', dmyPdf(cut.period_start) + ' al ' + dmyPdf(cut.period_end)],
                    ['Mes', mesesDe(tech.rows)],
                    ['Horas aprobadas', hrsPdf(totHours) + ' (' + tech.rows.length + ' reg.)'],
                    ['Auxilios de alimentación', mealCount > 0 ? String(mealCount) : '0']
                ];
                const detailRows = tech.rows.map(x => {
                    const horario = (x.start_at || x.end_at) ? (hm(x.start_at) + '-' + hm(x.end_at)) : 'Manual';
                    return [
                        dmyPdf(x.work_date),
                        x.client_name || '-',
                        resolveCostCenterNumber(x.client_id, x.client_name),
                        TYPES[x.overtime_type] || x.overtime_type || '-',
                        horario,
                        hrsPdf(x.hours),
                        Number(x.meal_amount) > 0
                    ];
                });

                const byType = { diurna: 0, nocturna: 0, dominical: 0, festiva: 0 };
                tech.rows.forEach(x => {
                    const k = String(x.overtime_type || '').toLowerCase();
                    if (Object.prototype.hasOwnProperty.call(byType, k)) byType[k] += Number(x.hours) || 0;
                });
                const summaryRows = [['Registros contabilizados', String(tech.rows.length)]];
                [['diurna', 'Horas extras diurnas'], ['nocturna', 'Horas extras nocturnas'], ['dominical', 'Horas extras dominicales'], ['festiva', 'Horas extras festivas']].forEach(([k, lbl]) => {
                    if (byType[k] > 0) summaryRows.push([lbl, hrsPdf(byType[k])]);
                });
                summaryRows.push(['Total horas extras aprobadas', hrsPdf(totHours)]);
                summaryRows.push(['Auxilios de alimentación aprobados', String(mealCount)]);

                /* Selección inteligente de densidad */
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
                            if (cols[ci].check) return [''];
                            const isBold = !!cols[ci].bold || (ci === cols.length - 1 && !cols[ci].check);
                            doc.setFont('helvetica', isBold ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs);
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
                            if (cols[ci].check) {
                                if (row[ci] === true) {
                                    drawVectorCheck(x + cols[ci].w / 2, y + rowH / 2 - 0.2);
                                } else {
                                    doc.setFont('helvetica', 'normal'); doc.setFontSize(pf.tdFs); doc.setTextColor(148, 163, 184);
                                    doc.text('-', x + cols[ci].w / 2, textY, { align: 'center' });
                                }
                                x += cols[ci].w;
                                return;
                            }
                            const isBold = !!cols[ci].bold || (ci === cols.length - 1 && !cols[ci].check);
                            doc.setFont('helvetica', isBold ? 'bold' : 'normal'); doc.setFontSize(pf.tdFs); doc.setTextColor(30, 41, 59);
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
                doc.text('LEGALIZACIÓN DE HORAS EXTRAS', PW / 2, y + 4.5, { align: 'center' });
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

                /* Regla anti-huérfanas para 2+ páginas */
                const sumBlockH = pf.gap + pf.secH + pf.thH + measureRowsH(sumCols, summaryRows, pf).reduce((a, b) => a + b, 0) + pf.sigGap + pf.sigH;
                let forceBreakIdx = null;
                if (!fitsOnePage && detailRows.length > 4) {
                    const rowHeights = measureRowsH(detailCols, detailRows, pf);
                    const tableEndY = y + pf.secH + pf.thH + rowHeights.reduce((a, b) => a + b, 0);
                    if (tableEndY <= BOTTOM && (tableEndY + sumBlockH > BOTTOM)) {
                        forceBreakIdx = Math.max(1, detailRows.length - 3);
                    }
                }

                sectionTitle('Detalle de horas extras');
                drawTable(detailCols, detailRows, forceBreakIdx);

                if (!fitsOnePage && (y + sumBlockH > BOTTOM)) newPage();
                else y += pf.gap;

                sectionTitle('Consolidado contabilizado');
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

            /* Numeración independiente por técnico */
            pageRanges.forEach(([from, to]) => {
                for (let p = from; p <= to; p++) {
                    doc.setPage(p);
                    doc.setFont('helvetica', 'normal'); doc.setFontSize(7); doc.setTextColor(100, 116, 139);
                    doc.text('Página ' + (p - from + 1) + ' de ' + (to - from + 1), PW - M, FOOT_Y - 2, { align: 'right' });
                }
            });

            const fname = 'Legalizacion_Horas_Extras_' + (onlyEmployeeId ? docNoDe(techs[0].consecutive) + '_' : '') + String(cut.period_start || '').replace(/-/g, '') + '_' + String(cut.period_end || '').replace(/-/g, '') + '.pdf';
            doc.save(fname);
            showToast('PDF descargado: ' + fname + ' (' + techs.length + ' legalización(es))');
        } catch (e) {
            showToast('Error al generar PDF: ' + (e.message || e), 'error');
        } finally { busy = false; }
    };

    /* ================================================================
       Ventana de Detalle del corte (doble clic / botón Detalle) + Marcar como pagado
       (Idéntica a Transportes, con descarga global o PDF individual por técnico)
    ================================================================ */
    function ensureDetailModal() {
        let m = q('otcutd-modal');
        if (m) return m;
        const st = document.createElement('style');
        st.textContent = '#otcutd-modal{z-index:100050}#otcutd-modal .mx-sheet{max-width:820px;max-height:92vh;overflow-y:auto}' +
            '#otcutd-modal .trd-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px;margin:12px 14px}' +
            '#otcutd-modal .trd-kpi{border:1px solid rgba(148,163,184,.35);border-radius:12px;padding:9px 11px}#otcutd-modal .trd-kpi small{display:block;font-size:10px;opacity:.65;text-transform:uppercase;font-weight:700}#otcutd-modal .trd-kpi b{font-size:14px}' +
            '#otcutd-modal .trd-act{display:flex;gap:8px;flex-wrap:wrap;margin:0 14px 12px}' +
            '#otcutd-modal .trd-tech{border:1px solid rgba(148,163,184,.35);border-radius:14px;margin:0 14px 10px;overflow:hidden}#otcutd-modal .trd-tech summary{cursor:pointer;padding:11px 13px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:13px}' +
            '#otcutd-modal .trd-tech summary .sp{flex:1}#otcutd-modal .trd-tbl{width:100%;border-collapse:collapse;font-size:12px}#otcutd-modal .trd-tbl th,#otcutd-modal .trd-tbl td{padding:6px 8px;border-top:1px solid rgba(148,163,184,.3);text-align:left;vertical-align:top}#otcutd-modal .trd-tbl th{font-size:10px;text-transform:uppercase;opacity:.65}#otcutd-modal .trd-tbl .r{text-align:right;white-space:nowrap}';
        document.head.appendChild(st);
        m = document.createElement('div');
        m.id = 'otcutd-modal'; m.className = 'mx-modal hidden';
        m.onclick = e => { if (e.target === m) otCutCloseDetail(); };
        m.innerHTML = '<div class="mx-sheet" role="dialog" aria-modal="true"><div class="mx-head"><h3><i class="fa-solid fa-scissors text-teal-600"></i> <span id="otcutd-title">Detalle del corte</span></h3><button type="button" class="mx-x" onclick="otCutCloseDetail()" aria-label="Cerrar">×</button></div><div id="otcutd-body"></div></div>';
        document.body.appendChild(m);
        return m;
    }
    window.otCutCloseDetail = function () { const m = q('otcutd-modal'); if (m) m.classList.add('hidden'); };

    window.otCutOpenDetail = async function (cutId) {
        const m = ensureDetailModal(), body = q('otcutd-body');
        m.classList.remove('hidden');
        body.innerHTML = '<div class="oc-empty">Cargando…</div>';
        const res = await otCutFetch(cutId);
        if (res.err) {
            body.innerHTML = '<div class="oc-err" style="margin:14px">' + esc(res.err) + '</div>';
            if (/no encontrado|revertido/i.test(res.err)) { setTimeout(otCutCloseDetail, 1600); cutsLoad(false); }
            return;
        }
        const { d, cut, techs } = res;
        const paid = cut.status === 'pagado';
        q('otcutd-title').textContent = 'Corte ' + dmy(cut.period_start) + ' al ' + dmy(cut.period_end);
        const allRows = d.rows || [];
        const grand = Number(d.grand_total || 0);
        const totalHrs = allRows.reduce((s, x) => s + (Number(x.hours) || 0), 0);
        const kpi = (l, v) => '<div class="trd-kpi"><small>' + l + '</small><b>' + v + '</b></div>';

        let h = '<div class="trd-kpis">' +
            kpi('Estado', paid ? 'Pagado' : 'Cerrado (pendiente de pago)') +
            kpi('Total del corte', money(grand)) +
            kpi('Horas aprobadas', hrs(totalHrs) + ' (' + allRows.length + ' reg.)') +
            kpi('Técnicos', techs.length) +
            kpi('Cerrado', esc(dtime(cut.closed_at)) + '<br><span style="font-weight:500;font-size:11px">por ' + esc(userName(cut.closed_by)) + '</span>') +
            (paid ? kpi('Pagado', esc(dtime(cut.paid_at)) + '<br><span style="font-weight:500;font-size:11px">por ' + esc(userName(cut.paid_by)) + '</span>') : '') +
            '</div>';
        if (cut.note) h += '<div class="oc-card" style="margin:0 14px 12px"><b>Nota:</b> ' + esc(cut.note) + '</div>';
        h += '<div class="trd-act">' +
            '<button type="button" class="mx-btn mx-btn-pri" onclick="otCutPDF(\'' + esc(cut.id) + '\')"><i class="fa-solid fa-file-pdf"></i> Descargar PDF (todos los técnicos)</button>' +
            (!paid ? '<button type="button" class="mx-btn mx-btn-pri" style="background:#059669" onclick="otCutPay(\'' + esc(cut.id) + '\')"><i class="fa-solid fa-circle-check"></i> Marcar como pagado</button>' +
                     '<button type="button" class="mx-btn" onclick="otCutRevertFromDetail(\'' + esc(cut.id) + '\')">Revertir corte</button>' : '') +
            '</div>';

        h += techs.map(tc => {
            const tHrs  = tc.rows.reduce((s, x) => s + (Number(x.hours) || 0), 0);
            const tOt   = tc.rows.reduce((s, x) => s + (Number(x.amount) || 0), 0);
            const tMeal = tc.rows.reduce((s, x) => s + (Number(x.meal_amount) || 0), 0);
            const tTot  = tOt + tMeal;
            return '<details class="trd-tech"><summary><b>' + docNoDe(tc.consecutive) + '</b><span>' + esc(tc.name) + ' · ' + esc(cargoDe(tc.role)) + '</span><span class="sp"></span><span>' + esc(mesesDe(tc.rows)) + '</span><span>' + hrs(tHrs) + '</span><b>' + money(tTot) + '</b>' +
                '<button type="button" class="oc-mini" onclick="event.preventDefault();event.stopPropagation();otCutPDF(\'' + esc(cut.id) + '\',\'\',\'' + esc(tc.id || tc.key) + '\')"><i class="fa-solid fa-file-pdf"></i> PDF</button></summary>' +
                '<div style="overflow-x:auto"><table class="trd-tbl"><thead><tr><th>Fecha</th><th>Cliente</th><th>Tipo</th><th>Horario</th><th class="r">Horas</th><th class="r">HH Extra</th><th class="r">Aliment.</th><th class="r">Total</th></tr></thead><tbody>' +
                tc.rows.map(x => {
                    const horario = (x.start_at || x.end_at) ? (hm(x.start_at) + ' – ' + hm(x.end_at)) : 'Manual';
                    const rTot = (Number(x.amount) || 0) + (Number(x.meal_amount) || 0);
                    return '<tr><td>' + dmy(x.work_date) + '</td><td>' + esc(x.client_name || '—') + '</td><td>' + esc(TYPES[x.overtime_type] || x.overtime_type) + '</td><td>' + horario + '</td><td class="r">' + hrs(x.hours) + '</td><td class="r">' + money(x.amount) + '</td><td class="r">' + (Number(x.meal_amount) > 0 ? money(x.meal_amount) : '—') + '</td><td class="r"><b>' + money(rTot) + '</b></td></tr>';
                }).join('') +
                '</tbody></table></div></details>';
        }).join('');
        body.innerHTML = h;
    };

    window.otCutPay = async function (cutId) {
        if (busy) return;
        if (!confirm('¿Confirmas que este corte de horas extras ya fue PAGADO?\n\nAl marcarlo como pagado ya no podrá revertirse y sus consecutivos de legalización quedan fijos.')) return;
        busy = true;
        try {
            const r = await rpc('ops_ot_cut_pay', Object.assign(auth(), { p_id: cutId }));
            if (!r.ok) return showToast(r.msg || 'No se pudo marcar como pagado.', 'error');
            if (typeof registrarAuditoria === 'function') registrarAuditoria('UPDATE', 'operational_cuts', 'Corte de horas extras pagado ' + cutId);
            showToast('Corte marcado como pagado.');
        } finally { busy = false; }
        await cutsLoad(false);
        await otLoad();
        otCutOpenDetail(cutId);
    };

    window.otCutRevertFromDetail = async function (cutId) {
        await window.otCutRevert(cutId);
        otCutOpenDetail(cutId);
    };

    /* Doble clic / doble toque sobre un corte de la lista abre el detalle */
    (function () {
        const rowOf = el => el && el.closest ? el.closest('#otcut-list .ot-cut-row') : null;
        document.addEventListener('dblclick', e => {
            if (e.target.closest('button, a')) return;
            const r = rowOf(e.target);
            if (r) {
                const s = window.getSelection && window.getSelection();
                if (s && s.removeAllRanges) s.removeAllRanges();
                otCutOpenDetail(r.dataset.cutid);
            }
        });
        let last = { r: null, t: 0 };
        document.addEventListener('pointerup', e => {
            if (e.pointerType !== 'touch' || e.target.closest('button, a')) return;
            const r = rowOf(e.target); if (!r) { last.r = null; return; }
            const now = Date.now();
            if (last.r === r && now - last.t < 350) { last.r = null; otCutOpenDetail(r.dataset.cutid); } else last = { r, t: now };
        });
    })();

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (q('otcutd-modal') && !q('otcutd-modal').classList.contains('hidden')) { otCutCloseDetail(); return; }
        if (q('ot-preview-modal') && !q('ot-preview-modal').classList.contains('hidden')) otPreviewClose();
        else if (q('ot-approve-modal') && !q('ot-approve-modal').classList.contains('hidden')) otCloseApprove();
        else if (q('ot-manual-modal') && !q('ot-manual-modal').classList.contains('hidden')) otCloseNew();
        else if (q('otcut-modal') && !q('otcut-modal').classList.contains('hidden')) otCloseCuts();
    });
})();
