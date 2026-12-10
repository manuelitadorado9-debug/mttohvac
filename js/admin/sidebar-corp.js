(function () {
    'use strict';

    /* Emblema principal HVAC: turbina circular en azul eléctrico y cian (membrete corporativo) */
    const BRAND_SVG = '<svg class="corp-brand-svg" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
        '<circle cx="16" cy="16" r="12.2" stroke="currentColor" stroke-width="2.1"/>' +
        '<g>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(0.0 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(51.43 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(102.86 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(154.29 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(205.71 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(257.14 16 16)"/>' +
        '<path d="M16 13.6 C17.6 11.4 19.8 9.2 18.6 6.4 C17.4 5.7 15.6 6.3 14.9 7.8 C14.1 9.5 14.6 11.8 15.2 13.7 Z" fill="currentColor" transform="rotate(308.57 16 16)"/>' +
        '</g>' +
        '<circle cx="16" cy="16" r="2.4" fill="currentColor"/>' +
        '</svg>';

    /* Iconografía corporativa con relleno tonal sutil (.corp-tone) + trazo nítido 1.9px:
       alta visibilidad sobre fondo oscuro sin estética artificial de IA */
    const ICONS = {
        'collapse': '<rect class="corp-tone" width="6" height="18" x="3" y="3" rx="1"/><rect width="18" height="18" x="3" y="3" rx="2.5"/><path d="M9 3v18"/><path d="m15.5 15-3-3 3-3"/>',
        'settings': '<circle class="corp-tone" cx="12" cy="12" r="3.5"/><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
        'logout': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',

        /* Grupos desplegables */
        'nav-sub-gestion': '<path class="corp-tone" d="M3 7.5 12 3l9 4.5L12 12 3 7.5Z"/><path d="M3 7.5 12 3l9 4.5L12 12 3 7.5Z"/><path d="m3 12.5 9 4.5 9-4.5"/><path d="m3 17 9 4.5 9-4.5"/>',
        'nav-sub-plan': '<rect class="corp-tone" x="3" y="4" width="18" height="5" rx="2"/><rect width="18" height="17" x="3" y="4" rx="2.5"/><line x1="16" x2="16" y1="2.5" y2="6"/><line x1="8" x2="8" y1="2.5" y2="6"/><line x1="3" x2="21" y1="9.5" y2="9.5"/><path d="M8 14h3M13 14h3M8 17.5h5"/>',
        'nav-sub-nomina': '<rect class="corp-tone" x="2.5" y="5" width="19" height="14" rx="2.5"/><rect width="19" height="14" x="2.5" y="5" rx="2.5"/><line x1="2.5" x2="21.5" y1="9.5" y2="9.5"/><path d="M6.5 14.5h4M14.5 14.5h3"/>',

        /* Módulos principales y submódulos */
        'admin-dashboard': '<rect class="corp-tone" width="7.5" height="9.5" x="3" y="3" rx="1.8"/><rect width="7.5" height="9.5" x="3" y="3" rx="1.8"/><rect width="7.5" height="5.5" x="13.5" y="3" rx="1.8"/><rect class="corp-tone" width="7.5" height="9.5" x="13.5" y="11.5" rx="1.8"/><rect width="7.5" height="9.5" x="13.5" y="11.5" rx="1.8"/><rect width="7.5" height="5.5" x="3" y="15.5" rx="1.8"/>',
        'admin-clients': '<path class="corp-tone" d="M5 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16H5Z"/><path d="M5 21V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v16"/><path d="M16 10h3a2 2 0 0 1 2 2v9"/><path d="M3 21h18"/><path d="M8.5 7.5h4M8.5 11.5h4M8.5 15.5h4"/>',
        'admin-equipment': '<rect class="corp-tone" x="3" y="4" width="18" height="16" rx="2.5"/><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="10" cy="12" r="4.2"/><circle cx="10" cy="12" r="1.3"/><path d="M10 7.8v1.6M10 14.6v1.6M5.8 12h1.6M12.6 12h1.6"/><line x1="17" x2="18.5" y1="8.5" y2="8.5"/><line x1="17" x2="18.5" y1="12" y2="12"/><line x1="17" x2="18.5" y1="15.5" y2="15.5"/>',
        'admin-users': '<circle class="corp-tone" cx="9.5" cy="7.5" r="3.8"/><path class="corp-tone" d="M3 20v-1.5A4.5 4.5 0 0 1 7.5 14h4a4.5 4.5 0 0 1 4.5 4.5V20H3Z"/><circle cx="9.5" cy="7.5" r="3.8"/><path d="M3 20v-1.5A4.5 4.5 0 0 1 7.5 14h4a4.5 4.5 0 0 1 4.5 4.5V20"/><path d="M16.5 4.2a3.5 3.5 0 0 1 0 6.6"/><path d="M21 20v-1.3a4 4 0 0 0-2.8-3.8"/>',
        'admin-planning': '<rect class="corp-tone" x="3" y="4" width="18" height="5" rx="2"/><rect width="18" height="17" x="3" y="4" rx="2.5"/><line x1="16" x2="16" y1="2.5" y2="6"/><line x1="8" x2="8" y1="2.5" y2="6"/><line x1="3" x2="21" y1="9.5" y2="9.5"/><path d="m9 15.2 2.1 2.1 4.2-4.2"/>',
        'admin-staff-prog': '<circle class="corp-tone" cx="8.5" cy="8" r="3.2"/><path class="corp-tone" d="M2.5 19.5v-1.2a4.3 4.3 0 0 1 4.3-4.3h3.4a4.3 4.3 0 0 1 4.3 4.3v1.2H2.5Z"/><circle cx="8.5" cy="8" r="3.2"/><path d="M2.5 19.5v-1.2a4.3 4.3 0 0 1 4.3-4.3h3.4a4.3 4.3 0 0 1 4.3 4.3v1.2"/><circle cx="16.8" cy="8.5" r="2.4"/><path d="M16.5 14.3a3.7 3.7 0 0 1 5 3.4v1.8"/>',
        'admin-agenda': '<rect class="corp-tone" x="5" y="4" width="14" height="17" rx="2.2"/><path d="M9 4h6a1 1 0 0 0 0-2H9a1 1 0 0 0 0 2Z"/><path d="M8 3H6.8A1.8 1.8 0 0 0 5 4.8v14.4A1.8 1.8 0 0 0 6.8 21h10.4a1.8 1.8 0 0 0 1.8-1.8V4.8A1.8 1.8 0 0 0 17.2 3H16"/><path d="m8.5 11 1.3 1.3 2.5-2.5M14.5 11h1.5M8.5 16l1.3 1.3 2.5-2.5M14.5 16h1.5"/>',
        'admin-caja': '<rect class="corp-tone" x="3" y="6.5" width="18" height="13.5" rx="2.5"/><path d="M19 6.5V5.2A1.7 1.7 0 0 0 17.3 3.5H5.5A2.5 2.5 0 0 0 3 6v11.5A2.5 2.5 0 0 0 5.5 20h13a2.5 2.5 0 0 0 2.5-2.5V9A2.5 2.5 0 0 0 18.5 6.5H4"/><path d="M16.5 13.2h4.5"/><circle cx="16.5" cy="13.2" r="1"/>',
        'admin-history': '<circle class="corp-tone" cx="12.5" cy="12" r="8"/><path d="M3.5 12a9 9 0 1 0 2.6-6.3L3.5 8.2"/><path d="M3.5 3.8v4.5H8"/><path d="M12.5 7.5v4.8l3.3 2"/>',
        'admin-attendance': '<path class="corp-tone" d="M19.5 10.2c0 5.4-7.5 11.3-7.5 11.3S4.5 15.6 4.5 10.2a7.5 7.5 0 1 1 15 0Z"/><path d="M19.5 10.2c0 5.4-7.5 11.3-7.5 11.3S4.5 15.6 4.5 10.2a7.5 7.5 0 1 1 15 0Z"/><circle cx="12" cy="10" r="2.6"/>',
        'admin-tools': '<rect class="corp-tone" x="2.5" y="7.5" width="19" height="12.5" rx="2.5"/><rect width="19" height="12.5" x="2.5" y="7.5" rx="2.5"/><path d="M15.5 7.5V5.2A1.7 1.7 0 0 0 13.8 3.5h-3.6A1.7 1.7 0 0 0 8.5 5.2v2.3"/><line x1="2.5" x2="21.5" y1="12.5" y2="12.5"/><line x1="12" x2="12" y1="11" y2="14"/>',
        'admin-transports': '<path class="corp-tone" d="M3 7.5A1.5 1.5 0 0 1 4.5 6h9.5v10H3V7.5Z"/><path d="M3 16V7.5A1.5 1.5 0 0 1 4.5 6H14v10"/><path d="M14 9h3.6l3.4 3.6V16h-7V9Z"/><circle cx="7.2" cy="16.8" r="2.2"/><circle cx="17.2" cy="16.8" r="2.2"/><line x1="9.4" x2="15" y1="16.5" y2="16.5"/>',
        'admin-overtime': '<circle class="corp-tone" cx="11.5" cy="12.5" r="8"/><path d="M19.3 11A8 8 0 1 1 14 4.9"/><polyline points="11.5 8 11.5 12.5 14.5 14.2"/><path d="M19 3.5v4.5M16.75 5.75h4.5"/>',
        'admin-billing': '<path class="corp-tone" d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8L14 2.5Z"/><path d="M14 2.5H6.5A2 2 0 0 0 4.5 4.5v15a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V8L14 2.5Z"/><polyline points="14 2.5 14 8 19.5 8"/><path d="M8.5 12.5h7M8.5 16.2h5"/>',
        'admin-financial': '<rect class="corp-tone" x="4" y="13" width="3.5" height="7" rx="1"/><rect class="corp-tone" x="10.25" y="9" width="3.5" height="11" rx="1"/><rect class="corp-tone" x="16.5" y="5" width="3.5" height="15" rx="1"/><rect x="4" y="13" width="3.5" height="7" rx="1"/><rect x="10.25" y="9" width="3.5" height="11" rx="1"/><rect x="16.5" y="5" width="3.5" height="15" rx="1"/>'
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

    function decorateShell() {
        const drawer = getDrawer();
        if (!drawer) return;

        const brand = drawer.querySelector('.rail-brand');
        const logo = drawer.querySelector('.rail-logo');
        if (logo && !logo.dataset.corpReady) {
            logo.dataset.corpReady = '1';
            logo.innerHTML = BRAND_SVG;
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

    function bindInteractions() {
        const drawer = getDrawer();
        const nav = document.getElementById('sidebar-nav-list');
        if (!drawer || !nav) return;

        drawer.addEventListener('mouseenter', function () {
            if (!hasFinePointer()) return;
            if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
            if (suppressHoverUntilLeave || drawer.classList.contains('corp-expanded')) return;
            hoverOpenTimer = setTimeout(function () {
                expandSidebar();
            }, 65);
        });

        drawer.addEventListener('mousemove', function (e) {
            if (!hasFinePointer()) return;
            const r = drawer.getBoundingClientRect();
            drawer.style.setProperty('--corp-mx', Math.round(e.clientX - r.left) + 'px');
            drawer.style.setProperty('--corp-my', Math.round(e.clientY - r.top) + 'px');
        }, { passive: true });

        drawer.addEventListener('mouseleave', function () {
            suppressHoverUntilLeave = false;
            if (!hasFinePointer()) return;
            if (hoverOpenTimer) { clearTimeout(hoverOpenTimer); hoverOpenTimer = null; }
            if (!drawer.classList.contains('corp-expanded')) return;
            hoverCloseTimer = setTimeout(function () {
                collapseSidebar(false);
            }, 180);
        });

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

        document.addEventListener('click', function (e) {
            if (!isDesktop() || !drawer.classList.contains('corp-expanded')) return;
            if (!drawer.contains(e.target)) {
                collapseSidebar(false);
            }
        });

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
