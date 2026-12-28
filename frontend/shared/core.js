/* Cargo shared frontend helpers: DOM, formatting, dialogs, session/auth and the OTP login form.
   Loaded before each app script. Exposes one global: window.CargoCore. */
(() => {
  'use strict';

  const API = '/api/v1';

  const ICONS = {
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    bookings: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-4"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
    pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
    arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    alert: '<circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
    navigation: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
    expand: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
    collapse: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/>',
    power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
    phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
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
        else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly' || key === 'required') node[key] = Boolean(value);
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    append(node, children);
    return node;
  }

  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '22');
    svg.setAttribute('height', '22');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = ICONS[name] || '';
    return svg;
  }

  // ------------------------------------------------------------------ status + formatting

  const STATUS_META = {
    REQUESTED: ['Finding a driver', 'warning'],
    ACCEPTED: ['Driver assigned', 'info'],
    EN_ROUTE_TO_PICKUP: ['Driver on the way', 'info'],
    ARRIVED_PICKUP: ['Driver arrived', 'info'],
    IN_TRANSIT: ['On the way', 'info'],
    COMPLETED: ['Completed', 'success'],
    CANCELLED: ['Cancelled', 'danger'],
    EXPIRED: ['No driver found', 'neutral'],
    APPROVED: ['Approved', 'success'],
    REJECTED: ['Rejected', 'danger'],
    PENDING: ['Pending', 'warning'],
    OPEN: ['Open', 'warning'],
    UNDER_REVIEW: ['Under review', 'info'],
    RESOLVED: ['Resolved', 'success'],
    PROCESSED: ['Processed', 'success'],
  };

  function humanize(value) {
    if (!value) return '—';
    const text = String(value).replace(/_/g, ' ').toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function chip(status, label) {
    const meta = STATUS_META[status] || [humanize(status), 'neutral'];
    return h('span', { class: 'chip chip-' + meta[1] }, label || meta[0]);
  }

  function vehicleLabel(type) {
    if (type === '3w') return '3-wheeler tempo';
    if (type === '4w') return '4-wheeler pickup';
    return '—';
  }

  function vehicleShort(type) {
    if (type === '3w') return '3-wheeler';
    if (type === '4w') return '4-wheeler';
    return '—';
  }

  function vehicleCapacity(type) {
    if (type === '3w') return '500 kg';
    if (type === '4w') return '1,200 kg';
    return '';
  }

  function fmtMoney(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function fmtClock(date) {
    return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function fmtDistance(km) {
    const n = Number(km);
    return Number.isFinite(n) ? n.toFixed(1) + ' km' : '—';
  }

  function fmtCountdown(totalSeconds) {
    const s = Math.max(0, Math.ceil(totalSeconds));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function fmtWait(seconds) {
    const s = Math.max(0, Math.floor(seconds));
    if (s < 60) return s + ' s';
    return Math.floor(s / 60) + ' min ' + (s % 60) + ' s';
  }

  // ------------------------------------------------------------------ errors, toast, blocks

  function makeError(code, message, status) {
    const err = new Error(message);
    err.code = code;
    err.status = status;
    return err;
  }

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

  function loadingBlock(text = 'Loading…') {
    return h('div', { class: 'loading-block', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), text);
  }

  function errorBlock(err, onRetry) {
    return h('div', { class: 'error-block', role: 'alert' },
      h('div', { class: 'error-text' }, icon('alert'), h('span', {}, err && err.message ? err.message : 'Something went wrong. Please try again.')),
      onRetry ? h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: onRetry }, icon('refresh'), 'Retry') : null);
  }

  function emptyBlock({ title, text, actionLabel, onAction, iconName = 'info' }) {
    return h('div', { class: 'empty-state' },
      h('div', { class: 'empty-icon', 'aria-hidden': 'true' }, icon(iconName)),
      h('h3', {}, title),
      h('p', {}, text),
      actionLabel ? h('button', { class: 'btn btn-primary', type: 'button', onclick: onAction }, actionLabel) : null);
  }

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
    const node = h('select', { ...attrs });
    for (const [val, label] of options) {
      node.appendChild(h('option', { value: val, selected: String(val) === String(value ?? '') }, label));
    }
    if (value !== undefined && value !== null) node.value = String(value);
    return node;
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
    const submitBtn = h('button', { class: 'btn ' + (tone === 'danger' ? 'btn-danger' : tone === 'success' ? 'btn-success' : 'btn-primary'), type: 'submit' }, submitLabel);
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
    const target = initialFocus || focusables().find((el) => el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') || submitBtn;
    if (target) target.focus();
  }

  function confirmDialog({ title, description, content, submitLabel, tone, onSubmit, cancelLabel }) {
    openDialog({ title, description, content, submitLabel: submitLabel || 'Confirm', tone, onSubmit, cancelLabel });
  }

  // ------------------------------------------------------------------ public (no token) request

  async function publicPost(path, body) {
    let res;
    try {
      res = await fetch(API + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw makeError('NETWORK_ERROR', 'Cannot reach the server. Check that the app is running, then try again.', 0);
    }
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* ignore */
    }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const err = makeError(e.code || 'HTTP_' + res.status, e.message || 'Something went wrong. Please try again.', res.status);
      err.details = e.details;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------ auth client (one per app)

  function createAuth({ storageKey, onSessionEnded, idleMs = 30 * 60 * 1000 }) {
    let refreshing = null;
    let lastTouch = 0;
    let idleTimer = null;

    function load() {
      try {
        return JSON.parse(sessionStorage.getItem(storageKey) || 'null');
      } catch {
        return null;
      }
    }
    function save(value) {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(value));
      } catch {
        /* storage may be off */
      }
    }
    function clear() {
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* ignore */
      }
    }
    function user() {
      const s = load();
      return s ? s.user : null;
    }

    async function tryRefresh() {
      if (refreshing) return refreshing;
      const s = load();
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
          const next = load() || s;
          next.access = data.access_token;
          next.refresh = data.refresh_token;
          next.lastActivity = Date.now();
          save(next);
          return true;
        } catch {
          return false;
        } finally {
          refreshing = null;
        }
      })();
      return refreshing;
    }

    async function api(path, opts = {}) {
      const { method = 'GET', body, headers: extraHeaders, retry = true } = opts;
      const s = load();
      const headers = { ...(extraHeaders || {}) };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (s && s.access) headers.Authorization = 'Bearer ' + s.access;

      let res;
      try {
        res = await fetch(API + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
      } catch {
        throw makeError('NETWORK_ERROR', 'Cannot reach the server. Check that the app is running, then try again.', 0);
      }

      if (res.status === 401) {
        if (s && s.refresh && retry) {
          const ok = await tryRefresh();
          if (ok) return api(path, { ...opts, retry: false });
        }
        if (s) endSession('Your session has ended. Sign in again.');
        throw makeError('UNAUTHENTICATED', 'Your session has ended. Sign in again.', 401);
      }

      let data = null;
      try {
        data = await res.json();
      } catch {
        /* empty body */
      }
      if (!res.ok) {
        const e = (data && data.error) || {};
        const err = makeError(e.code || 'HTTP_' + res.status, e.message || 'Something went wrong. Please try again.', res.status);
        err.details = e.details;
        throw err;
      }
      return data;
    }

    function endSession(notice) {
      const s = load();
      if (s && s.refresh) {
        fetch(API + '/auth/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: s.refresh }),
        }).catch(() => {});
      }
      clear();
      if (idleTimer) {
        clearInterval(idleTimer);
        idleTimer = null;
      }
      if (typeof onSessionEnded === 'function') onSessionEnded(notice || '');
    }

    function startSession(data) {
      save({ access: data.access_token, refresh: data.refresh_token, user: data.user, lastActivity: Date.now() });
    }

    function touch() {
      const s = load();
      if (!s) return;
      if (Date.now() - lastTouch < 15000) return;
      lastTouch = Date.now();
      s.lastActivity = lastTouch;
      save(s);
    }

    function startIdleWatch() {
      ['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, touch, { passive: true }));
      if (idleTimer) clearInterval(idleTimer);
      idleTimer = setInterval(() => {
        const s = load();
        if (!s) return;
        if (Date.now() - (s.lastActivity || 0) > idleMs) endSession('You were signed out after 30 minutes with no activity.');
      }, 60000);
    }

    function isIdle() {
      const s = load();
      return Boolean(s && Date.now() - (s.lastActivity || 0) > idleMs);
    }

    return { load, save, clear, user, api, startSession, endSession, touch, startIdleWatch, isIdle, tryRefresh };
  }

  // ------------------------------------------------------------------ shared OTP login form

  function buildLogin({ heading, sub, defaultPhone, phoneHint, footer, allowedRoles, roleErrorMessage, onSignedIn }) {
    let phone = defaultPhone || '';
    let timer = null;
    let resendSeconds = 0;

    function showErr(node, message) {
      node.textContent = message;
      node.hidden = false;
    }
    function hideErr(node) {
      node.hidden = true;
      node.textContent = '';
    }

    const phoneInput = h('input', { id: 'login-phone', name: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', value: phone, required: true, placeholder: '+91 98765 43210' });
    const phoneError = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const phoneSubmit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Send code');
    const phoneStep = h('form', { class: 'login-form', novalidate: '' }, field('Phone number', phoneInput, phoneHint), phoneError, phoneSubmit);

    const otpInput = h('input', { id: 'login-otp', name: 'code', class: 'otp-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', required: true });
    const otpError = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const otpSubmit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Verify and sign in');
    const otpSentTo = h('p', { class: 'login-sent' }, '');
    const devBox = h('div', { class: 'dev-code', hidden: 'true' });
    const resendBtn = h('button', { class: 'link-btn', type: 'button' }, 'Resend code');
    const changeBtn = h('button', { class: 'link-btn', type: 'button' }, 'Change number');
    const otpStep = h('form', { class: 'login-form', hidden: 'true', novalidate: '' },
      otpSentTo,
      field('6-digit code', otpInput),
      devBox,
      otpError,
      otpSubmit,
      h('div', { class: 'login-row' }, changeBtn, resendBtn));

    function stopTimer() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }

    function startResendCountdown() {
      resendSeconds = 30;
      resendBtn.disabled = true;
      resendBtn.textContent = `Resend code (${resendSeconds} s)`;
      stopTimer();
      timer = setInterval(() => {
        resendSeconds -= 1;
        if (resendSeconds <= 0) {
          stopTimer();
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
      hideErr(phoneError);
      hideErr(otpError);
      phoneInput.focus();
    }

    async function requestCode() {
      hideErr(phoneError);
      hideErr(otpError);
      const isPhoneStep = !phoneStep.hidden;
      const btn = isPhoneStep ? phoneSubmit : resendBtn;
      const prevLabel = btn.textContent;
      btn.disabled = true;
      if (isPhoneStep) phoneSubmit.textContent = 'Sending…';
      try {
        const data = await publicPost('/auth/otp/request', { phone });
        phoneStep.hidden = true;
        otpStep.hidden = false;
        otpInput.value = '';
        otpSentTo.textContent = `We sent a 6-digit code to ${phone}.`;
        if (data && data.dev_code) {
          const useBtn = h('button', { class: 'link-btn', type: 'button', onclick: () => { otpInput.value = data.dev_code; hideErr(otpError); otpInput.focus(); } }, 'Use code');
          devBox.replaceChildren(h('span', {}, 'Local test code: ', h('strong', {}, data.dev_code)), useBtn);
          devBox.hidden = false;
        } else {
          devBox.hidden = true;
          devBox.replaceChildren();
        }
        startResendCountdown();
        otpInput.focus();
      } catch (err) {
        showErr(isPhoneStep ? phoneError : otpError, err && err.message ? err.message : 'Something went wrong. Please try again.');
        if (isPhoneStep) phoneSubmit.textContent = 'Send code';
      } finally {
        if (isPhoneStep) {
          phoneSubmit.disabled = false;
          phoneSubmit.textContent = 'Send code';
        } else {
          resendBtn.disabled = resendSeconds > 0;
          resendBtn.textContent = prevLabel;
        }
      }
    }

    phoneStep.addEventListener('submit', (ev) => {
      ev.preventDefault();
      hideErr(phoneError);
      phone = phoneInput.value.trim();
      if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
        showErr(phoneError, 'Enter a phone number with country code. Example: +911000000001.');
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
        const data = await publicPost('/auth/otp/verify', { phone, code });
        if (allowedRoles && !allowedRoles.includes(data.user.role)) {
          fetch(API + '/auth/logout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refresh_token: data.refresh_token }),
          }).catch(() => {});
          showErr(otpError, roleErrorMessage || 'This account cannot use this app. Sign in with another number.');
          return;
        }
        stopTimer();
        onSignedIn(data);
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
        h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'On-demand transport'))),
      h('h1', {}, heading),
      h('p', { class: 'login-sub' }, sub),
      phoneStep,
      otpStep,
      footer ? h('p', { class: 'login-foot' }, footer) : null);

    const node = h('div', { class: 'login-screen' }, card);
    setTimeout(() => phoneInput.focus(), 0);

    return {
      node,
      destroy() {
        stopTimer();
      },
    };
  }

  window.CargoCore = {
    API,
    h, append, icon,
    chip, humanize, statusMeta: STATUS_META, vehicleLabel, vehicleShort, vehicleCapacity,
    fmtMoney, fmtDateTime, fmtClock, fmtDistance, fmtCountdown, fmtWait,
    makeError, toast, loadingBlock, errorBlock, emptyBlock, field, select,
    openDialog, closeDialog, confirmDialog, publicPost,
    createAuth, buildLogin,
  };
})();
