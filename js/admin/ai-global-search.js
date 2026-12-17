/* =========================================================================
   HVAC · Resumen IA en Histórico (COR/REV) + Buscador Global con IA (Sidebar)
   ========================================================================= */
(function () {
    'use strict';

    const expandedOrders = new Set();
    const loadingOrders = new Set();
    const errorOrders = new Map();
    window.hvacAiExpandedOrders = expandedOrders;

    let hydrateInFlight = false;
    const hydratedEqIdsTried = new Set();

    const escHtml = s => (typeof esc === 'function')
        ? esc(s)
        : String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    const norm = s => (typeof normText === 'function')
        ? normText(s)
        : String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

    /* ---------------------------------------------------------------------
       A) Hidratación ligera de nombres de equipos para la página visible del Histórico
       --------------------------------------------------------------------- */
    window.hvacHydrateHistoryPageEquipments = async function (ordersPage) {
        if (hydrateInFlight || !navigator.onLine || typeof supabaseFetch !== 'function') return;
        const missing = [];
        (Array.isArray(ordersPage) ? ordersPage : []).forEach(o => {
            (Array.isArray(o && o.equipmentIds) ? o.equipmentIds : []).forEach(rawId => {
                const id = String(rawId || '').trim();
                if (!id || hydratedEqIdsTried.has(id)) return;
                const exists = (typeof equipmentCatalog !== 'undefined' && Array.isArray(equipmentCatalog))
                    && equipmentCatalog.some(e => String(e.id) === id || String(e.code) === id);
                if (!exists) missing.push(id);
            });
        });
        if (!missing.length) return;
        const unique = [...new Set(missing)].slice(0, 60);
        unique.forEach(id => hydratedEqIdsTried.add(id));

        hydrateInFlight = true;
        let added = false;
        try {
            const cleanKeys = [...new Set(unique.concat(unique.map(k => typeof cloudCleanId === 'function' ? cloudCleanId(k) : k)))];
            const pgListFn = typeof pgList === 'function'
                ? pgList
                : (arr => '(' + arr.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(',') + ')');
            for (let i = 0; i < cleanKeys.length; i += 35) {
                const slice = cleanKeys.slice(i, i + 35);
                const rows = await supabaseFetch('hvac_equipments?select=id,payload&id=in.' + pgListFn(slice), 'GET', null, null, { quiet: true });
                if (Array.isArray(rows)) {
                    rows.forEach(r => {
                        if (!r || !r.payload) return;
                        const item = Object.assign({}, r.payload, { id: r.payload.id || r.id });
                        if (!equipmentCatalog.some(e => String(e.id) === String(item.id))) {
                            equipmentCatalog.push(item);
                            added = true;
                        }
                    });
                }
            }
        } catch (_) {
        } finally {
            hydrateInFlight = false;
        }
        if (added && typeof hvacHistoryVisible === 'function' && hvacHistoryVisible() && typeof renderHistoryModule === 'function') {
            renderHistoryModule();
        }
    };

    /* ---------------------------------------------------------------------
       B) Desplegable rápido con IA en Histórico (solo CORRECTIVO y REVISIÓN)
          Regla estricta: se genera UNA SOLA VEZ con IA, se guarda en localStorage
          y en Supabase (payload.aiSummary), y nunca vuelve a consultar a la IA al abrir.
       --------------------------------------------------------------------- */
    const AI_SUMMARY_CACHE_KEY = 'HVAC_AI_ORDER_SUMMARIES_V1';

    function readAiSummaryCacheMap() {
        try {
            const raw = localStorage.getItem(AI_SUMMARY_CACHE_KEY);
            const parsed = raw ? JSON.parse(raw) : {};
            return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (_) {
            return {};
        }
    }

    function writeAiSummaryToLocalCache(orderId, summaryObj) {
        if (!orderId || !summaryObj || !summaryObj.resumen) return;
        try {
            const map = readAiSummaryCacheMap();
            map[String(orderId)] = summaryObj;
            // Limitar tamaño máximo por seguridad (últimas 600 órdenes resumidas)
            const keys = Object.keys(map);
            if (keys.length > 600) {
                keys.slice(0, keys.length - 600).forEach(k => { delete map[k]; });
            }
            localStorage.setItem(AI_SUMMARY_CACHE_KEY, JSON.stringify(map));
        } catch (_) {}
    }

    function getSavedAiSummaryForOrder(order) {
        if (!order) return null;
        const oid = String(order.id || '');
        if (order.aiSummary && typeof order.aiSummary === 'object' && order.aiSummary.resumen) {
            writeAiSummaryToLocalCache(oid, order.aiSummary);
            return order.aiSummary;
        }
        const map = readAiSummaryCacheMap();
        const cached = map[oid];
        if (cached && typeof cached === 'object' && cached.resumen) {
            order.aiSummary = cached;
            return cached;
        }
        return null;
    }

    async function persistAiSummaryToCloud(order, summaryObj) {
        if (!order || !summaryObj || !summaryObj.resumen) return;
        const oid = String(order.id || '');
        order.aiSummary = summaryObj;
        writeAiSummaryToLocalCache(oid, summaryObj);

        const mem = (typeof workOrders !== 'undefined' ? workOrders : []).find(o => String(o.id) === oid);
        if (mem) mem.aiSummary = summaryObj;

        if (!navigator.onLine) return;
        try {
            if (typeof cloudSaveOrder === 'function') {
                await cloudSaveOrder(mem || order, { dup: true });
            } else if (!order._hvacSummaryOnly && typeof cloudUpsert === 'function') {
                await cloudUpsert('hvac_orders', order.id, order);
            }
        } catch (err) {
            console.warn('[IA] Resumen guardado localmente; se sincronizará luego con Supabase:', err);
        }
    }

    function getOrderEquipmentReadableList(order) {
        const ids = [...new Set((order && order.equipmentIds || []).map(String).filter(Boolean))];
        const names = [];
        ids.forEach(id => {
            const eq = (typeof equipmentCatalog !== 'undefined' ? equipmentCatalog : []).find(e => String(e.id) === id || String(e.code) === id);
            if (eq) {
                const n = String(eq.name || eq.type || 'Equipo').trim();
                if (n) names.push(n);
            }
        });
        return names;
    }

    function findAgendaOriginNotes(order) {
        const notesByEq = new Map();
        const allNotes = [];
        if (order && order.correctiveBrief) allNotes.push(String(order.correctiveBrief).trim());
        const items = (typeof agendaItems !== 'undefined' && Array.isArray(agendaItems)) ? agendaItems : [];
        items.forEach(it => {
            if (!it || it.type !== 'CORRECTIVO') return;
            (it.correctiveEquipments || []).forEach(p => {
                if (p && String(p.scheduledOrderId || '') === String(order.id)) {
                    const d = String(p.desc || '').trim();
                    if (d && d !== 'Sin descripción') {
                        allNotes.push(d);
                        if (p.eqKey) notesByEq.set(String(p.eqKey), d);
                        if (p.code) notesByEq.set(String(p.code), d);
                    }
                }
            });
        });
        return { text: [...new Set(allNotes)].join(' · '), byEq: notesByEq };
    }

    window.renderHistoryAiRowHtml = function (order) {
        const oid = String(order.id || '');
        const isLoading = loadingOrders.has(oid);
        const err = errorOrders.get(oid);
        const eqNames = getOrderEquipmentReadableList(order);
        const sum = getSavedAiSummaryForOrder(order);

        let inner = '';
        if (isLoading) {
            inner = `<div class="flex items-center gap-2.5 text-xs font-semibold text-teal-700 py-1">
                <i class="fa-solid fa-spinner fa-spin"></i>
                <span>Generando resumen por única vez y guardándolo en la orden…</span>
            </div>`;
        } else if (err) {
            inner = `<div class="flex items-center justify-between gap-3 flex-wrap text-xs">
                <span class="text-rose-700 font-semibold"><i class="fa-solid fa-circle-exclamation mr-1"></i>${escHtml(err)}</span>
                <button type="button" onclick="window.refreshHistoryAiSummary('${oid.replace(/'/g, "\\'")}')" class="hist-ai-mini-btn">Reintentar</button>
            </div>`;
        } else if (sum && sum.resumen) {
            const chips = eqNames.length
                ? `<div class="flex flex-wrap items-center gap-1.5 mb-2">` +
                  eqNames.map(n => `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/90 border border-teal-200/80 text-[11px] font-bold text-slate-800"><i class="fa-solid fa-fan text-teal-600 text-[9px]"></i>${escHtml(n)}</span>`).join('') +
                  `</div>`
                : '';
            const bullets = Array.isArray(sum.puntos) && sum.puntos.length
                ? `<ul class="mt-2 space-y-1 text-[11.5px] text-slate-700">` +
                  sum.puntos.map(b => `<li class="flex items-start gap-1.5"><i class="fa-solid fa-check text-teal-600 text-[10px] mt-1"></i><span>${escHtml(b)}</span></li>`).join('') +
                  `</ul>`
                : '';
            const opBadge = sum.estado_operativo
                ? `<span class="px-2 py-0.5 rounded-full bg-teal-100 text-teal-800 border border-teal-200 text-[10px] font-black uppercase">${escHtml(sum.estado_operativo)}</span>`
                : '';
            inner = `<div>
                <div class="flex items-center justify-between gap-2 flex-wrap mb-1.5">
                    <div class="flex items-center gap-2 flex-wrap">
                        <span class="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wide text-teal-800">
                            <i class="fa-solid fa-wand-magic-sparkles text-teal-600"></i> Resumen de la intervención
                        </span>
                        ${opBadge}
                    </div>
                    <button type="button" onclick="window.refreshHistoryAiSummary('${oid.replace(/'/g, "\\'")}')" class="hist-ai-mini-btn" title="Regenerar manualmente si cambiaron las notas">
                        <i class="fa-solid fa-arrows-rotate text-[10px]"></i> Regenerar
                    </button>
                </div>
                ${chips}
                <p class="text-xs text-slate-800 font-medium leading-relaxed">${escHtml(sum.resumen)}</p>
                ${bullets}
            </div>`;
        } else {
            inner = `<div class="text-xs text-slate-500">Cargando resumen guardado…</div>`;
        }

        return `<tr class="hist-ai-detail-row" data-pagination-placeholder="1"><td colspan="7"><div class="hist-ai-panel">${inner}</div></td></tr>`;
    };

    window.toggleHistoryAiSummary = async function (orderId) {
        const oid = String(orderId || '');
        if (!oid) return;
        if (expandedOrders.has(oid)) {
            expandedOrders.delete(oid);
            if (typeof renderHistoryModule === 'function') renderHistoryModule();
            return;
        }
        expandedOrders.add(oid);
        errorOrders.delete(oid);

        const current = (typeof workOrders !== 'undefined' ? workOrders : []).find(o => String(o.id) === oid);
        const alreadySaved = getSavedAiSummaryForOrder(current);
        if (typeof renderHistoryModule === 'function') renderHistoryModule();

        // Si ya fue generado antes (en memoria, localStorage o traído en el resumen de Supabase), NO consulta a la IA
        if (alreadySaved && alreadySaved.resumen) {
            return;
        }
        if (!current) return;
        await generateOrderAiSummary(oid, false);
    };

    window.refreshHistoryAiSummary = async function (orderId) {
        await generateOrderAiSummary(String(orderId || ''), true);
    };

    async function generateOrderAiSummary(oid, forceRegen) {
        if (!oid || loadingOrders.has(oid)) return;
        loadingOrders.add(oid);
        errorOrders.delete(oid);
        if (typeof renderHistoryModule === 'function') renderHistoryModule();

        try {
            let order = (typeof workOrders !== 'undefined' ? workOrders : []).find(o => String(o.id) === oid);
            if (!order) throw new Error('No se encontró la orden.');

            // Antes de llamar a la IA, verificar si al hidratar la orden completa desde Supabase ya traía aiSummary guardado por otro dispositivo
            if (!forceRegen) {
                const preSaved = getSavedAiSummaryForOrder(order);
                if (preSaved && preSaved.resumen) return;
            }

            if (navigator.onLine && (order._hvacSummaryOnly || order._hvacDetailStale) && typeof hvacEnsureFullOrder === 'function') {
                const full = await hvacEnsureFullOrder(oid);
                if (full) order = full;
            }

            if (!forceRegen) {
                const cloudSaved = getSavedAiSummaryForOrder(order);
                if (cloudSaved && cloudSaved.resumen) return;
            }

            if (navigator.onLine && typeof ensureOrderEquipments === 'function') {
                try { await ensureOrderEquipments(order); } catch (_) {}
            }
            if (navigator.onLine && typeof loadCloudStateKeys === 'function' && !(typeof agendaItems !== 'undefined' && agendaItems.length)) {
                try {
                    if (await loadCloudStateKeys(['HVAC_AGENDA_BACKUP'], false) && typeof restoreLocalAppData === 'function') restoreLocalAppData();
                } catch (_) {}
            }

            const rType = typeof billingRoutineType === 'function' ? billingRoutineType(order) : 'CORRECTIVO';
            const agendaInfo = findAgendaOriginNotes(order);
            const exMap = order.executions || {};
            const eqIds = [...new Set((order.equipmentIds || []).map(String).filter(Boolean))];

            const equiposPayload = eqIds.map((id, idx) => {
                const eq = (typeof equipmentCatalog !== 'undefined' ? equipmentCatalog : []).find(e => String(e.id) === id || String(e.code) === id);
                const ex = exMap[id] || (eq && (exMap[eq.id] || exMap[eq.code])) || {};
                const nombre = eq ? String(eq.name || eq.type || `Equipo ${idx + 1}`).trim() : `Equipo ${idx + 1}`;
                const desarrollo = String(ex.observations || ex.notes || ex.workDone || ex.desarrollo || '').trim();
                const conclusion = String(ex.conclusion || ex.conclusions || '').trim();
                const pend = ex.requiresCorrective || ex.corrective ? String(ex.correctiveDescription || ex.correctiveDesc || 'Requiere seguimiento correctivo').trim() : '';
                const novOrigen = agendaInfo.byEq.get(id) || (eq && agendaInfo.byEq.get(String(eq.code))) || '';
                const fin = typeof hvacExecutionIsFinalized === 'function' ? hvacExecutionIsFinalized(order, id) : !!ex.completed;
                return {
                    nombre,
                    zona: eq && eq.zoneName ? String(eq.zoneName) : '',
                    finalizado: fin,
                    desarrollo,
                    conclusion,
                    pendiente_correctivo: pend,
                    novedad_origen: novOrigen
                };
            });

            const hasRichText = Boolean(agendaInfo.text) || equiposPayload.some(e => e.desarrollo || e.conclusion || e.pendiente_correctivo || e.novedad_origen);
            let summaryObj = null;

            if (!hasRichText) {
                const listNames = equiposPayload.map(e => e.nombre).join(', ') || 'equipos asignados';
                const stLabel = (typeof HVAC_ST_LABEL !== 'undefined' && typeof hvacOrderState === 'function')
                    ? (HVAC_ST_LABEL[hvacOrderState(order)] || order.status)
                    : (order.status || 'Pendiente');
                summaryObj = {
                    resumen: `Rutina de ${rType.toLowerCase()} asignada para intervenir ${listNames}. Aún no registra observaciones detalladas del técnico en campo.`,
                    puntos: equiposPayload.slice(0, 4).map(e => `${e.nombre}: ${e.finalizado ? 'intervención finalizada' : 'pendiente por ejecutar'}`),
                    estado_operativo: stLabel,
                    updatedAt: new Date().toISOString()
                };
            } else {
                const resp = await fetch('/api/ia/admin-inteligente', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        accion: 'resumen_orden',
                        orden_id: order.id,
                        tipo: rType,
                        cliente: order.client || order.clientName || '',
                        fecha: order.date || '',
                        estado: typeof hvacOrderState === 'function' ? hvacOrderState(order) : (order.status || ''),
                        tecnico: order.technician || '',
                        motivo_agenda: agendaInfo.text,
                        equipos: equiposPayload
                    })
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) throw new Error(data.error || ('Error IA ' + resp.status));
                summaryObj = {
                    resumen: data.resumen || '',
                    puntos: Array.isArray(data.puntos) ? data.puntos : [],
                    estado_operativo: data.estado_operativo || '',
                    updatedAt: new Date().toISOString()
                };
            }

            await persistAiSummaryToCloud(order, summaryObj);
        } catch (e) {
            errorOrders.set(oid, e && e.message ? e.message : 'No se pudo generar el resumen con IA.');
        } finally {
            loadingOrders.delete(oid);
            if (typeof renderHistoryModule === 'function' && typeof hvacHistoryVisible === 'function' && hvacHistoryVisible()) {
                renderHistoryModule();
            }
        }
    }

    /* ---------------------------------------------------------------------
       C) Buscador Global con IA en la Barra Lateral (Clientes, Equipos, Rutinas, Facturas)
       --------------------------------------------------------------------- */
    let gsTab = 'ALL';
    let gsAiAnswer = '';
    let gsAiRankedKeys = null;
    let gsBusy = false;
    let gsDataBootstrapped = false;

    function ensureSidebarSearchButton() {
        const drawer = document.getElementById('sidebar-drawer');
        const label = drawer && drawer.querySelector('.rail-label');
        if (!drawer || !label || document.getElementById('sidebar-ai-search-wrap')) return;

        const wrap = document.createElement('div');
        wrap.id = 'sidebar-ai-search-wrap';
        wrap.innerHTML = `<button type="button" id="sidebar-ai-search-btn" onclick="window.openGlobalAiSearch()" title="Buscador inteligente con IA (Ctrl + K)">
            <span class="ai-sb-ico"><i class="fa-solid fa-wand-magic-sparkles"></i></span>
            <span class="ai-sb-txt">Buscar con IA…</span>
            <span class="ai-sb-kbd">Ctrl K</span>
        </button>`;
        label.parentNode.insertBefore(wrap, label);
    }

    function ensureGlobalSearchModal() {
        let modal = document.getElementById('ai-global-search-backdrop');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'ai-global-search-backdrop';
        modal.className = 'hidden';
        modal.addEventListener('click', e => { if (e.target === modal) window.closeGlobalAiSearch(); });
        modal.innerHTML = `<div class="ai-gs-card" role="dialog" aria-modal="true" aria-label="Buscador inteligente con IA">
            <div class="ai-gs-top">
                <form id="ai-gs-form" class="ai-gs-input-row">
                    <i class="fa-solid fa-wand-magic-sparkles"></i>
                    <input id="ai-gs-input" type="search" autocomplete="off" placeholder="Busca clientes, equipos por nombre, rutinas (PRE/COR/REV), facturas o pregunta a la IA…">
                    <button type="submit" id="ai-gs-ask-btn" class="ai-gs-ask-btn" title="Analizar consulta en lenguaje natural con IA">
                        <i class="fa-solid fa-bolt"></i><span>IA</span>
                    </button>
                    <button type="button" class="ai-gs-close-btn" onclick="window.closeGlobalAiSearch()" title="Cerrar (Esc)">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </form>
                <div class="ai-gs-tabs" id="ai-gs-tabs">
                    <button type="button" class="ai-gs-tab active" data-cat="ALL">Todo</button>
                    <button type="button" class="ai-gs-tab" data-cat="client">Clientes</button>
                    <button type="button" class="ai-gs-tab" data-cat="equipment">Equipos</button>
                    <button type="button" class="ai-gs-tab" data-cat="order">Rutinas Mtto</button>
                    <button type="button" class="ai-gs-tab" data-cat="invoice">Facturas</button>
                </div>
            </div>
            <div class="ai-gs-body" id="ai-gs-results"></div>
        </div>`;
        document.body.appendChild(modal);

        const input = modal.querySelector('#ai-gs-input');
        const form = modal.querySelector('#ai-gs-form');
        input.addEventListener('input', () => {
            gsAiAnswer = '';
            gsAiRankedKeys = null;
            renderGlobalSearchResults();
        });
        form.addEventListener('submit', e => {
            e.preventDefault();
            runAiGlobalSearch();
        });
        modal.querySelectorAll('.ai-gs-tab').forEach(btn => {
            btn.addEventListener('click', () => {
                gsTab = btn.dataset.cat || 'ALL';
                modal.querySelectorAll('.ai-gs-tab').forEach(b => b.classList.toggle('active', b === btn));
                renderGlobalSearchResults();
            });
        });
        return modal;
    }

    async function bootstrapGlobalSearchData() {
        if (gsDataBootstrapped || !navigator.onLine) return;
        gsDataBootstrapped = true;
        try {
            const tasks = [];
            if ((!Array.isArray(clientsCatalog) || !clientsCatalog.length) && typeof cloudFetchTable === 'function') {
                tasks.push(cloudFetchTable('hvac_clients', false));
            }
            if ((!Array.isArray(equipmentCatalog) || equipmentCatalog.length < 20) && typeof loadEquipmentsProgressive === 'function') {
                tasks.push(loadEquipmentsProgressive('global-search'));
            }
            if ((!Array.isArray(workOrders) || workOrders.length < 15) && typeof cloudFetchOrderSummaries === 'function') {
                tasks.push(cloudFetchOrderSummaries('&order=payload->>date.desc&limit=400', { force: false }).then(rows => {
                    if (Array.isArray(rows) && typeof mergeOrderSummariesIntoList === 'function') mergeOrderSummariesIntoList(rows, false);
                }));
            }
            if (typeof loadCloudStateKeys === 'function') {
                tasks.push(loadCloudStateKeys(['HVAC_MANUAL_INVOICES_BACKUP', 'HVAC_AGENDA_BACKUP'], false).then(ch => {
                    if (ch && typeof restoreLocalAppData === 'function') restoreLocalAppData();
                }));
            }
            if (tasks.length) {
                await Promise.allSettled(tasks);
                if (!document.getElementById('ai-global-search-backdrop')?.classList.contains('hidden')) {
                    renderGlobalSearchResults();
                }
            }
        } catch (_) {}
    }

    function buildUnifiedCatalog() {
        const entries = [];
        const fmtMoney = n => '$ ' + (typeof fmtMiles === 'function' ? fmtMiles(Number(n || 0), 0) : Math.round(Number(n || 0)).toLocaleString('es-CO'));

        // 1. Clientes
        (Array.isArray(clientsCatalog) ? clientsCatalog : []).forEach(c => {
            if (!c || !c.name) return;
            const cc = String(c.costCenterNumber || c.costCenterCode || c.costCenter || '').trim();
            entries.push({
                key: 'cli:' + c.id,
                cat: 'client',
                id: String(c.id),
                title: String(c.name),
                subtitle: [c.nit ? 'NIT ' + c.nit : '', cc ? 'C. Costo ' + cc : '', c.address || ''].filter(Boolean).join(' · ') || 'Cliente registrado',
                detail: [c.contactName || '', c.email || '', c.phone || ''].filter(Boolean).join(' · '),
                badge: c.active === false ? 'Inactivo' : 'Cliente',
                searchBlob: norm([c.name, c.nit, cc, c.address, c.contactName, c.email].join(' '))
            });
        });

        // 2. Equipos (priorizando NOMBRE legible sobre código)
        (Array.isArray(equipmentCatalog) ? equipmentCatalog : []).forEach(e => {
            if (!e) return;
            const cliName = typeof eqClientName === 'function' ? eqClientName(e) : (e.client || e.clientName || '');
            const eqName = String(e.name || e.type || 'Equipo HVAC').trim();
            const zone = String(e.zoneName || e.location || '').trim();
            entries.push({
                key: 'eq:' + e.id,
                cat: 'equipment',
                id: String(e.id),
                title: eqName,
                subtitle: [cliName, zone, e.brand ? 'Marca ' + e.brand : ''].filter(Boolean).join(' · '),
                detail: [e.serial ? 'Serial ' + e.serial : '', e.type || ''].filter(Boolean).join(' · '),
                badge: 'Equipo',
                searchBlob: norm([eqName, cliName, zone, e.brand, e.model, e.serial, e.type, e.code].join(' '))
            });
        });

        // 3. Rutinas de mantenimiento (PRE / COR / REV) y 4. Facturas asociadas
        const stLabels = (typeof HVAC_ST_LABEL !== 'undefined') ? HVAC_ST_LABEL : { PENDING: 'Pendiente', IN_PROGRESS: 'En proceso', COMPLETED: 'Completado', BILLED: 'Facturado' };
        (Array.isArray(workOrders) ? workOrders : []).forEach(o => {
            if (!o || !o.id) return;
            const rType = typeof billingRoutineType === 'function' ? billingRoutineType(o) : (o.maintenanceType || 'PREVENTIVO');
            const stCode = typeof hvacOrderState === 'function' ? hvacOrderState(o) : (o.status || 'PENDING');
            const stText = stLabels[stCode] || stCode;
            const eqNames = getOrderEquipmentReadableList(o);
            const eqLabel = eqNames.length ? eqNames.slice(0, 3).join(', ') + (eqNames.length > 3 ? ` (+${eqNames.length - 3})` : '') : (o.zoneName || '');
            const brief = String(o.correctiveBrief || (o.aiSummary && o.aiSummary.resumen) || '').trim();

            entries.push({
                key: 'ord:' + o.id,
                cat: 'order',
                id: String(o.id),
                title: `${o.id} · ${o.client || o.clientName || 'Sin cliente'}`,
                subtitle: [eqLabel, o.date || '', o.technician || 'Sin técnico'].filter(Boolean).join(' · '),
                detail: brief,
                badge: `${rType} · ${stText}`,
                dateSort: String(o.date || ''),
                searchBlob: norm([o.id, o.client, rType, stText, o.date, o.technician, eqNames.join(' '), brief].join(' '))
            });

            if (o.invoice && o.invoice.number) {
                entries.push({
                    key: 'inv-ord:' + o.id,
                    cat: 'invoice',
                    kind: 'order',
                    id: String(o.id),
                    invNo: String(o.invoice.number),
                    title: `Factura ${o.invoice.number} · ${o.client || ''}`,
                    subtitle: `${fmtMoney(o.invoice.amount)} · Orden ${o.id} · Fecha ${o.invoice.date || o.date || '-'}`,
                    detail: eqLabel,
                    badge: 'Facturada',
                    dateSort: String(o.invoice.date || o.date || ''),
                    searchBlob: norm(['factura', o.invoice.number, o.client, o.id, o.invoice.date, o.invoice.amount, rType, eqNames.join(' ')].join(' '))
                });
            }
        });

        // 4b. Facturas manuales / históricas
        if (typeof hvacManualInvoicesRead === 'function') {
            hvacManualInvoicesRead().forEach(m => {
                const inv = (m && m.invoice) || {};
                if (!inv.number) return;
                const cli = (typeof hvacManualInvoiceClientName === 'function') ? hvacManualInvoiceClientName(m) : (m.client || '');
                entries.push({
                    key: 'inv-man:' + m.id,
                    cat: 'invoice',
                    kind: 'manual',
                    id: String(m.id),
                    invNo: String(inv.number),
                    title: `Factura ${inv.number} · ${cli}`,
                    subtitle: `${fmtMoney(inv.amount)} · Fecha ${inv.date || m.date || '-'} · Registro histórico`,
                    detail: String(m.description || inv.notes || ''),
                    badge: 'Factura Histórica',
                    dateSort: String(inv.date || m.date || ''),
                    searchBlob: norm(['factura', inv.number, cli, inv.date, inv.amount, m.description].join(' '))
                });
            });
        }

        return entries;
    }

    const STOP_WORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'en', 'con', 'por', 'para', 'que', 'una', 'uno', 'unos', 'unas', 'sobre', 'cuales', 'cual', 'son', 'ver', 'mostrar', 'buscar', 'dame', 'todas', 'todos']);

    function scoreEntries(entries, rawQuery) {
        const qNorm = norm(rawQuery);
        if (!qNorm) {
            return entries.slice(0, 30);
        }
        const tokens = qNorm.split(/\s+/).filter(t => t.length >= 2 && !STOP_WORDS.has(t));
        const effectiveTokens = tokens.length ? tokens : qNorm.split(/\s+/).filter(Boolean);

        // Detectar pistas de intención en español natural
        let boostCat = null;
        if (/\b(factura|facturas|facturado|cobro|cobros)\b/.test(qNorm)) boostCat = 'invoice';
        else if (/\b(correctivo|correctivos|preventivo|preventivos|revision|revisiones|rutina|rutinas|orden|ordenes|pendiente|pendientes)\b/.test(qNorm)) boostCat = 'order';
        else if (/\b(equipo|equipos|unidad|unidades|paquete|chiller|mini\s*split|extractor|fan\s*coil|bomba|torre)\b/.test(qNorm)) boostCat = 'equipment';
        else if (/\b(cliente|clientes|sede|sedes|nit|centro\s*de\s*costo)\b/.test(qNorm)) boostCat = 'client';

        const scored = [];
        entries.forEach(item => {
            let s = 0;
            if (item.searchBlob.includes(qNorm)) s += 30;
            let matchedTokens = 0;
            effectiveTokens.forEach(tk => {
                if (item.searchBlob.includes(tk)) {
                    matchedTokens++;
                    s += norm(item.title).includes(tk) ? 12 : 6;
                }
            });
            if (matchedTokens === 0) return;
            if (matchedTokens === effectiveTokens.length) s += 15;
            if (boostCat && item.cat === boostCat) s += 8;
            scored.push({ item, s });
        });

        scored.sort((a, b) => (b.s - a.s) || String(b.item.dateSort || '').localeCompare(String(a.item.dateSort || '')));
        return scored.map(x => x.item);
    }

    async function runAiGlobalSearch() {
        const input = document.getElementById('ai-gs-input');
        const btn = document.getElementById('ai-gs-ask-btn');
        const query = String((input && input.value) || '').trim();
        if (query.length < 2 || gsBusy) return;

        gsBusy = true;
        if (btn) btn.disabled = true;
        gsAiAnswer = 'Analizando tu consulta con IA…';
        renderGlobalSearchResults();

        try {
            const all = buildUnifiedCatalog();
            let candidates = scoreEntries(all, query).slice(0, 55);
            // Si la consulta es semántica y el filtro léxico dio pocos candidatos, agregar órdenes y facturas recientes como contexto
            if (candidates.length < 15) {
                const seen = new Set(candidates.map(c => c.key));
                all.filter(x => x.cat === 'order' || x.cat === 'invoice').slice(0, 35).forEach(x => {
                    if (!seen.has(x.key) && candidates.length < 55) {
                        seen.add(x.key);
                        candidates.push(x);
                    }
                });
            }

            const resp = await fetch('/api/ia/admin-inteligente', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    accion: 'busqueda_global',
                    consulta: query,
                    fecha_hoy: new Date().toISOString().slice(0, 10),
                    candidatos: candidates
                })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok) throw new Error(data.error || ('Error IA ' + resp.status));

            gsAiAnswer = data.respuesta || '';
            gsAiRankedKeys = Array.isArray(data.claves_relevantes) ? data.claves_relevantes : null;
            if (data.categoria_sugerida && data.categoria_sugerida !== 'ALL' && gsTab === 'ALL') {
                // Mantiene pestaña Todo activa pero prioriza exactamente las claves de la IA
            }
        } catch (e) {
            gsAiAnswer = 'Aviso IA: ' + (e && e.message ? e.message : 'No se pudo completar el análisis con IA. Mostrando coincidencias directas.');
            gsAiRankedKeys = null;
        } finally {
            gsBusy = false;
            if (btn) btn.disabled = false;
            renderGlobalSearchResults();
        }
    }

    function renderGlobalSearchResults() {
        const box = document.getElementById('ai-gs-results');
        const input = document.getElementById('ai-gs-input');
        if (!box || !input) return;

        const query = String(input.value || '').trim();
        const all = buildUnifiedCatalog();
        let list = [];

        if (gsAiRankedKeys && gsAiRankedKeys.length) {
            const byKey = new Map(all.map(x => [x.key, x]));
            list = gsAiRankedKeys.map(k => byKey.get(k)).filter(Boolean);
        } else if (!query) {
            // Vista sugerida inicial: últimas rutinas + facturas recientes
            list = all.filter(x => x.cat === 'order' || x.cat === 'invoice').slice(0, 18);
        } else {
            list = scoreEntries(all, query).slice(0, 40);
        }

        if (gsTab !== 'ALL') {
            list = list.filter(x => x.cat === gsTab);
        }

        let html = '';
        if (gsAiAnswer) {
            html += `<div class="ai-gs-answer">
                <div class="text-[10px] font-black uppercase tracking-wider text-teal-700 mb-0.5 flex items-center gap-1.5">
                    <i class="fa-solid ${gsBusy ? 'fa-spinner fa-spin' : 'fa-wand-magic-sparkles'}"></i>
                    <span>Respuesta IA</span>
                </div>
                <div>${escHtml(gsAiAnswer)}</div>
            </div>`;
        } else if (!query) {
            html += `<div class="text-[11px] font-semibold text-slate-500 px-1">
                Escribe para filtrar al instante o presiona <b>Enter / IA</b> con preguntas naturales (ej. <i>"correctivos pendientes de 100 Street"</i>, <i>"facturas de Hocol"</i>, <i>"unidades paquete piso 8"</i>).
            </div>`;
        }

        if (!list.length) {
            html += `<div class="text-center py-8 text-xs font-semibold text-slate-400">No se encontraron registros para esta búsqueda.</div>`;
            box.innerHTML = html;
            return;
        }

        const iconMap = {
            client: 'fa-building',
            equipment: 'fa-fan',
            order: 'fa-clipboard-check',
            invoice: 'fa-file-invoice-dollar'
        };

        html += list.slice(0, 35).map(item => `<button type="button" class="ai-gs-item" data-gs-key="${escHtml(item.key)}">
            <div class="flex items-start gap-3 min-w-0">
                <span class="ai-gs-item-ico ${escHtml(item.cat)}"><i class="fa-solid ${iconMap[item.cat] || 'fa-magnifying-glass'}"></i></span>
                <div class="min-w-0">
                    <div class="text-xs font-extrabold text-slate-900 truncate">${escHtml(item.title)}</div>
                    <div class="text-[11px] font-medium text-slate-600 truncate mt-0.5">${escHtml(item.subtitle)}</div>
                    ${item.detail ? `<div class="text-[10.5px] text-slate-500 truncate mt-0.5">${escHtml(item.detail)}</div>` : ''}
                </div>
            </div>
            <span class="shrink-0 text-[10px] font-black uppercase px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">${escHtml(item.badge)}</span>
        </button>`).join('');

        box.innerHTML = html;
        box.querySelectorAll('.ai-gs-item').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-gs-key');
                const found = list.find(x => x.key === key);
                if (found) openGlobalSearchTarget(found);
            });
        });
    }

    function openGlobalSearchTarget(item) {
        window.closeGlobalAiSearch();
        if (typeof toggleSidebar === 'function') toggleSidebar(false);

        if (item.cat === 'client') {
            if (typeof switchTab === 'function') switchTab('admin-clients');
            setTimeout(() => {
                if (typeof openClientModal === 'function') openClientModal(item.id);
            }, 120);
            return;
        }
        if (item.cat === 'equipment') {
            if (typeof switchTab === 'function') switchTab('admin-equipment');
            setTimeout(() => {
                if (typeof openEquipmentHistoryModal === 'function') openEquipmentHistoryModal(item.id);
            }, 140);
            return;
        }
        if (item.cat === 'order') {
            if (typeof openOrderHub === 'function') openOrderHub(item.id);
            return;
        }
        if (item.cat === 'invoice') {
            if (typeof switchTab === 'function') switchTab('admin-billing');
            setTimeout(() => {
                if (item.kind === 'manual' && typeof openManualInvoiceModal === 'function') {
                    openManualInvoiceModal(item.id);
                } else {
                    const inp = document.getElementById('billing-filter-order');
                    if (inp) {
                        inp.value = item.invNo || item.id;
                        if (typeof renderBillingModule === 'function') renderBillingModule();
                    }
                    if (typeof openInvoiceModal === 'function') openInvoiceModal(item.id);
                }
            }, 160);
        }
    }

    window.openGlobalAiSearch = function () {
        const u = (typeof systemUsers !== 'undefined' ? systemUsers : []).find(x => String(x.id) === String(typeof activeUser !== 'undefined' ? activeUser : ''));
        if (!u) return;
        const modal = ensureGlobalSearchModal();
        modal.classList.remove('hidden');
        bootstrapGlobalSearchData();
        renderGlobalSearchResults();
        const input = document.getElementById('ai-gs-input');
        if (input) setTimeout(() => { input.focus(); input.select(); }, 30);
    };

    window.closeGlobalAiSearch = function () {
        const modal = document.getElementById('ai-global-search-backdrop');
        if (modal) modal.classList.add('hidden');
    };

    document.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && String(e.key || '').toLowerCase() === 'k') {
            const loginScreen = document.getElementById('app-login-screen');
            if (loginScreen && !loginScreen.classList.contains('hidden')) return;
            e.preventDefault();
            window.openGlobalAiSearch();
            return;
        }
        if (e.key === 'Escape') {
            const modal = document.getElementById('ai-global-search-backdrop');
            if (modal && !modal.classList.contains('hidden')) {
                e.stopPropagation();
                window.closeGlobalAiSearch();
            }
        }
    });

    function initAiSearch() {
        ensureSidebarSearchButton();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initAiSearch);
    } else {
        initAiSearch();
    }
})();
