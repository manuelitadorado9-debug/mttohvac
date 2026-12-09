(function () {
    'use strict';

    /* Iconos SVG monocromáticos serios (trazo uniforme 1.75px) */
    const ICONS = {
        'brand': '<path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93 4.93 19.07"/>',
        'collapse': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/><path d="m15 15-3-3 3-3"/>',
        'settings': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
        'logout': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',

        /* Grupos */
        'nav-sub-gestion': '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
        'nav-sub-plan': '<rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/>',
        'nav-sub-nomina': '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',

        /* Módulos */
        'admin-dashboard': '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
        'admin-clients': '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
        'admin-equipment': '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2M15 20v2M2 15h2M2 9h2M20 15h2M20 9h2M9 2v2M9 20v2"/>',
        'admin-users': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
        'admin-planning': '<rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/><path d="m9 16 2 2 4-4"/>',
        'admin-agenda': '<rect width="8" height="4" x="8" y="2" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
        'admin-caja': '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>',
        'admin-history': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
        'admin-attendance': '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
        'admin-tools': '<rect width="20" height="14" x="2" y="7" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
        'admin-transports': '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
        'admin-overtime': '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
        'admin-billing': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" x2="8" y1="13" y2="13"/><line x1="16" x2="8" y1="17" y2="17"/>',
        'admin-financial': '<line x1="18" x2="18" y1="20" y2="10"/><line x1="12" x2="12" y1="20" y2="4"/><line x1="6" x2="6" y1="20" y2="14"/>'
    };

    function svgHtml(key) {
        const body = ICONS[key] || ICONS['admin-dashboard'];
        return '<svg class="corp-svg" viewBox="0 0 24 24" aria-hidden="true">' + body + '</svg>';
    }

    function isDesktop() {
        return window.matchMedia('(min-width: 1024px)').matches;
    }

    function hasFinePointer() {
        return window.matchMedia('(min-width: 1024px) and (hover: hover) and (pointer: fine)').matches;
    }

    function getDrawer() {
        return document.getElementById('sidebar-drawer');
    }

    let hoverOpenTimer = null;
    let hoverCloseTimer = null;
    /* Evita que la barra se vuelva a abrir inmediatamente después de elegir una opción mientras el cursor sigue encima */
    let suppressHoverUntilLeave = false;

    function clearHoverTimers() {
        if (hoverOpenTimer) { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; }
        if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
    }

    function expandSidebar() {
        const d = getDrawer();
        if (!d || !isDesktop()) return;
        clearHoverTimers();
        d.classList.add('corp-expanded');
    }

    function collapseSidebar(lockUntilLeave) {
        const d = getDrawer();
        if (!d) return;
        clearHoverTimers();
        if (lockUntilLeave && hasFinePointer()) {
            suppressHoverUntilLeave = true;
        }
        d.classList.remove('corp-expanded');
    }

    /* Seguimiento de coordenadas del cursor para efecto spotlight (solo escritorio con mouse) */
    function bindItemSpotlight(el) {
        if (!el || el.dataset.corpSpotBound) return;
        el.dataset.corpSpotBound = '1';
        el.addEventListener('mousemove', function (e) {
            if (!hasFinePointer()) return;
            const r = el.getBoundingClientRect();
            el.style.setProperty('--item-mx', Math.round(e.clientX - r.left) + 'px');
            el.style.setProperty('--item-my', Math.round(e.clientY - r.top) + 'px');
        }, { passive: true });
    }

    /* Reemplaza los iconos de #sidebar-nav-list por SVGs corporativos uniformes */
    function decorateNavList() {
        const nav = document.getElementById('sidebar-nav-list');
        if (!nav) return;

        nav.querySelectorAll('a[data-tab]').forEach(function (a) {
            const tab = a.dataset.tab;
            const fa = a.querySelector('i');
            if (fa && ICONS[tab]) {
                const wrap = document.createElement('span');
                wrap.className = 'corp-ico-wrap';
                wrap.innerHTML = svgHtml(tab);
                fa.replaceWith(wrap);
            }
            bindItemSpotlight(a);
        });

        nav.querySelectorAll('.nav-group-btn').forEach(function (btn) {
            const ctrl = btn.getAttribute('aria-controls') || '';
            const icoBox = btn.querySelector('.ng-ico');
            if (icoBox && ICONS[ctrl] && !icoBox.querySelector('.corp-svg')) {
                icoBox.innerHTML = svgHtml(ctrl);
            }
            bindItemSpotlight(btn);
        });
    }

    /* Decora cabecera y pie (logo, botón colapsar, ajustes y salir) */
    function decorateShell() {
        const drawer = getDrawer();
        if (!drawer) return;

        const brand = drawer.querySelector('.rail-brand');
        const logo = drawer.querySelector('.rail-logo');
        if (logo && !logo.dataset.corpReady) {
            logo.dataset.corpReady = '1';
            logo.innerHTML = svgHtml('brand');
            logo.addEventListener('click', function () {
                if (!isDesktop()) return;
                if (drawer.classList.contains('corp-expanded')) {
                    collapseSidebar(true);
                } else {
                    suppressHoverUntilLeave = false;
                    expandSidebar();
                }
            });
        }

        if (brand && !document.getElementById('corp-rail-toggle')) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'corp-rail-toggle';
            btn.title = 'Colapsar menú';
            btn.setAttribute('aria-label', 'Colapsar menú');
            btn.innerHTML = svgHtml('collapse');
            btn.addEventListener('click', function (e) {
                e.stopPropagation();
                collapseSidebar(true);
            });
            brand.appendChild(btn);
        }

        const settingsBtn = document.getElementById('sidebar-settings-btn');
        if (settingsBtn && !settingsBtn.dataset.corpReady) {
            settingsBtn.dataset.corpReady = '1';
            settingsBtn.innerHTML = svgHtml('settings');
            settingsBtn.addEventListener('click', function () {
                collapseSidebar(true);
            });
        }

        const logoutBtn = drawer.querySelector('.rail-foot button[onclick*="logoutSession"]');
        if (logoutBtn && !logoutBtn.dataset.corpReady) {
            logoutBtn.dataset.corpReady = '1';
            logoutBtn.innerHTML = svgHtml('logout') + ' <span>Salir</span>';
        }
    }

    /* Control de hover automático en escritorio, grupos y cierre al seleccionar */
    function bindInteractions() {
        const drawer = getDrawer();
        const nav = document.getElementById('sidebar-nav-list');
        if (!drawer || !nav) return;

        /* Apertura automática al pasar el cursor (solo en versión web con mouse) */
        drawer.addEventListener('mouseenter', function () {
            if (!hasFinePointer()) return;
            if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
            if (suppressHoverUntilLeave || drawer.classList.contains('corp-expanded')) return;
            hoverOpenTimer = setTimeout(function () {
                expandSidebar();
            }, 70);
        });

        /* Seguimiento global del cursor en la barra para la iluminación suave y desbloqueo post-clic */
        drawer.addEventListener('mousemove', function (e) {
            if (!hasFinePointer()) return;
            const r = drawer.getBoundingClientRect();
            drawer.style.setProperty('--corp-mx', Math.round(e.clientX - r.left) + 'px');
            drawer.style.setProperty('--corp-my', Math.round(e.clientY - r.top) + 'px');
        }, { passive: true });

        /* Cierre automático al retirar el cursor de la barra */
        drawer.addEventListener('mouseleave', function () {
            suppressHoverUntilLeave = false;
            if (!hasFinePointer()) return;
            if (hoverOpenTimer) { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; }
            if (!drawer.classList.contains('corp-expanded')) return;
            hoverCloseTimer = setTimeout(function () {
                collapseSidebar(false);
            }, 180);
        });

        /* Clics en grupos y módulos */
        nav.addEventListener('click', function (e) {
            const groupBtn = e.target.closest('.nav-group-btn');
            if (groupBtn) {
                const group = groupBtn.closest('.nav-group');
                if (isDesktop() && !drawer.classList.contains('corp-expanded')) {
                    e.preventDefault();
                    e.stopPropagation();
                    suppressHoverUntilLeave = false;
                    expandSidebar();
                    nav.querySelectorAll('.nav-group').forEach(function (g) {
                        const open = g === group;
                        g.classList.toggle('open', open);
                        const b = g.querySelector('.nav-group-btn');
                        if (b) b.setAttribute('aria-expanded', String(open));
                    });
                    return;
                }
                setTimeout(function () {
                    if (group && group.classList.contains('open')) {
                        nav.querySelectorAll('.nav-group').forEach(function (g) {
                            if (g !== group && g.classList.contains('open')) {
                                g.classList.remove('open');
                                const b = g.querySelector('.nav-group-btn');
                                if (b) b.setAttribute('aria-expanded', 'false');
                            }
                        });
                    }
                }, 0);
                return;
            }

            const link = e.target.closest('a[data-tab]');
            if (link && isDesktop()) {
                collapseSidebar(true);
            }
        }, true);

        /* Cerrar al hacer clic fuera en pantallas táctiles grandes (tablets horizontales >= 1024px) */
        document.addEventListener('click', function (e) {
            if (!isDesktop() || !drawer.classList.contains('corp-expanded')) return;
            if (!drawer.contains(e.target)) {
                collapseSidebar(false);
            }
        });

        /* Cerrar con tecla Escape */
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && drawer.classList.contains('corp-expanded')) {
                collapseSidebar(true);
            }
        });

        window.addEventListener('resize', function () {
            if (!isDesktop()) {
                suppressHoverUntilLeave = false;
                collapseSidebar(false);
            }
        });
    }

    function init() {
        decorateShell();
        decorateNavList();
        bindInteractions();

        const nav = document.getElementById('sidebar-nav-list');
        if (nav) {
            new MutationObserver(function () {
                decorateNavList();
            }).observe(nav, { childList: true });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
