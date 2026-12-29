/* Cargo Admin Console — static single-page app (no build step).
   Talks to the Cargo API on the same origin under /api/v1. */
(() => {
  'use strict';

  // ------------------------------------------------------------------ constants

  const API = '/api/v1';
  const STAFF_ROLES = ['ADMIN', 'SUPPORT', 'OPS'];
  const AUTO_REFRESH_MS = 5 * 60 * 1000;
  const SESSION_KEY = 'cargo_admin_session';
  const ENV_LABEL = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'Local' : 'Live';

  const BOOKING_STATUSES = ['REQUESTED', 'ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'COMPLETED', 'CANCELLED', 'EXPIRED'];
  const DRIVER_STATUSES = ['PENDING', 'SUBMITTED', 'IN_REVIEW', 'APPROVED', 'REJECTED'];
  const DISPUTE_STATUSES = ['OPEN', 'UNDER_REVIEW', 'RESOLVED'];
  const REFUND_STATUSES = ['PENDING', 'PROCESSED', 'REJECTED'];

  const STATUS_META = {
    APPROVED: ['Approved', 'success'],
    REJECTED: ['Rejected', 'danger'],
    PENDING: ['Pending', 'warning'],
    SUBMITTED: ['Waiting for approval', 'warning'],
    IN_REVIEW: ['In review', 'info'],
    REQUESTED: ['Requested', 'warning'],
    ACCEPTED: ['Accepted', 'info'],
    EN_ROUTE_TO_PICKUP: ['On the way', 'info'],
    ARRIVED_PICKUP: ['At pickup', 'info'],
    IN_TRANSIT: ['In transit', 'info'],
    COMPLETED: ['Completed', 'success'],
    CANCELLED: ['Cancelled', 'danger'],
    EXPIRED: ['Expired', 'neutral'],
    OPEN: ['Open', 'warning'],
    UNDER_REVIEW: ['Under review', 'info'],
    RESOLVED: ['Resolved', 'success'],
    PROCESSED: ['Processed', 'success'],
  };

  const REFUND_MODE_LABEL = {
    AUTO: 'Automatic',
    MANUAL: 'Manual review',
    AUTO_SLA_PARTIAL: 'Auto partial (SLA)',
  };

  const REFUND_REASON_LABEL = {
    rider_cancelled: 'Cancelled by rider',
    driver_cancelled: 'Cancelled by driver',
    dispute_refund: 'Dispute refund',
    sla_auto: 'SLA auto refund',
  };

  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    drivers: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    bookings: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    disputes: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v4"/><path d="M12 15h.01"/>',
    refunds: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
    rates: '<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
    config: '<line x1="21" x2="14" y1="4" y2="4"/><line x1="10" x2="3" y1="4" y2="4"/><line x1="21" x2="12" y1="12" y2="12"/><line x1="8" x2="3" y1="12" y2="12"/><line x1="21" x2="16" y1="20" y2="20"/><line x1="12" x2="3" y1="20" y2="20"/><line x1="14" x2="14" y1="2" y2="6"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="16" x2="16" y1="18" y2="22"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
    menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  };

  const NAV = [
    { path: '/dashboard', label: 'Dashboard', icon: 'dashboard', roles: ['ADMIN', 'SUPPORT', 'OPS'] },
    { path: '/drivers', label: 'Drivers', icon: 'drivers', roles: ['ADMIN', 'OPS'] },
    { path: '/bookings', label: 'Bookings', icon: 'bookings', roles: ['ADMIN', 'SUPPORT'] },
    { path: '/disputes', label: 'Disputes', icon: 'disputes', roles: ['ADMIN', 'SUPPORT'] },
    { path: '/refunds', label: 'Refunds', icon: 'refunds', roles: ['ADMIN'] },
    { path: '/rate-cards', label: 'Rate Cards', icon: 'rates', roles: ['ADMIN'] },
    { path: '/config', label: 'Config', icon: 'config', roles: ['ADMIN', 'OPS'] },
    { path: '/assistant', label: 'Assistant', icon: 'disputes', roles: ['ADMIN', 'SUPPORT', 'OPS'] },
  ];

  const CONFIG_GROUPS = [
    {
      title: 'Cancellation & windows',
      items: [
        ['cancel_free_window_seconds', 'Free cancellation window', 'seconds'],
        ['estimate_validity_seconds', 'Fare estimate validity', 'seconds'],
        ['dispute_window_hours', 'Dispute window after trip', 'hours'],
        ['dispute_sla_hours', 'Dispute response SLA', 'hours'],
        ['refund_sla_hours', 'Refund review SLA', 'hours'],
      ],
    },
    {
      title: 'Pricing policy',
      items: [
        ['waiting_grace_minutes', 'Free waiting grace', 'minutes'],
        ['waiting_rate_per_minute_cents', 'Waiting charge after grace', 'cents per minute'],
        ['refund_auto_partial_base_fare_pct', 'Auto partial refund after SLA', '% of base fare'],
        ['reestimate_eta_delta_minutes', 'Re-estimate ETA change', 'minutes'],
        ['reestimate_route_deviation_km', 'Re-estimate route deviation', 'km'],
      ],
    },
    {
      title: 'Dispatch & matching',
      items: [
        ['offer_ttl_seconds', 'Driver offer time limit', 'seconds'],
        ['match_timeout_seconds', 'Driver search timeout', 'seconds'],
        ['arrival_geofence_meters', 'Arrival distance', 'metres'],
        ['driver_inactivity_minutes', 'Driver inactivity before skip', 'minutes'],
        ['driver_min_rating', 'Minimum driver rating', 'stars'],
        ['driver_min_rating_count', 'Trips before rating check', 'trips'],
      ],
    },
    {
      title: 'Tracking',
      items: [
        ['tracking_interval_en_route_seconds', 'Location update while on the way', 'seconds'],
        ['tracking_interval_in_transit_seconds', 'Location update in transit', 'seconds'],
        ['eta_refresh_seconds', 'ETA refresh', 'seconds'],
      ],
    },
    {
      title: 'Safety',
      items: [['max_emergency_contacts', 'Maximum emergency contacts', 'contacts']],
    },
    {
      title: 'AI assistant',
      items: [
        ['chatbot_rate_limit_user_per_min', 'Questions per minute for riders and drivers', 'per minute'],
        ['chatbot_rate_limit_staff_per_min', 'Questions per minute for staff', 'per minute'],
        ['chatbot_confidence_threshold', 'Answer confidence gate', '0 to 1'],
        ['chatbot_top_k', 'Policy chunks given to the model', 'chunks'],
        ['chatbot_llm_timeout_ms', 'Model timeout', 'ms'],
        ['chatbot_embedding_timeout_ms', 'Embedding timeout', 'ms'],
      ],
    },
  ];

  // ------------------------------------------------------------------ state

  const state = {
    user: null,
    renderToken: 0,
    refreshTimer: null,
    loginTimer: null,
    flashNotice: '',
    refocusSearch: false,
    lastTouch: 0,
  };

  const session = {
    load() {
      try {
        return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      } catch {
        return null;
      }
    },
    save(value) {
      try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(value));
      } catch {
        /* storage may be disabled; the user will sign in again on reload */
      }
    },
    clear() {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        /* ignore */
      }
    },
  };

  // ------------------------------------------------------------------ DOM helpers

  function append(node, children) {
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    }
  }

  function h(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'html') node.innerHTML = value; // static, trusted icon markup only
        else if (key === 'value') node.value = value;
        else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly') node[key] = Boolean(value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    append(node, children);
    return node;
  }

  function icon(name) {
    const span = document.createElement('span');
    span.className = 'icon-wrap';
    span.style.display = 'inline-flex';
    span.innerHTML =
      `<svg class="icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`;
    return span.firstChild;
  }

  function chip(status) {
    const meta = STATUS_META[status] || [humanize(status), 'neutral'];
    return h('span', { class: 'chip chip-' + meta[1] }, meta[0]);
  }

  function humanize(value) {
    if (!value) return '—';
    const text = String(value).replace(/_/g, ' ').toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  // ------------------------------------------------------------------ formatting

  function fmtMoney(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return (n * 100).toFixed(1).replace(/\.0$/, '') + '%';
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fmtClock(date) {
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function slaInfo(dueIso) {
    if (!dueIso) return null;
    const diff = new Date(dueIso).getTime() - Date.now();
    if (Number.isNaN(diff)) return null;
    const absH = Math.abs(diff) / 3600000;
    if (diff < 0) {
      const text = absH >= 1 ? `Overdue by ${Math.round(absH)} h` : `Overdue by ${Math.max(1, Math.round(-diff / 60000))} min`;
      return { text, tone: 'danger' };
    }
    if (absH >= 1) return { text: `Due in ${Math.round(absH)} h`, tone: absH < 6 ? 'warning' : 'info' };
    return { text: `Due in ${Math.max(1, Math.round(diff / 60000))} min`, tone: 'warning' };
  }

  function slaChip(dueIso) {
    const info = slaInfo(dueIso);
    if (!info) return h('span', { class: 'cell-sub' }, '—');
    return h('span', { class: 'chip chip-' + info.tone }, info.text);
  }

  function shortId(id) {
    if (!id) return '—';
    const s = String(id);
    return s.length > 14 ? s.slice(0, 12) + '…' : s;
  }

  // ------------------------------------------------------------------ toast + errors

  function toast(message, tone = 'success') {
    const region = document.getElementById('toast-region');
    if (!region) return;
    const node = h('div', { class: 'toast toast-' + tone }, icon(tone === 'error' ? 'alert' : 'check'), h('span', {}, message));
    region.replaceChildren(node);
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => {
      node.classList.add('out');
      setTimeout(() => {
        if (node.parentNode) node.remove();
      }, 220);
    }, 4200);
  }

  function makeError(code, message, status) {
    const err = new Error(message);
    err.code = code;
    err.status = status;
    return err;
  }

  function loadingBlock(text = 'Loading…') {
    return h('div', { class: 'loading-block', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
  }

  function errorBlock(err, onRetry) {
    return h(
      'div',
      { class: 'error-block', role: 'alert' },
      h('div', { class: 'error-text' }, icon('alert'), h('span', {}, err && err.message ? err.message : 'Something went wrong. Please try again.')),
      onRetry ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: onRetry }, icon('refresh'), 'Retry') : null,
    );
  }

  function emptyBlock(title, text, actionLabel, onAction) {
    return h(
      'div',
      { class: 'empty-state' },
      h('div', { class: 'empty-icon', 'aria-hidden': 'true' }, icon('info')),
      h('h3', {}, title),
      h('p', {}, text),
      actionLabel ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: onAction }, actionLabel) : null,
    );
  }

  // ------------------------------------------------------------------ API client

  let refreshing = null;

  async function api(path, opts = {}) {
    const { method = 'GET', body, retry = true } = opts;
    const s = session.load();
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (s && s.access) headers.Authorization = 'Bearer ' + s.access;

    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch {
      throw makeError('NETWORK_ERROR', 'Cannot reach the server. Check that the API is running, then try again.', 0);
    }

    if (res.status === 401) {
      if (s && s.refresh && retry) {
        const ok = await tryRefresh();
        if (ok) return api(path, { ...opts, retry: false });
      }
      if (s) signOut('Your session has ended. Sign in again.');
      throw makeError('UNAUTHENTICATED', 'Your session has ended. Sign in again.', 401);
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const err = makeError(e.code || 'HTTP_' + res.status, e.message || 'Something went wrong. Please try again.', res.status);
      err.details = e.details;
      throw err;
    }
    return data;
  }

  async function tryRefresh() {
    if (refreshing) return refreshing;
    const s = session.load();
    if (!s || !s.refresh) return false;
    refreshing = (async () => {
      try {
        const res = await fetch(API + '/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: s.refresh }),
        });
        if (!res.ok) return false;
        const data = await res.json();
        const next = session.load() || s;
        next.access = data.access_token;
        next.refresh = data.refresh_token;
        next.lastActivity = Date.now();
        session.save(next);
        return true;
      } catch {
        return false;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  function signOut(notice) {
    const s = session.load();
    if (s && s.refresh) {
      fetch(API + '/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: s.refresh }),
      }).catch(() => {});
    }
    session.clear();
    state.user = null;
    state.flashNotice = notice || '';
    stopAutoRefresh();
    if (state.loginTimer) {
      clearInterval(state.loginTimer);
      state.loginTimer = null;
    }
    if (location.hash === '#/login') render();
    else location.hash = '#/login';
  }

  // ------------------------------------------------------------------ routing

  function currentPath() {
    const raw = location.hash.replace(/^#/, '');
    return raw.split('?')[0] || '';
  }

  function currentQuery() {
    const i = location.hash.indexOf('?');
    return new URLSearchParams(i === -1 ? '' : location.hash.slice(i + 1));
  }

  function navigate(hash) {
    if (location.hash === hash) render();
    else location.hash = hash;
  }

  function updateQuery(key, value) {
    const q = currentQuery();
    if (value === null || value === undefined || value === '') q.delete(key);
    else q.set(key, value);
    const qs = q.toString();
    navigate('#' + (currentPath() || '/dashboard') + (qs ? '?' + qs : ''));
  }

  function stopAutoRefresh() {
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  function closeSidebar() {
    const sidebar = document.getElementById('sidebar');
    const scrim = document.getElementById('scrim');
    if (sidebar) sidebar.classList.remove('open');
    if (scrim) scrim.classList.remove('show');
  }

  function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const scrim = document.getElementById('scrim');
    if (!sidebar) return;
    const open = sidebar.classList.toggle('open');
    if (scrim) scrim.classList.toggle('show', open);
    const first = sidebar.querySelector('.nav-item');
    if (open && first) first.focus();
  }

  function buildShell(activePath, title, content, user) {
    const navItems = NAV.filter((n) => n.roles.includes(user.role)).map((n) =>
      h('a', { class: 'nav-item' + (n.path === activePath ? ' active' : ''), href: '#' + n.path, 'aria-current': n.path === activePath ? 'page' : null },
        icon(n.icon), h('span', {}, n.label)),
    );
    return h(
      'div',
      { class: 'layout' },
      h('div', { class: 'scrim', id: 'scrim', onclick: closeSidebar }),
      h('aside', { class: 'sidebar', id: 'sidebar', 'aria-label': 'Main navigation' },
        h('a', { class: 'brand', href: '#/dashboard', 'aria-label': 'Cargo_Way_To_Home dashboard' },
          h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
          h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'Admin Console'))),
        h('nav', { class: 'nav' }, navItems),
        h('div', { class: 'sidebar-foot' },
          h('a', { class: 'nav-item', href: '/' }, icon('home'), h('span', {}, 'All apps')),
          h('div', { class: 'env-badge' }, ENV_LABEL.toUpperCase()),
          h('div', {}, h('div', { class: 'who-name' }, user.full_name || 'Staff'), h('div', { class: 'who-role' }, user.role))),
      ),
      h('div', { class: 'main' },
        h('header', { class: 'topbar' },
          h('button', { class: 'icon-btn menu-btn', type: 'button', 'aria-label': 'Open menu', 'aria-controls': 'sidebar', onclick: toggleSidebar }, icon('menu')),
          h('div', { class: 'topbar-title' }, title),
          h('div', { class: 'topbar-right' },
            h('span', { class: 'env-chip' }, ENV_LABEL),
            h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => signOut() }, icon('logout'), 'Sign out'))),
        h('main', { class: 'content', id: 'main-content', tabindex: '-1' }, content),
      ),
    );
  }

  function render() {
    stopAutoRefresh();
    window.scrollTo(0, 0);
    const app = document.getElementById('app');
    if (!app) return;
    state.renderToken += 1;

    let s = session.load();
    let path = currentPath();

    if (s && (!s.user || !STAFF_ROLES.includes(s.user.role))) {
      session.clear();
      s = null;
    }
    state.user = s ? s.user : null;

    if (!s) {
      if (path !== '/login') {
        location.replace('#/login');
        return;
      }
      renderLogin(state.flashNotice);
      state.flashNotice = '';
      return;
    }

    if (!path || path === '/' || path === '/login') {
      location.replace('#/dashboard');
      return;
    }
    const route = ROUTES[path];
    if (!route) {
      location.replace('#/dashboard');
      return;
    }

    document.title = `${route.title} · Cargo_Way_To_Home Admin Console`;
    const content = h('div', { class: 'content-inner' });
    app.replaceChildren(buildShell(path, route.title, content, s.user));
    closeSidebar();

    if (!route.roles.includes(s.user.role)) {
      content.replaceChildren(
        h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'No access'), h('p', { class: 'page-sub' }, 'Your role does not have access to this page.'))),
      );
      return;
    }
    route.view(content, currentQuery());
  }

  // ------------------------------------------------------------------ form helpers

  function field(label, control, hint) {
    if (!control.id) control.id = 'f_' + Math.random().toString(36).slice(2, 9);
    const hintId = hint ? control.id + '_hint' : null;
    if (hintId) control.setAttribute('aria-describedby', hintId);
    return h('div', { class: 'field' },
      h('label', { for: control.id }, label),
      control,
      hint ? h('p', { class: 'hint', id: hintId }, hint) : null);
  }

  function select(options, value, attrs = {}) {
    const node = h('select', { ...attrs, value: null });
    for (const [val, label] of options) {
      node.appendChild(h('option', { value: val, selected: String(val) === String(value ?? '') }, label));
    }
    if (value !== undefined && value !== null) node.value = String(value);
    return node;
  }

  // Filter bar: a status (or other) select and an optional search box, both kept in the URL.
  function filterBar(params, { selectKey, selectLabel, options, searchKey, searchPlaceholder }) {
    const bar = h('div', { class: 'filter-bar' });
    if (selectKey && options) {
      const sel = select(options, params.get(selectKey) || '', { 'aria-label': selectLabel, class: 'select' });
      sel.addEventListener('change', () => updateQuery(selectKey, sel.value));
      bar.appendChild(h('label', { class: 'filter-label' }, selectLabel, sel));
    }
    if (searchKey) {
      const input = h('input', {
        class: 'input input-search',
        type: 'search',
        'aria-label': searchPlaceholder || 'Search',
        placeholder: searchPlaceholder || 'Search',
        value: params.get(searchKey) || '',
      });
      let debounce;
      input.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => {
          state.refocusSearch = true;
          updateQuery(searchKey, input.value.trim());
        }, 350);
      });
      bar.appendChild(input);
    }
    return bar;
  }

  function restoreSearchFocus(root) {
    if (!state.refocusSearch) return;
    state.refocusSearch = false;
    const input = root.querySelector('.input-search');
    if (input) {
      input.focus();
      const len = input.value.length;
      try {
        input.setSelectionRange(len, len);
      } catch {
        /* not all input types support selection ranges */
      }
    }
  }

  // ------------------------------------------------------------------ dialogs

  let dialogState = null;

  function closeDialog() {
    if (!dialogState) return;
    document.removeEventListener('keydown', dialogState.onKeydown, true);
    const root = document.getElementById('modal-root');
    if (root) root.replaceChildren();
    document.body.classList.remove('dialog-open');
    const previous = dialogState.previousFocus;
    dialogState = null;
    if (previous && typeof previous.focus === 'function' && document.body.contains(previous)) {
      try {
        previous.focus();
      } catch {
        /* ignore */
      }
    }
  }

  function openDialog({ title, description, content, submitLabel, tone = 'primary', cancelLabel = 'Cancel', onSubmit, initialFocus }) {
    closeDialog();
    const previousFocus = document.activeElement;
    const errorBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const submitBtn = h('button', { class: 'btn ' + (tone === 'danger' ? 'btn-danger' : 'btn-primary'), type: 'submit' }, submitLabel);
    const cancelBtn = h('button', { class: 'btn btn-ghost', type: 'button', onclick: closeDialog }, cancelLabel);
    const form = h('form', { class: 'dialog-form', novalidate: '' },
      description ? h('p', { class: 'dialog-desc' }, description) : null,
      content || null,
      errorBox,
      h('div', { class: 'dialog-actions' }, cancelBtn, submitBtn));
    const dialog = h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dialog-title', tabindex: '-1' },
      h('h2', { id: 'dialog-title' }, title),
      form);
    const modal = h('div', { class: 'modal' }, h('div', { class: 'modal-backdrop', onclick: closeDialog }), dialog);

    const focusables = () =>
      Array.from(dialog.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')).filter(
        (el) => !el.disabled && el.offsetParent !== null,
      );

    const onKeydown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (!submitBtn.disabled) closeDialog();
        return;
      }
      if (ev.key === 'Tab') {
        const items = focusables();
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (ev.shiftKey && document.activeElement === first) {
          ev.preventDefault();
          last.focus();
        } else if (!ev.shiftKey && document.activeElement === last) {
          ev.preventDefault();
          first.focus();
        }
      }
    };

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      errorBox.hidden = true;
      submitBtn.disabled = true;
      cancelBtn.disabled = true;
      const label = submitBtn.textContent;
      submitBtn.textContent = 'Working…';
      try {
        await onSubmit();
        closeDialog();
      } catch (err) {
        errorBox.textContent = err && err.message ? err.message : 'Something went wrong. Please try again.';
        errorBox.hidden = false;
        submitBtn.disabled = false;
        cancelBtn.disabled = false;
        submitBtn.textContent = label;
      }
    });

    dialogState = { previousFocus, onKeydown };
    document.addEventListener('keydown', onKeydown, true);
    document.body.classList.add('dialog-open');
    const root = document.getElementById('modal-root');
    if (root) root.replaceChildren(modal);
    const target = initialFocus || (focusables().find((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') || submitBtn);
    if (target) target.focus();
  }

  // ------------------------------------------------------------------ login view

  function showErr(node, message) {
    node.textContent = message;
    node.hidden = false;
  }

  function hideErr(node) {
    node.hidden = true;
    node.textContent = '';
  }

  function renderLogin(notice) {
    document.title = 'Sign in · Cargo_Way_To_Home Admin Console';
    if (state.loginTimer) {
      clearInterval(state.loginTimer);
      state.loginTimer = null;
    }

    let phone = '';

    const phoneInput = h('input', {
      id: 'login-phone', name: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel',
      value: phone, required: true, placeholder: '+91 98765 43210',
    });
    const phoneError = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const phoneSubmit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Send code');
    const phoneStep = h('form', { class: 'login-form', novalidate: '' },
      field('Phone number', phoneInput, 'Use your staff phone number with country code.'),
      phoneError,
      phoneSubmit);

    const otpInput = h('input', {
      id: 'login-otp', name: 'code', class: 'otp-input', type: 'text', inputmode: 'numeric',
      autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', required: true,
    });
    const otpError = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const otpSubmit = h('button', { class: 'btn btn-primary', type: 'submit' }, 'Verify and sign in');
    const otpSentTo = h('p', { class: 'page-sub' }, '');
    const devCodeBox = h('div', { class: 'dev-code', role: 'status', hidden: 'true' });
    const resendBtn = h('button', { class: 'link-btn', type: 'button' }, 'Resend code');
    const changeBtn = h('button', { class: 'link-btn', type: 'button' }, 'Change number');
    const otpStep = h('form', { class: 'login-form', hidden: 'true', novalidate: '' },
      otpSentTo,
      devCodeBox,
      field('6-digit code', otpInput),
      otpError,
      otpSubmit,
      h('div', { class: 'login-row' }, changeBtn, resendBtn));

    let resendSeconds = 0;
    let devCode = null;

    function startResendCountdown() {
      resendSeconds = 30;
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend code (${resendSeconds} s)`;
      if (state.loginTimer) clearInterval(state.loginTimer);
      state.loginTimer = setInterval(() => {
        resendSeconds -= 1;
        if (resendSeconds <= 0) {
          clearInterval(state.loginTimer);
          state.loginTimer = null;
          resendBtn.disabled = false;
          resendBtn.textContent = 'Resend code';
        } else {
          resendBtn.textContent = `Resend code (${resendSeconds} s)`;
        }
      }, 1000);
    }

    function showPhoneStep() {
      phoneStep.hidden = false;
      otpStep.hidden = true;
      devCode = null;
      devCodeBox.hidden = true;
      devCodeBox.replaceChildren();
      hideErr(phoneError);
      hideErr(otpError);
      phoneInput.focus();
    }

    async function requestCode() {
      hideErr(phoneError);
      hideErr(otpError);
      const btn = otpStep.hidden ? phoneSubmit : resendBtn;
      const prevLabel = btn === phoneSubmit ? 'Send code' : btn.textContent;
      btn.disabled = true;
      if (btn === phoneSubmit) phoneSubmit.textContent = 'Sending…';
      try {
        const data = await api('/auth/otp/request', { method: 'POST', body: { phone } });
        phoneStep.hidden = true;
        otpStep.hidden = false;
        otpInput.value = '';
        devCode = data && data.dev_code ? data.dev_code : null;
        if (devCode) {
          otpSentTo.textContent = 'Use the code shown below to sign in.';
          devCodeBox.replaceChildren(h('span', {}, 'Your code'), h('strong', {}, devCode));
          devCodeBox.hidden = false;
        } else {
          otpSentTo.textContent = `We sent a 6-digit code to ${phone}.`;
          devCodeBox.hidden = true;
          devCodeBox.replaceChildren();
        }
        hideErr(otpError);
        startResendCountdown();
        otpInput.focus();
      } catch (err) {
        const box = otpStep.hidden ? phoneError : otpError;
        showErr(box, err && err.message ? err.message : 'Something went wrong. Please try again.');
        if (btn === phoneSubmit) phoneSubmit.textContent = 'Send code';
      } finally {
        if (btn === phoneSubmit) {
          phoneSubmit.disabled = false;
          phoneSubmit.textContent = 'Send code';
        } else {
          btn.disabled = resendSeconds > 0;
          btn.textContent = prevLabel;
        }
      }
    }

    phoneStep.addEventListener('submit', (ev) => {
      ev.preventDefault();
      hideErr(phoneError);
      phone = phoneInput.value.trim();
      if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
        showErr(phoneError, 'Enter a phone number with country code. Example: +919876543210.');
        phoneInput.focus();
        return;
      }
      requestCode();
    });

    otpStep.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      hideErr(otpError);
      const code = otpInput.value.trim();
      if (!/^\d{6}$/.test(code)) {
        showErr(otpError, 'Enter the 6-digit code.');
        otpInput.focus();
        return;
      }
      const label = otpSubmit.textContent;
      otpSubmit.disabled = true;
      otpSubmit.textContent = 'Checking…';
      try {
        const data = await api('/auth/otp/verify', { method: 'POST', body: { phone, code } });
        if (!STAFF_ROLES.includes(data.user.role)) {
          fetch(API + '/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: data.refresh_token }),
          }).catch(() => {});
          showErr(otpError, 'This console is for admin, support and ops staff. Sign in with a staff number.');
          return;
        }
        session.save({ access: data.access_token, refresh: data.refresh_token, user: data.user, lastActivity: Date.now() });
        state.user = data.user;
        if (state.loginTimer) {
          clearInterval(state.loginTimer);
          state.loginTimer = null;
        }
        toast(`Signed in as ${data.user.full_name || data.user.role}.`);
        navigate('#/dashboard');
      } catch (err) {
        showErr(otpError, err && err.message ? err.message : 'Something went wrong. Please try again.');
      } finally {
        otpSubmit.disabled = false;
        otpSubmit.textContent = label;
      }
    });

    resendBtn.addEventListener('click', () => requestCode());
    changeBtn.addEventListener('click', () => showPhoneStep());

    const card = h('div', { class: 'login-card' },
      h('div', { class: 'login-brand' },
        h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
        h('div', {}, h('div', { class: 'brand-name', style: 'color:#0F172A' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub', style: 'color:#475569' }, 'Admin Console'))),
      h('h1', {}, 'Staff sign in'),
      h('p', { class: 'page-sub' }, 'Sign in with your staff phone number. We send a 6-digit code.'),
      phoneStep,
      otpStep,
      h('p', { class: 'login-foot' }, 'Admin, support and ops staff only. ', h('a', { href: '/' }, 'All apps')));

    const app = document.getElementById('app');
    app.replaceChildren(h('div', { class: 'login-screen' }, card));
    phoneInput.focus();
  }

  // ------------------------------------------------------------------ dashboard

  async function viewDashboard(root, params, opts = {}) {
    const token = state.renderToken;
    const silent = Boolean(opts.silent);
    if (!silent) root.replaceChildren(loadingBlock('Loading overview…'));

    let data;
    try {
      data = await api('/admin/analytics/overview');
    } catch (err) {
      if (token !== state.renderToken) return;
      if (silent) {
        toast(err.message || 'Could not refresh the overview.', 'error');
        return;
      }
      root.replaceChildren(errorBlock(err, () => viewDashboard(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const updated = new Date();
    const total = Math.max(1, data.bookings || 0);
    const open = Math.max(0, (data.bookings || 0) - (data.completed || 0) - (data.cancelled || 0) - (data.expired || 0));

    const kpi = (label, value, sub, href) => {
      const inner = [h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), sub ? h('div', { class: 'kpi-sub' }, sub) : null];
      return href
        ? h('a', { class: 'card kpi', href, style: 'text-decoration:none;color:inherit' }, inner)
        : h('div', { class: 'card kpi' }, inner);
    };

    const bar = (label, count, tone) => {
      const pct = Math.min(100, Math.round((count / total) * 100));
      return h('div', { class: 'bar-row' },
        h('span', {}, label),
        h('div', { class: 'bar-track', role: 'presentation' }, h('div', { class: 'bar-fill ' + (tone || ''), style: `width:${pct}%` })),
        h('span', { class: 'bar-count' }, String(count)));
    };

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Overview'),
        h('p', { class: 'page-sub' }, `Live snapshot of trips, drivers and money. Updated at ${fmtClock(updated)}.`)),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => viewDashboard(root, params, { silent: true }) }, icon('refresh'), 'Refresh')));

    const kpis = h('div', { class: 'kpi-grid' },
      kpi('Bookings', String(data.bookings), `${data.completed} completed · ${data.cancelled} cancelled · ${data.expired} expired`),
      kpi('Revenue captured', fmtMoney(data.revenue), 'Paid trips only'),
      kpi('Active drivers', `${data.active_drivers} / ${data.total_drivers}`, 'Online and approved'),
      kpi('Cancel rate', fmtPercent(data.cancel_rate), 'Cancelled ÷ all bookings'),
      kpi('Match success', fmtPercent(data.match_success_rate), 'Bookings with a driver'),
      kpi('Average rating', data.average_driver_rating === null || data.average_driver_rating === undefined ? '—' : Number(data.average_driver_rating).toFixed(2), 'Across all drivers'),
      kpi('Pending driver requests', String(data.pending_drivers ?? 0), 'Need admin approval', data.pending_drivers > 0 ? '#/drivers?status=SUBMITTED' : null));

    const outcomes = h('div', { class: 'card' },
      h('h2', {}, 'Booking outcomes'),
      bar('Completed', data.completed || 0, 'success'),
      bar('Cancelled', data.cancelled || 0, 'danger'),
      bar('Expired', data.expired || 0, 'neutral'),
      bar('Still open', open, 'warning'));

    const fleet = h('div', { class: 'card' },
      h('h2', {}, 'People and fleet'),
      h('dl', { class: 'kv' },
        h('div', {}, h('dt', {}, 'Riders'), h('dd', {}, String(data.riders ?? 0))),
        h('div', {}, h('dt', {}, 'Drivers online'), h('dd', {}, String(data.active_drivers ?? 0))),
        h('div', {}, h('dt', {}, 'Drivers total'), h('dd', {}, String(data.total_drivers ?? 0))),
        h('div', {}, h('dt', {}, 'Average driver rating'), h('dd', {}, data.average_driver_rating === null || data.average_driver_rating === undefined ? '—' : Number(data.average_driver_rating).toFixed(2) + ' ★'))));

    root.replaceChildren(head, kpis, h('div', { class: 'panels' }, outcomes, fleet));

    // Auto-refresh every 5 minutes while this view is on screen (TRD 13.6).
    stopAutoRefresh();
    state.refreshTimer = setInterval(() => {
      if (token === state.renderToken && currentPath() === '/dashboard') viewDashboard(root, params, { silent: true });
    }, AUTO_REFRESH_MS);
  }

  // ------------------------------------------------------------------ drivers

  async function viewDrivers(root, params) {
    const token = state.renderToken;
    const status = params.get('status') || '';
    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Drivers'),
        h('p', { class: 'page-sub' }, 'Approve or reject driver accounts before they can go online and take trips.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const filters = filterBar(params, {
      selectKey: 'status',
      selectLabel: 'Verification status',
      options: [['', 'All statuses'], ...DRIVER_STATUSES.map((x) => [x, humanize(x)])],
    });

    const body = h('div', { class: 'card table-card' }, loadingBlock('Loading drivers…'));
    root.replaceChildren(head, filters, body);

    let data;
    try {
      data = await api('/admin/drivers' + (status ? '?verification_status=' + encodeURIComponent(status) : ''));
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewDrivers(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const drivers = (data && data.drivers) || [];
    if (drivers.length === 0) {
      body.replaceChildren(emptyBlock('No drivers found', status ? 'No drivers have this verification status.' : 'Drivers appear here after they sign up.', status ? 'Show all drivers' : null, () => updateQuery('status', '')));
      return;
    }

    const table = h('table', { class: 'table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Driver'), h('th', {}, 'Vehicle'), h('th', {}, 'Capacity'), h('th', {}, 'Rating'), h('th', {}, 'Online'), h('th', {}, 'Verification'), h('th', {}, 'Actions'))),
      h('tbody', {}, drivers.map((d) =>
        h('tr', {},
          h('td', {}, h('div', { class: 'cell-main' }, d.name || 'Unnamed driver'), h('div', { class: 'cell-sub mono' }, d.phone), d.license_number ? h('div', { class: 'cell-sub' }, 'Licence ' + d.license_number) : null, h('div', { class: 'cell-sub mono' }, d.id)),
          h('td', {}, d.vehicle_number ? h('div', { class: 'cell-main' }, d.vehicle_number) : h('span', { class: 'cell-sub' }, 'No vehicle'), h('div', { class: 'cell-sub' }, d.vehicle_type === '3w' ? '3-wheeler' : d.vehicle_type === '4w' ? '4-wheeler' : '—')),
          h('td', { class: 'num' }, d.capacity_kg !== null && d.capacity_kg !== undefined ? `${d.capacity_kg} kg` : '—'),
          h('td', { class: 'num' }, `${Number(d.rating).toFixed(2)} ★`, h('div', { class: 'cell-sub' }, `${d.rating_count} ratings`)),
          h('td', {}, d.is_online ? h('span', { class: 'chip chip-success' }, 'Online') : h('span', { class: 'chip chip-neutral' }, 'Offline')),
          h('td', {}, chip(d.verification_status), d.verification_reason ? h('div', { class: 'cell-sub' }, d.verification_reason) : null),
          h('td', {},
            h('div', { class: 'actions' },
              d.verification_status !== 'APPROVED'
                ? h('button', { class: 'btn btn-approve btn-sm', type: 'button', onclick: () => confirmApproveDriver(d, root, params) }, icon('check'), 'Approve')
                : null,
              d.verification_status !== 'REJECTED'
                ? h('button', { class: 'btn btn-reject btn-sm', type: 'button', onclick: () => rejectDriver(d, root, params) }, 'Reject')
                : null))))));

    body.replaceChildren(h('div', { class: 'table-wrap' }, table));
    body.setAttribute('aria-label', 'Drivers table');
  }

  function confirmApproveDriver(driver, root, params) {
    openDialog({
      title: 'Approve this driver?',
      description: 'The driver can go online and receive trip offers after approval.',
      content: h('dl', { class: 'kv' },
        h('div', {}, h('dt', {}, 'Driver'), h('dd', {}, driver.name || driver.id)),
        h('div', {}, h('dt', {}, 'Vehicle'), h('dd', {}, driver.vehicle_number || '—')),
        h('div', {}, h('dt', {}, 'Status'), h('dd', {}, 'Approved'))),
      submitLabel: 'Approve driver',
      onSubmit: async () => {
        await api(`/admin/drivers/${encodeURIComponent(driver.id)}/verify`, { method: 'POST', body: { action: 'approve' } });
        toast(`${driver.name || 'Driver'} is approved.`);
        viewDrivers(root, params);
      },
    });
  }

  function rejectDriver(driver, root, params) {
    const reason = h('textarea', { id: 'reject-reason', maxlength: '300', placeholder: 'For example: insurance document has expired.' });
    openDialog({
      title: 'Reject this driver?',
      description: 'The driver cannot go online until the problem is fixed. Give a clear reason so the driver knows what to do.',
      content: field('Reason for rejection', reason, 'Required. The driver sees this text.'),
      submitLabel: 'Reject driver',
      tone: 'danger',
      onSubmit: async () => {
        const text = reason.value.trim();
        if (!text) throw makeError('VALIDATION_ERROR', 'Give a reason for the rejection.');
        await api(`/admin/drivers/${encodeURIComponent(driver.id)}/verify`, { method: 'POST', body: { action: 'reject', reason: text } });
        toast(`${driver.name || 'Driver'} is rejected.`);
        viewDrivers(root, params);
      },
    });
  }

  // ------------------------------------------------------------------ bookings

  async function viewBookings(root, params) {
    const token = state.renderToken;
    const status = params.get('status') || '';
    const q = (params.get('q') || '').trim().toLowerCase();

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Bookings'),
        h('p', { class: 'page-sub' }, 'The latest 200 bookings. Filter by status or search for a booking ID.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const filters = filterBar(params, {
      selectKey: 'status',
      selectLabel: 'Status',
      options: [['', 'All statuses'], ...BOOKING_STATUSES.map((x) => [x, humanize(x)])],
      searchKey: 'q',
      searchPlaceholder: 'Search booking ID',
    });

    const body = h('div', { class: 'card table-card' }, loadingBlock('Loading bookings…'));
    root.replaceChildren(head, filters, body);

    let data;
    try {
      data = await api('/admin/bookings');
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewBookings(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    let rows = (data && data.bookings) || [];
    const shown = rows.filter((b) => (!status || b.status === status) && (!q || String(b.id).toLowerCase().includes(q)));

    if (shown.length === 0) {
      body.replaceChildren(emptyBlock(
        rows.length === 0 ? 'No bookings yet' : 'No bookings match these filters',
        rows.length === 0 ? 'Bookings appear here as soon as a rider confirms a trip.' : 'Try a different status or clear the search.',
        rows.length === 0 ? null : 'Clear filters',
        () => navigate('#/bookings')));
    } else {
      const table = h('table', { class: 'table' },
        h('thead', {}, h('tr', {},
          h('th', {}, 'Booking'), h('th', {}, 'Status'), h('th', {}, 'Vehicle'), h('th', {}, 'Estimated fare'), h('th', {}, 'Final fare'), h('th', {}, 'Requested'), h('th', {}, 'Ended'))),
        h('tbody', {}, shown.map((b) =>
          h('tr', {},
            h('td', {}, h('span', { class: 'mono', title: b.id }, shortId(b.id)), h('div', { class: 'cell-sub' }, b.rider_id || '—')),
            h('td', {}, chip(b.status)),
            h('td', {}, b.vehicle_type === '3w' ? '3-wheeler' : b.vehicle_type === '4w' ? '4-wheeler' : '—', h('div', { class: 'cell-sub' }, b.driver_id ? b.driver_id : 'No driver yet')),
            h('td', { class: 'num' }, fmtMoney(b.estimated_fare)),
            h('td', { class: 'num' }, b.final_fare !== null && b.final_fare !== undefined ? fmtMoney(b.final_fare) : '—'),
            h('td', { class: 'num' }, fmtDateTime(b.requested_at)),
            h('td', { class: 'num' }, fmtDateTime(b.completed_at || b.cancelled_at))))));
      body.replaceChildren(h('div', { class: 'table-wrap' }, table));
      body.setAttribute('aria-label', 'Bookings table');
    }
    restoreSearchFocus(root);
  }

  // ------------------------------------------------------------------ disputes

  async function viewDisputes(root, params) {
    const token = state.renderToken;
    const status = params.get('status') || '';

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Disputes'),
        h('p', { class: 'page-sub' }, 'Review trip complaints and decide the outcome. Act before the SLA timer runs out.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const filters = filterBar(params, {
      selectKey: 'status',
      selectLabel: 'Status',
      options: [['', 'All statuses'], ...DISPUTE_STATUSES.map((x) => [x, humanize(x)])],
    });

    const body = h('div', { class: 'card table-card' }, loadingBlock('Loading disputes…'));
    root.replaceChildren(head, filters, body);

    let data;
    try {
      data = await api('/admin/disputes' + (status ? '?status=' + encodeURIComponent(status) : ''));
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewDisputes(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const disputes = (data && data.disputes) || [];
    if (disputes.length === 0) {
      body.replaceChildren(emptyBlock('No disputes found', status ? 'No disputes have this status.' : 'Riders and drivers can report a problem after a completed trip.', status ? 'Show all disputes' : null, () => updateQuery('status', '')));
      return;
    }

    const table = h('table', { class: 'table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Dispute'), h('th', {}, 'Category'), h('th', {}, 'Description'), h('th', {}, 'Status'), h('th', {}, 'SLA'), h('th', {}, 'Opened'), h('th', {}, 'Actions'))),
      h('tbody', {}, disputes.map((d) => {
        const isResolved = d.status === 'RESOLVED';
        return h('tr', {},
          h('td', {}, h('span', { class: 'mono', title: d.id }, shortId(d.id)), h('div', { class: 'cell-sub mono', title: d.booking_id }, 'Booking ' + shortId(d.booking_id))),
          h('td', {}, humanize(d.category)),
          h('td', { class: 'cell-wrap' }, d.description),
          h('td', {}, chip(d.status), d.resolution ? h('div', { class: 'cell-sub' }, 'Decision: ' + humanize(d.resolution)) : null),
          h('td', {}, isResolved ? h('span', { class: 'cell-sub' }, 'Closed') : slaChip(d.sla_due_at)),
          h('td', { class: 'num' }, fmtDateTime(d.opened_at)),
          h('td', {},
            isResolved
              ? h('span', { class: 'cell-sub' }, d.resolved_at ? 'Resolved ' + fmtDateTime(d.resolved_at) : 'Resolved')
              : h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => resolveDisputeDialog(d, root, params) }, 'Resolve')));
      })));
    body.replaceChildren(h('div', { class: 'table-wrap' }, table));
    body.setAttribute('aria-label', 'Disputes table');
  }

  function resolveDisputeDialog(dispute, root, params) {
    const resolution = select(
      [['no_action', 'No action'], ['warning', 'Warning to the driver'], ['refund', 'Refund the rider']],
      'no_action',
      { id: 'dispute-resolution' },
    );
    const amount = h('input', { id: 'dispute-amount', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00' });
    const amountWrap = field('Refund amount ($)', amount, 'The amount sent back to the rider.');
    const note = h('textarea', { id: 'dispute-note', maxlength: '1000', placeholder: 'Explain the decision. Both sides see this note.' });
    amountWrap.hidden = true;

    resolution.addEventListener('change', () => {
      amountWrap.hidden = resolution.value !== 'refund';
      if (resolution.value === 'refund') amount.focus();
    });

    openDialog({
      title: 'Resolve dispute',
      description: 'Pick the outcome and write a short note. The rider and driver both see the note.',
      content: [
        h('dl', { class: 'kv' },
          h('div', {}, h('dt', {}, 'Booking'), h('dd', { class: 'mono' }, dispute.booking_id)),
          h('div', {}, h('dt', {}, 'Category'), h('dd', {}, humanize(dispute.category))),
          h('div', {}, h('dt', {}, 'Report'), h('dd', { style: 'text-align:right;max-width:280px' }, dispute.description))),
        field('Outcome', resolution),
        amountWrap,
        field('Note', note, 'Required.'),
      ],
      submitLabel: 'Resolve dispute',
      onSubmit: async () => {
        const outcome = resolution.value;
        const text = note.value.trim();
        if (!text) throw makeError('VALIDATION_ERROR', 'Write a note before you resolve the dispute.');
        const body = { resolution: outcome, note: text };
        if (outcome === 'refund') {
          const raw = amount.value.trim();
          if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw makeError('VALIDATION_ERROR', 'Enter a refund amount like 5 or 5.50.');
          body.refund_amount = raw;
        }
        await api(`/admin/disputes/${encodeURIComponent(dispute.id)}/resolve`, { method: 'POST', body });
        toast('Dispute resolved.');
        viewDisputes(root, params);
      },
    });
  }

  // ------------------------------------------------------------------ refunds

  async function viewRefunds(root, params) {
    const token = state.renderToken;
    const status = params.get('status') || '';

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Refunds'),
        h('p', { class: 'page-sub' }, 'Decide manual refunds before their SLA timer runs out.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const filters = filterBar(params, {
      selectKey: 'status',
      selectLabel: 'Status',
      options: [['', 'All statuses'], ...REFUND_STATUSES.map((x) => [x, humanize(x)])],
    });
    const note = h('div', { class: 'callout' }, icon('info'),
      h('p', {}, 'When a manual refund passes its SLA with no decision, the system approves 50% of the base fare automatically and marks it “Auto partial (SLA)”.'));

    const body = h('div', { class: 'card table-card' }, loadingBlock('Loading refunds…'));
    root.replaceChildren(head, note, filters, body);

    let data;
    try {
      data = await api('/admin/refunds' + (status ? '?status=' + encodeURIComponent(status) : ''));
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewRefunds(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const refunds = (data && data.refunds) || [];
    if (refunds.length === 0) {
      body.replaceChildren(emptyBlock('No refunds found', status ? 'No refunds have this status.' : 'Refunds appear here after a cancellation or a dispute decision.', status ? 'Show all refunds' : null, () => updateQuery('status', '')));
      return;
    }

    const table = h('table', { class: 'table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Refund'), h('th', {}, 'Amount'), h('th', {}, 'Reason'), h('th', {}, 'Mode'), h('th', {}, 'Status'), h('th', {}, 'SLA'), h('th', {}, 'Created'), h('th', {}, 'Actions'))),
      h('tbody', {}, refunds.map((r) =>
        h('tr', {},
          h('td', {}, h('span', { class: 'mono', title: r.id }, shortId(r.id)), h('div', { class: 'cell-sub mono', title: r.booking_id }, 'Booking ' + shortId(r.booking_id))),
          h('td', { class: 'num cell-main' }, fmtMoney(r.amount)),
          h('td', {}, REFUND_REASON_LABEL[r.reason] || humanize(r.reason)),
          h('td', {}, REFUND_MODE_LABEL[r.mode] || humanize(r.mode)),
          h('td', {}, chip(r.status)),
          h('td', {}, r.status === 'PENDING' ? slaChip(r.sla_due_at) : h('span', { class: 'cell-sub' }, r.processed_at ? 'Closed ' + fmtDateTime(r.processed_at) : '—')),
          h('td', { class: 'num' }, fmtDateTime(r.created_at)),
          h('td', {},
            r.status === 'PENDING'
              ? h('div', { class: 'actions' },
                  h('button', { class: 'btn btn-approve btn-sm', type: 'button', onclick: () => approveRefundDialog(r, root, params) }, icon('check'), 'Approve'),
                  h('button', { class: 'btn btn-reject btn-sm', type: 'button', onclick: () => rejectRefundDialog(r, root, params) }, 'Reject'))
              : h('span', { class: 'cell-sub' }, 'Decided'))))));
    body.replaceChildren(h('div', { class: 'table-wrap' }, table));
    body.setAttribute('aria-label', 'Refunds table');
  }

  function approveRefundDialog(refund, root, params) {
    const amount = h('input', { id: 'refund-amount', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', value: Number(refund.amount).toFixed(2) });
    openDialog({
      title: 'Approve refund?',
      description: 'The rider gets the amount below. Change it to approve a partial refund.',
      content: [
        h('dl', { class: 'kv' },
          h('div', {}, h('dt', {}, 'Booking'), h('dd', { class: 'mono' }, refund.booking_id)),
          h('div', {}, h('dt', {}, 'Requested amount'), h('dd', {}, fmtMoney(refund.amount))),
          h('div', {}, h('dt', {}, 'Reason'), h('dd', {}, REFUND_REASON_LABEL[refund.reason] || humanize(refund.reason)))),
        field('Refund amount ($)', amount, 'Use up to 2 decimals. Keep the amount to approve it in full.'),
      ],
      submitLabel: 'Approve refund',
      onSubmit: async () => {
        const raw = amount.value.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw makeError('VALIDATION_ERROR', 'Enter a refund amount like 5 or 5.50.');
        const same = Math.abs(Number(raw) - Number(refund.amount)) < 0.005;
        await api(`/admin/refunds/${encodeURIComponent(refund.id)}/review`, { method: 'POST', body: same ? { action: 'approve' } : { action: 'approve', amount: raw } });
        toast('Refund approved.');
        viewRefunds(root, params);
      },
    });
  }

  function rejectRefundDialog(refund, root, params) {
    openDialog({
      title: 'Reject refund?',
      description: 'The refund closes with no money returned. This cannot be undone.',
      content: h('dl', { class: 'kv' },
        h('div', {}, h('dt', {}, 'Booking'), h('dd', { class: 'mono' }, refund.booking_id)),
        h('div', {}, h('dt', {}, 'Amount'), h('dd', {}, fmtMoney(refund.amount)))),
      submitLabel: 'Reject refund',
      tone: 'danger',
      onSubmit: async () => {
        await api(`/admin/refunds/${encodeURIComponent(refund.id)}/review`, { method: 'POST', body: { action: 'reject' } });
        toast('Refund rejected.');
        viewRefunds(root, params);
      },
    });
  }

  // ------------------------------------------------------------------ rate cards

  async function viewRateCards(root, params) {
    const token = state.renderToken;
    const isAdmin = state.user && state.user.role === 'ADMIN';

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Rate cards'),
        h('p', { class: 'page-sub' }, 'Base fare and per-km rate for each category and vehicle type.')),
      h('div', { class: 'page-actions' },
        isAdmin ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => newRateCardDialog(root, params) }, icon('plus'), 'New rate card') : null,
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const body = h('div', { class: 'card table-card' }, loadingBlock('Loading rate cards…'));
    root.replaceChildren(head, body);

    let data;
    try {
      data = await api('/admin/rate-cards');
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewRateCards(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const cards = (data && data.rate_cards) || [];
    if (cards.length === 0) {
      body.replaceChildren(emptyBlock('No rate cards yet', 'Create a rate card so riders can get fare estimates.', isAdmin ? 'New rate card' : null, () => newRateCardDialog(root, params)));
      return;
    }

    const table = h('table', { class: 'table' },
      h('thead', {}, h('tr', {},
        h('th', {}, 'Category'), h('th', {}, 'Vehicle'), h('th', {}, 'Base fare'), h('th', {}, 'Per km'), h('th', {}, 'Effective from'), h('th', {}, 'Status'))),
      h('tbody', {}, cards.map((c) =>
        h('tr', {},
          h('td', { class: 'cell-main' }, c.category_name),
          h('td', {}, c.vehicle_type === '3w' ? '3-wheeler' : c.vehicle_type === '4w' ? '4-wheeler' : c.vehicle_type),
          h('td', { class: 'num' }, fmtMoney(c.base_fare)),
          h('td', { class: 'num' }, fmtMoney(c.per_km_rate)),
          h('td', { class: 'num' }, fmtDateTime(c.effective_from)),
          h('td', {}, c.is_active ? h('span', { class: 'chip chip-success' }, 'Current') : h('span', { class: 'chip chip-neutral' }, 'Ended' + (c.effective_to ? ' ' + fmtDateTime(c.effective_to) : '')))))));
    body.replaceChildren(h('div', { class: 'table-wrap' }, table));
    body.setAttribute('aria-label', 'Rate cards table');
  }

  async function newRateCardDialog(root, params) {
    let categories;
    try {
      const data = await api('/categories');
      categories = (data && data.categories) || [];
    } catch (err) {
      toast(err.message || 'Could not load categories.', 'error');
      return;
    }
    const active = categories.filter((c) => c.is_active);
    if (active.length === 0) {
      toast('There are no active categories.', 'error');
      return;
    }

    const category = select(active.map((c) => [c.id, c.name]), active[0].id, { id: 'rc-category' });
    const vehicle = select([], '', { id: 'rc-vehicle' });
    const baseFare = h('input', { id: 'rc-base', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00', required: true });
    const perKm = h('input', { id: 'rc-km', type: 'number', min: '0', step: '0.01', inputmode: 'decimal', placeholder: '0.00', required: true });
    const effective = h('input', { id: 'rc-effective', type: 'datetime-local' });

    function fillVehicles() {
      const cat = active.find((c) => c.id === category.value) || active[0];
      const options = (cat.allowed_vehicle_types || []).map((vt) => [vt, vt === '3w' ? '3-wheeler' : vt === '4w' ? '4-wheeler' : vt]);
      vehicle.replaceChildren(...options.map(([val, label]) => h('option', { value: val }, label)));
      if (options.length > 0) vehicle.value = options[0][0];
    }
    category.addEventListener('change', fillVehicles);
    fillVehicles();

    openDialog({
      title: 'New rate card',
      description: 'A new card replaces the current card for that category and vehicle from its start date.',
      content: [
        field('Category', category),
        field('Vehicle type', vehicle, 'Only vehicle types allowed for the category are listed.'),
        h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:12px' },
          field('Base fare ($)', baseFare),
          field('Per km ($)', perKm)),
        field('Effective from', effective, 'Leave empty to start now. A future date starts a new version later.'),
      ],
      submitLabel: 'Create rate card',
      onSubmit: async () => {
        const base = baseFare.value.trim();
        const km = perKm.value.trim();
        if (!/^\d+(\.\d{1,2})?$/.test(base)) throw makeError('VALIDATION_ERROR', 'Base fare must be zero or more, with up to 2 decimals.');
        if (!/^\d+(\.\d{1,2})?$/.test(km)) throw makeError('VALIDATION_ERROR', 'Per-km rate must be zero or more, with up to 2 decimals.');
        const body = { category_id: category.value, vehicle_type: vehicle.value, base_fare: base, per_km_rate: km };
        if (effective.value) {
          const date = new Date(effective.value);
          if (Number.isNaN(date.getTime())) throw makeError('VALIDATION_ERROR', 'Enter a valid start date or leave it empty.');
          body.effective_from = date.toISOString();
        }
        await api('/admin/rate-cards', { method: 'POST', body });
        toast('Rate card created.');
        viewRateCards(root, params);
      },
    });
  }

  // ------------------------------------------------------------------ config

  async function viewConfig(root, params) {
    const token = state.renderToken;
    const isAdmin = state.user && state.user.role === 'ADMIN';

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Config'),
        h('p', { class: 'page-sub' }, 'Time windows, pricing policy, dispatch rules and safety limits.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => render() }, icon('refresh'), 'Refresh')));
    const body = h('div', {}, loadingBlock('Loading settings…'));
    root.replaceChildren(head, body);

    let data;
    try {
      data = await api('/admin/configs');
    } catch (err) {
      if (token !== state.renderToken) return;
      body.replaceChildren(errorBlock(err, () => viewConfig(root, params)));
      return;
    }
    if (token !== state.renderToken) return;

    const current = (data && data.configs) || {};
    const inputs = new Map();

    const callout = isAdmin
      ? h('div', { class: 'callout' }, icon('info'), h('p', {}, 'Changes apply to new estimates, bookings and offers right away. Review the diff before you save.'))
      : h('div', { class: 'callout callout-warning' }, icon('alert'), h('p', {}, 'Only admins can change these settings. You can look at them here.'));

    const groupNodes = CONFIG_GROUPS.map((group) => {
      const fields = group.items.map(([key, label, unit]) => {
        const value = current[key];
        const input = h('input', {
          id: 'cfg-' + key,
          type: 'number',
          min: '0',
          step: 'any',
          inputmode: 'decimal',
          value: value === undefined || value === null ? '' : String(value),
          disabled: !isAdmin,
        });
        inputs.set(key, { input, label, unit });
        return field(`${label} (${unit})`, input);
      });
      return h('div', { class: 'card' }, h('h2', {}, group.title), h('div', { class: 'dialog-form' }, fields));
    });

    const saveBtn = isAdmin
      ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => reviewConfigChanges() }, 'Review and save changes')
      : null;

    const bar = h('div', { class: 'config-save-bar' },
      h('p', {}, isAdmin ? 'Set a value, then review the diff to confirm.' : 'Ask an admin to change settings.'),
      saveBtn);

    function reviewConfigChanges() {
      const changes = {};
      const rows = [];
      for (const [key, { input, label, unit }] of inputs) {
        const raw = input.value.trim();
        const num = Number(raw);
        if (raw === '' || !Number.isFinite(num) || num < 0) {
          toast(`${label} must be a number zero or more.`, 'error');
          input.focus();
          return;
        }
        const before = Number(current[key]);
        if (num === before) continue;
        changes[key] = num;
        rows.push(h('div', { class: 'diff-row' },
          h('span', {}, `${label} (${unit})`),
          h('span', {}, h('span', { class: 'diff-old' }, String(current[key])), ' → ', h('span', { class: 'diff-new' }, String(num)))));
      }
      if (Object.keys(changes).length === 0) {
        toast('No changes to save.');
        return;
      }
      openDialog({
        title: 'Save these settings?',
        description: 'Check the old and new values. These limits apply right away.',
        content: h('div', { class: 'diff-list' }, rows),
        submitLabel: 'Save changes',
        onSubmit: async () => {
          await api('/admin/configs', { method: 'PATCH', body: changes });
          toast('Settings saved.');
          viewConfig(root, params);
        },
      });
    }

    body.replaceChildren(callout, h('div', { class: 'config-grid' }, groupNodes), bar);
  }

  // ------------------------------------------------------------------ assistant health

  function healthStat(label, value, hint) {
    return h('div', { class: 'kpi' },
      h('div', { class: 'kpi-label' }, label),
      h('div', { class: 'kpi-value' }, value),
      hint ? h('div', { class: 'kpi-sub' }, hint) : null);
  }

  async function viewAssistant(root) {
    const token = state.renderToken;
    root.replaceChildren(loadingBlock('Loading assistant health…'));
    let health;
    let queue;
    try {
      const results = await Promise.all([api('/admin/chatbot/health'), api('/admin/chatbot/tickets')]);
      health = results[0];
      queue = results[1];
    } catch (err) {
      if (token !== state.renderToken) return;
      root.replaceChildren(errorBlock(err, () => viewAssistant(root)));
      return;
    }
    if (token !== state.renderToken) return;

    const ms = (v) => (v === null || v === undefined ? '—' : v + ' ms');
    const pct = (v) => (v === null || v === undefined ? '—' : Math.round(v * 100) + '%');
    const llm = health.llm || {};
    const breaker = llm.circuit_breaker || 'closed';
    const tone = breaker === 'open' ? 'danger' : breaker === 'half_open' ? 'warning' : 'success';
    const index = health.retrieval ? health.retrieval.index : {};
    const feedback = health.feedback || {};

    const head = h('div', { class: 'page-head' },
      h('div', {},
        h('h1', {}, 'Assistant'),
        h('p', { class: 'page-sub' }, 'AI RAG chatbot health, retrieval index and the questions that need a human agent.')),
      h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-outline', type: 'button', onclick: () => viewAssistant(root) }, icon('refresh'), 'Refresh')));

    const statusCard = h('div', { class: 'card' },
      h('h2', {}, 'Model worker'),
      h('div', { class: 'kpi-grid' },
        healthStat('Status', health.status === 'ok' ? 'OK' : 'Degraded', health.status === 'ok' ? 'Answering questions' : 'Falling back to policy text'),
        healthStat('Circuit breaker', breaker.replace('_', ' '), `${llm.consecutive_failures || 0} failures in a row`),
        healthStat('Tunnel URL', llm.tunnel_url_set ? 'Set' : 'Not set', llm.configured ? 'Model key set' : 'No model key yet'),
        healthStat('Embeddings', health.embeddings && health.embeddings.configured ? 'On' : 'Off', health.embeddings ? health.embeddings.model : '')),
      h('p', { class: 'muted small' },
        'Last health check: ' + (llm.last_health_check && llm.last_health_check.checked_at ? fmtDateTime(llm.last_health_check.checked_at) : 'not run yet') +
        ' · cooldown ' + Math.round((llm.cooldown_ms || 0) / 1000) + ' s'));

    const latencyCard = h('div', { class: 'card' },
      h('h2', {}, 'Latency (SLO: retrieval p95 < 150 ms, first token < 1500 ms)'),
      h('div', { class: 'kpi-grid' },
        healthStat('Retrieval p95', ms(health.retrieval && health.retrieval.latency_ms ? health.retrieval.latency_ms.p95 : null), (health.retrieval && health.retrieval.latency_ms ? health.retrieval.latency_ms.samples : 0) + ' samples'),
        healthStat('Model p95', ms(llm.latency_ms ? llm.latency_ms.p95 : null), (llm.latency_ms ? llm.latency_ms.samples : 0) + ' calls'),
        healthStat('Answer p95', ms(health.answer_latency_ms ? health.answer_latency_ms.p95 : null), 'End to end')));

    const indexCard = h('div', { class: 'card' },
      h('h2', {}, 'Retrieval index'),
      h('div', { class: 'kpi-grid' },
        healthStat('Chunks', String(index.total || 0), `${index.global || 0} global`),
        healthStat('With vectors', String(index.embedded || 0), 'Dense layer ready')),
      h('p', { class: 'muted small' },
        'By source: ' + Object.entries(index.by_source || {}).map(([k, v]) => `${k} ${v}`).join(' · ')));

    const feedbackCard = h('div', { class: 'card' },
      h('h2', {}, 'Answer feedback'),
      h('div', { class: 'kpi-grid' },
        healthStat('Positive ratio', pct(feedback.positive_ratio), `${feedback.positive || 0} up · ${feedback.negative || 0} down`),
        healthStat('Ratings', String(feedback.total || 0), 'Target: 85% positive'),
        healthStat('Support queue', String(health.support_queue ? health.support_queue.pending : 0), 'Pending tickets')),
      h('p', { class: 'muted small' },
        `Limits: ${health.rate_limit ? health.rate_limit.user_per_minute : '—'} questions per minute for riders and drivers, ` +
        `${health.rate_limit ? health.rate_limit.staff_per_minute : '—'} for staff · confidence gate ` +
        `${health.settings ? health.settings.confidence_threshold : '—'} · assistant ${health.settings && health.settings.enabled === false ? 'off' : 'on'}`));

    const tickets = (queue && queue.tickets) || [];
    const ticketRows = tickets.map((t) =>
      h('tr', {},
        h('td', {}, fmtDateTime(t.created_at)),
        h('td', {}, t.role),
        h('td', {}, t.reason === 'user_requested' ? 'Asked for a human' : 'Assistant unavailable'),
        h('td', {}, t.query),
        h('td', {}, t.status)));

    const queueCard = h('div', { class: 'card' },
      h('h2', {}, 'Human support queue'),
      tickets.length === 0
        ? h('p', { class: 'muted' }, 'No open questions. The assistant answered everything from policy and booking data.')
        : h('div', { class: 'table-wrap' },
          h('table', { class: 'table' },
            h('thead', {}, h('tr', {}, h('th', {}, 'Time'), h('th', {}, 'Role'), h('th', {}, 'Reason'), h('th', {}, 'Question'), h('th', {}, 'Status'))),
            h('tbody', {}, ticketRows))));

    root.replaceChildren(head, h('div', { class: 'stack' }, statusCard, latencyCard, indexCard, feedbackCard, queueCard));
  }

  // ------------------------------------------------------------------ routes

  const ROUTES = {
    '/dashboard': { title: 'Dashboard', roles: ['ADMIN', 'SUPPORT', 'OPS'], view: viewDashboard },
    '/drivers': { title: 'Drivers', roles: ['ADMIN', 'OPS'], view: viewDrivers },
    '/bookings': { title: 'Bookings', roles: ['ADMIN', 'SUPPORT'], view: viewBookings },
    '/disputes': { title: 'Disputes', roles: ['ADMIN', 'SUPPORT'], view: viewDisputes },
    '/refunds': { title: 'Refunds', roles: ['ADMIN'], view: viewRefunds },
    '/rate-cards': { title: 'Rate Cards', roles: ['ADMIN'], view: viewRateCards },
    '/config': { title: 'Config', roles: ['ADMIN', 'OPS'], view: viewConfig },
    '/assistant': { title: 'Assistant', roles: ['ADMIN', 'SUPPORT', 'OPS'], view: viewAssistant },
  };

  // ------------------------------------------------------------------ idle timeout + boot

  function touchSession() {
    const s = session.load();
    if (!s) return;
    if (Date.now() - state.lastTouch < 15000) return;
    state.lastTouch = Date.now();
    s.lastActivity = state.lastTouch;
    session.save(s);
  }

  window.addEventListener('hashchange', render);

  render();
})();
