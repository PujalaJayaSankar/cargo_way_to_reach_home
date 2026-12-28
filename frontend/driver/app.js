/* Cargo driver web app. Requires /shared/core.js (window.CargoCore). */
(() => {
  'use strict';

  const {
    h, icon, chip, humanize, vehicleShort, fmtMoney, fmtDateTime, fmtDistance,
    toast, loadingBlock, errorBlock, emptyBlock, field, select, confirmDialog, closeDialog, publicPost,
    createAuth,
  } = window.CargoCore;
  const MapKit = window.CargoMap;

  const ACTIVE_STATUSES = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];
  const TERMINAL_STATUSES = ['COMPLETED', 'CANCELLED', 'EXPIRED'];
  const STATUS_LABEL = {
    ACCEPTED: 'Accepted — go to pickup',
    EN_ROUTE_TO_PICKUP: 'On the way to pickup',
    ARRIVED_PICKUP: 'At pickup',
    IN_TRANSIT: 'In transit',
    COMPLETED: 'Completed',
    CANCELLED: 'Cancelled',
  };

  const ONLINE_KEY = 'cargo_driver_online';
  const COORDS_KEY = 'cargo_driver_coords';

  const appEl = () => document.getElementById('app');

  const state = {
    flash: '',
    token: 0,
    pollTimer: null,
    offerPollTimer: null,
    offerTick: null,
    locationTimer: null,
    nearbyTimer: null,
    gpsTimer: null,
    loginCleanup: null,
    map: null,
  };

  const auth = createAuth({
    storageKey: 'cargo_driver_session',
    onSessionEnded(notice) {
      state.flash = notice || '';
      clearOnlineFlag();
      if (location.hash === '#/login') router();
      else location.hash = '#/login';
    },
  });

  let tripUi = { id: null, score: 0, comment: '', skip: false };

  // ------------------------------------------------------------------ stored flags

  function isOnline() {
    try {
      return sessionStorage.getItem(ONLINE_KEY) === '1';
    } catch {
      return false;
    }
  }

  function setOnlineFlag(value) {
    try {
      if (value) sessionStorage.setItem(ONLINE_KEY, '1');
      else sessionStorage.removeItem(ONLINE_KEY);
    } catch {
      /* ignore */
    }
  }

  function clearOnlineFlag() {
    try {
      sessionStorage.removeItem(ONLINE_KEY);
    } catch {
      /* ignore */
    }
  }

  function loadCoords() {
    try {
      const raw = sessionStorage.getItem(COORDS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Number.isFinite(parsed.lat) && Number.isFinite(parsed.lng)) return parsed;
      }
    } catch {
      /* ignore */
    }
    return { lat: 28.6139, lng: 77.209 };
  }

  function saveCoords(coords) {
    try {
      sessionStorage.setItem(COORDS_KEY, JSON.stringify(coords));
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------ helpers

  function stopTimers() {
    for (const key of ['pollTimer', 'offerPollTimer', 'offerTick', 'locationTimer', 'nearbyTimer', 'gpsTimer']) {
      if (state[key]) {
        clearInterval(state[key]);
        state[key] = null;
      }
    }
  }

  function destroyMap() {
    if (state.map && typeof state.map.destroy === 'function') {
      try {
        state.map.destroy();
      } catch {
        /* already gone */
      }
    }
    state.map = null;
    document.body.classList.remove('map-fullscreen-open');
  }

  function vehicleTypeSelect(value) {
    return select([['3w', '3-wheeler tempo'], ['4w', '4-wheeler pickup']], value || '3w');
  }

  function defaultCapacity(type) {
    return type === '3w' ? 500 : 1200;
  }

  function navigate(hash) {
    if (location.hash === hash) router();
    else location.hash = hash;
  }

  function parseHash() {
    const raw = location.hash.replace(/^#/, '');
    const i = raw.indexOf('?');
    return { path: i === -1 ? raw : raw.slice(0, i) };
  }

  function categoryName(categoryId) {
    return humanize(String(categoryId || '').replace(/^cat_/, ''));
  }

  function routeLine(pickup, dropoff) {
    return h('div', { class: 'route-line' },
      h('div', { class: 'route-point' },
        h('span', { class: 'route-dot a', 'aria-hidden': 'true' }),
        h('div', {}, h('div', { class: 'route-label' }, 'Pickup'), pickup.address)),
      h('div', { class: 'route-point' },
        h('span', { class: 'route-dot b', 'aria-hidden': 'true' }),
        h('div', {}, h('div', { class: 'route-label' }, 'Drop-off'), dropoff.address)));
  }

  function fareBlock(b) {
    const isFinal = b.status === 'COMPLETED';
    const total = isFinal && b.final_fare !== null && b.final_fare !== undefined ? b.final_fare : b.estimate.amount;
    const lines = (b.estimate.breakdown || []).map((l) =>
      h('div', { class: 'fare-line' }, h('span', { class: 'label' }, l.label), h('span', { class: 'amount' }, fmtMoney(l.amount))));
    if (Number(b.waiting_charge) > 0) {
      lines.push(h('div', { class: 'fare-line' }, h('span', { class: 'label' }, 'Waiting charge'), h('span', { class: 'amount' }, fmtMoney(b.waiting_charge))));
    }
    return h('div', { class: 'card' },
      h('div', { class: 'fare-total-row' },
        h('div', {},
          h('div', { class: 'fare-total-label' }, isFinal ? 'You earned' : 'Estimated fare'),
          h('div', { class: 'fare-total' }, fmtMoney(total)),
          h('div', { class: 'fare-meta' }, `${categoryName(b.category_id)} · ${vehicleShort(b.vehicle_type)} · ${fmtDistance(b.distance_km)}`)),
        h('div', { class: 'veh-icon', 'aria-hidden': 'true' }, icon('truck'))),
      h('div', { class: 'fare-lines' }, lines));
  }

  function bottomNav(active) {
    const items = [
      ['/home', 'Home', 'home'],
      ['/earnings', 'Earnings', 'wallet'],
      ['/account', 'Account', 'user'],
    ];
    return h('nav', { class: 'bottom-nav', 'aria-label': 'Main navigation' },
      items.map(([path, label, ic]) =>
        h('a', {
          class: 'tab' + (active === path ? ' active' : ''),
          href: '#' + path,
          'aria-current': active === path ? 'page' : null,
          onclick: (ev) => {
            if (location.hash === '#' + path) {
              ev.preventDefault();
              navigate('#' + path);
            }
          },
        }, icon(ic), h('span', {}, label))));
  }

  function shell(active, inner) {
    window.scrollTo(0, 0);
    const user = auth.user();
    const initial = ((user && (user.full_name || user.phone || 'D')) || 'D').trim().charAt(0).toUpperCase();
    return h('div', { class: 'app-shell' },
      h('header', { class: 'app-header' },
        h('a', { class: 'app-brand', href: '#/home', 'aria-label': 'Cargo_Way_To_Home driver home' },
          h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
          h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'Driver'))),
        h('a', { class: 'avatar', href: '#/account', 'aria-label': 'Your account' }, initial)),
      h('main', { class: 'app-main', id: 'main-content' }, inner),
      bottomNav(active));
  }

  // ------------------------------------------------------------------ driver login (sign in + new driver request)

  function buildDriverLogin({ onSignedIn }) {
    let mode = 'signin';
    let step = 'form';
    let signinPhone = '';
    const signup = { full_name: '', phone: '', license_number: '', vehicle_type: '3w', vehicle_number: '', capacity_kg: '' };
    let pending = null;
    let devCode = null;
    let timer = null;
    let resendSeconds = 0;
    let resendBtnRef = null;
    let otpInput = null;

    const root = h('div', { class: 'login-screen' });
    const flash = h('div', {});

    function stopTimer() {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
    function showErr(node, message) {
      node.textContent = message;
      node.hidden = false;
    }
    function hideErr(node) {
      node.hidden = true;
      node.textContent = '';
    }
    function updateResendBtn() {
      const btn = resendBtnRef;
      if (!btn) return;
      btn.disabled = resendSeconds > 0;
      btn.textContent = resendSeconds > 0 ? `Resend code (${resendSeconds} s)` : 'Resend code';
    }
    function startResendCountdown() {
      stopTimer();
      resendSeconds = 30;
      timer = setInterval(() => {
        resendSeconds -= 1;
        if (resendSeconds <= 0) {
          stopTimer();
          resendSeconds = 0;
        }
        updateResendBtn();
      }, 1000);
    }

    function tabs() {
      const mk = (value, label) => h('button', {
        class: 'auth-tab' + (mode === value ? ' on' : ''),
        type: 'button',
        'aria-pressed': mode === value ? 'true' : 'false',
        onclick: () => {
          if (mode === value) return;
          mode = value;
          step = 'form';
          stopTimer();
          devCode = null;
          pending = null;
          render();
        },
      }, label);
      return h('div', { class: 'auth-tabs', role: 'group', 'aria-label': 'Sign in or register as a driver' }, mk('signin', 'Sign in'), mk('signup', 'New driver'));
    }

    async function requestCode(phone, kind, errNode, btn) {
      hideErr(errNode);
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Sending…';
      try {
        const data = await publicPost('/auth/otp/request', {
          phone,
          purpose: kind === 'signup' ? 'driver_signup' : 'driver_signin',
        });
        if (kind === 'signup') pending.phone = phone;
        else pending = { phone, mode: 'signin' };
        devCode = data && data.dev_code ? data.dev_code : null;
        step = 'code';
        startResendCountdown();
        render();
      } catch (err) {
        showErr(errNode, err && err.message ? err.message : 'Something went wrong. Please try again.');
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    function signinForm() {
      const phoneInput = h('input', { id: 'login-phone', name: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', value: signinPhone, required: true, placeholder: '+91 98765 43210' });
      phoneInput.addEventListener('input', () => { signinPhone = phoneInput.value; });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Send code');
      const form = h('form', { class: 'login-form', novalidate: '' },
        tabs(),
        field('Phone number', phoneInput, 'Test drivers: +911000000003 (3-wheeler) or +911000000006 (4-wheeler).'),
        err, submit);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        hideErr(err);
        const phone = phoneInput.value.trim();
        if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
          showErr(err, 'Enter a phone number with country code. Example: +911000000003.');
          phoneInput.focus();
          return;
        }
        signinPhone = phone;
        requestCode(phone, 'signin', err, submit);
      });
      return form;
    }

    function signupForm() {
      const nameInput = h('input', { id: 'su-name', type: 'text', maxlength: '120', autocomplete: 'name', placeholder: 'Your full name', value: signup.full_name });
      const phoneInput = h('input', { id: 'su-phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '+91 98765 43210', value: signup.phone });
      const typeSel = vehicleTypeSelect(signup.vehicle_type);
      typeSel.id = 'su-type';
      const numberInput = h('input', { id: 'su-number', type: 'text', maxlength: '20', placeholder: 'For example DL-05', value: signup.vehicle_number, class: 'upper' });
      const capInput = h('input', { id: 'su-capacity', type: 'number', inputmode: 'numeric', min: '50', max: '5000', step: '50', placeholder: String(defaultCapacity(signup.vehicle_type)), value: signup.capacity_kg });
      const licenseInput = h('input', { id: 'su-license', type: 'text', maxlength: '40', placeholder: 'Driving licence number', value: signup.license_number, class: 'upper' });
      nameInput.addEventListener('input', () => { signup.full_name = nameInput.value; });
      phoneInput.addEventListener('input', () => { signup.phone = phoneInput.value; });
      typeSel.addEventListener('change', () => {
        signup.vehicle_type = typeSel.value;
        capInput.placeholder = String(defaultCapacity(signup.vehicle_type));
      });
      numberInput.addEventListener('input', () => { signup.vehicle_number = numberInput.value; });
      capInput.addEventListener('input', () => { signup.capacity_kg = capInput.value; });
      licenseInput.addEventListener('input', () => { signup.license_number = licenseInput.value; });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Send code');
      const form = h('form', { class: 'login-form', novalidate: '' },
        tabs(),
        field('Full name', nameInput, 'Customers see this name on their trip.'),
        field('Phone number', phoneInput, 'Use a phone number with country code. Example: +919876543210.'),
        h('div', { class: 'inline-fields' }, field('Vehicle type', typeSel), field('Vehicle number', numberInput)),
        h('div', { class: 'inline-fields' }, field('Licence number', licenseInput), field('Capacity (kg)', capInput, 'Optional. Default: 500 kg for a 3-wheeler, 1,200 kg for a 4-wheeler.')),
        err, submit);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        hideErr(err);
        const fullName = nameInput.value.trim();
        const phone = phoneInput.value.trim();
        const vehicleNumber = numberInput.value.trim();
        const license = licenseInput.value.trim();
        const capRaw = capInput.value.trim();
        const cap = capRaw === '' ? undefined : Number(capRaw);
        if (fullName.length < 2) {
          showErr(err, 'Enter your full name.');
          nameInput.focus();
          return;
        }
        if (!/^\+?[1-9]\d{7,14}$/.test(phone)) {
          showErr(err, 'Enter a phone number with country code. Example: +919876543210.');
          phoneInput.focus();
          return;
        }
        if (vehicleNumber.length < 3) {
          showErr(err, 'Enter your vehicle number. Example: DL-05.');
          numberInput.focus();
          return;
        }
        if (license.length < 3) {
          showErr(err, 'Enter your driving licence number.');
          licenseInput.focus();
          return;
        }
        if (cap !== undefined && (!Number.isInteger(cap) || cap < 50 || cap > 5000)) {
          showErr(err, 'Capacity must be a whole number from 50 to 5000 kg.');
          capInput.focus();
          return;
        }
        signup.full_name = fullName;
        signup.phone = phone;
        signup.vehicle_number = vehicleNumber;
        signup.license_number = license;
        signup.vehicle_type = typeSel.value;
        signup.capacity_kg = capRaw;
        pending = {
          phone,
          mode: 'signup',
          profile: {
            full_name: fullName,
            license_number: license,
            vehicle_type: typeSel.value,
            vehicle_number: vehicleNumber,
            ...(cap !== undefined ? { capacity_kg: cap } : {}),
          },
        };
        requestCode(phone, 'signup', err, submit);
      });
      return form;
    }

    function codeStep() {
      const phone = pending.phone;
      const isSignup = pending.mode === 'signup';
      otpInput = h('input', { id: 'login-otp', name: 'code', class: 'otp-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', required: true });
      const errBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, isSignup ? 'Verify and send request' : 'Verify and sign in');
      const devBox = h('div', { class: 'dev-code', hidden: 'true' });
      if (devCode) {
        const useBtn = h('button', { class: 'link-btn', type: 'button', onclick: () => { otpInput.value = devCode; hideErr(errBox); otpInput.focus(); } }, 'Use code');
        devBox.replaceChildren(h('span', {}, 'Local test code: ', h('strong', {}, devCode)), useBtn);
        devBox.hidden = false;
      }
      const resendBtn = h('button', { class: 'link-btn', type: 'button' }, 'Resend code');
      resendBtnRef = resendBtn;
      updateResendBtn();
      resendBtn.addEventListener('click', async () => {
        resendBtn.disabled = true;
        hideErr(errBox);
        try {
          const data = await publicPost('/auth/otp/request', {
            phone: pending.phone,
            purpose: pending.mode === 'signup' ? 'driver_signup' : 'driver_signin',
          });
          devCode = data && data.dev_code ? data.dev_code : null;
          startResendCountdown();
          render();
          toast('We sent a new code.');
        } catch (err) {
          showErr(errBox, err && err.message ? err.message : 'Could not send a new code.');
          updateResendBtn();
        }
      });
      const changeBtn = h('button', { class: 'link-btn', type: 'button', onclick: () => { stopTimer(); step = 'form'; devCode = null; render(); } }, isSignup ? 'Change details' : 'Change number');
      const form = h('form', { class: 'login-form', novalidate: '' },
        h('p', { class: 'login-sent' }, `We sent a 6-digit code to ${phone}.`),
        field('6-digit code', otpInput),
        devBox,
        errBox,
        submit,
        h('div', { class: 'login-row' }, changeBtn, resendBtn));
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        hideErr(errBox);
        const code = otpInput.value.trim();
        if (!/^\d{6}$/.test(code)) {
          showErr(errBox, 'Enter the 6-digit code.');
          otpInput.focus();
          return;
        }
        const label = submit.textContent;
        submit.disabled = true;
        submit.textContent = isSignup ? 'Sending request…' : 'Checking…';
        try {
          let data;
          if (isSignup) {
            data = await publicPost('/auth/driver/register', { phone, code, ...pending.profile });
          } else {
            data = await publicPost('/auth/otp/verify', { phone, code, purpose: 'driver_signin' });
            if (data.user.role !== 'DRIVER') {
              publicPost('/auth/logout', { refresh_token: data.refresh_token }).catch(() => {});
              showErr(errBox, data.user.role === 'RIDER'
                ? 'This phone is not a driver account yet. Tap "New driver" and send a request to the admin.'
                : 'This phone belongs to a staff account. Use the admin console instead.');
              otpInput.value = '';
              return;
            }
          }
          stopTimer();
          onSignedIn(data, isSignup);
        } catch (err) {
          showErr(errBox, err && err.message ? err.message : 'Something went wrong. Please try again.');
        } finally {
          submit.disabled = false;
          submit.textContent = label;
        }
      });
      return form;
    }

    function render() {
      const card = h('div', { class: 'login-card login-card-wide' },
        h('div', { class: 'login-brand' },
          h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
          h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'Driver app'))),
        h('h1', {}, mode === 'signin' ? 'Sign in to drive' : 'Become a driver'),
        h('p', { class: 'login-sub' }, mode === 'signin'
          ? 'Enter your driver phone number. We send you a 6-digit code.'
          : 'Send your details to the admin. You can go online after the admin approves your account.'),
        step === 'form' ? (mode === 'signin' ? signinForm() : signupForm()) : codeStep(),
        h('p', { class: 'login-foot' }, 'Driver app. Sessions end after 30 minutes with no activity. ', h('a', { href: '/' }, 'All apps')));
      root.replaceChildren(card);
      if (step === 'code' && otpInput) {
        setTimeout(() => otpInput.focus(), 0);
      }
    }

    render();
    return {
      node: root,
      destroy() {
        stopTimer();
      },
    };
  }

  // ------------------------------------------------------------------ router

  function router() {
    stopTimers();
    destroyMap();
    closeDialog();
    const token = ++state.token;
    const app = appEl();
    if (!app) return;
    if (state.loginCleanup) {
      state.loginCleanup();
      state.loginCleanup = null;
    }

    if (auth.isIdle()) {
      auth.endSession('You were signed out after 30 minutes with no activity.');
      return;
    }

    const user = auth.user();
    const { path } = parseHash();

    if (!user) {
      if (path !== '/login') {
        location.replace('#/login');
        return;
      }
      const login = buildDriverLogin({
        onSignedIn(data, isSignup) {
          auth.startSession(data);
          state.flash = '';
          toast(isSignup ? 'Request sent to the admin for approval.' : `Welcome, ${data.user.full_name || 'driver'}.`);
          navigate('#/home');
        },
      });
      state.loginCleanup = login.destroy;
      app.replaceChildren(login.node);
      if (state.flash) {
        toast(state.flash);
        state.flash = '';
      }
      return;
    }

    if (!path || path === '/' || path === '/login') {
      location.replace('#/home');
      return;
    }
    if (path === '/home') {
      viewHome(app);
      return;
    }
    if (path === '/earnings') {
      viewEarnings(app);
      return;
    }
    if (path === '/account') {
      viewAccount(app);
      return;
    }
    const tripMatch = path.match(/^\/trip\/(.+)$/);
    if (tripMatch) {
      viewTrip(app, decodeURIComponent(tripMatch[1]));
      return;
    }
    location.replace('#/home');
    void token;
  }

  // ------------------------------------------------------------------ home (approval + duty + map + offers)

  function viewHome(app) {
    stopTimers();
    destroyMap();
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/home', content));
    content.replaceChildren(loadingBlock('Loading your driver account…'));

    (async () => {
      try {
        const profile = await auth.api('/drivers/me');
        if (token !== state.token) return;
        if (profile.verification_status !== 'APPROVED') showApproval(profile);
        else startApprovedHome(profile);
      } catch (err) {
        if (token !== state.token) return;
        content.replaceChildren(errorBlock(err, () => viewHome(app)));
      }
    })();

    // ---------------------------------------------------------------- approval screen

    function showApproval(profile) {
      clearOnlineFlag();
      stopTimers();
      const pending = ['SUBMITTED', 'PENDING', 'IN_REVIEW'].includes(profile.verification_status);
      const rejected = profile.verification_status === 'REJECTED';
      const head = h('div', { class: 'page-title' },
        h('h1', {}, 'Driver approval'),
        h('p', {}, pending ? 'Your request is with the admin team.' : 'Your request needs a change before approval.'));
      const vehicleText = profile.vehicle
        ? `${profile.vehicle.vehicle_number} · ${vehicleShort(profile.vehicle.vehicle_type)} · ${profile.vehicle.capacity_kg} kg`
        : '—';
      const statusCard = h('div', { class: 'card approval-card ' + (rejected ? 'rejected' : 'pending') },
        h('div', { class: 'approval-icon', 'aria-hidden': 'true' }, icon(rejected ? 'alert' : 'clock')),
        h('h2', {}, pending ? 'Waiting for admin approval' : 'Request rejected'),
        h('p', {}, pending
          ? 'We sent your details to the admin. You can go online and take trips after the admin approves your account. Keep this page open — it checks for approval by itself.'
          : `The admin did not approve your request. Reason: ${profile.verification_reason || 'Not given.'}`),
        h('dl', { class: 'kv approval-kv' },
          h('div', {}, h('dt', {}, 'Status'), h('dd', {}, chip(profile.verification_status, pending ? 'Waiting for approval' : 'Rejected'))),
          h('div', {}, h('dt', {}, 'Name'), h('dd', {}, profile.full_name || '—')),
          h('div', {}, h('dt', {}, 'Phone'), h('dd', {}, profile.phone || '—')),
          h('div', {}, h('dt', {}, 'Vehicle'), h('dd', {}, vehicleText)),
          h('div', {}, h('dt', {}, 'Licence'), h('dd', {}, profile.license_number || '—'))));

      const nodes = [head, statusCard];
      if (rejected) nodes.push(reapplyForm(profile));
      else nodes.push(h('div', { class: 'callout' }, icon('info'), h('p', {}, 'You cannot go online or get trip requests before approval.')));
      nodes.push(h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => auth.endSession() }, icon('logout'), 'Sign out'));
      content.replaceChildren(...nodes);

      if (pending) {
        state.pollTimer = setInterval(async () => {
          try {
            const fresh = await auth.api('/drivers/me');
            if (token !== state.token) return;
            if (fresh.verification_status === 'APPROVED') {
              stopTimers();
              toast('Your driver account is approved. You can go online.');
              viewHome(app);
            } else if (fresh.verification_status !== profile.verification_status || fresh.verification_reason !== profile.verification_reason) {
              viewHome(app);
            }
          } catch {
            /* try again on the next tick */
          }
        }, 5000);
      }
    }

    function reapplyForm(profile) {
      const nameInput = h('input', { id: 're-name', type: 'text', maxlength: '120', value: profile.full_name || '', placeholder: 'Your full name', autocomplete: 'name' });
      const licenseInput = h('input', { id: 're-license', type: 'text', maxlength: '40', value: profile.license_number || '', placeholder: 'Driving licence number', class: 'upper' });
      const typeSel = vehicleTypeSelect(profile.vehicle ? profile.vehicle.vehicle_type : '3w');
      const numberInput = h('input', { id: 're-number', type: 'text', maxlength: '20', value: profile.vehicle ? profile.vehicle.vehicle_number : '', placeholder: 'For example DL-05', class: 'upper' });
      const capInput = h('input', { id: 're-capacity', type: 'number', min: '50', max: '5000', step: '50', inputmode: 'numeric', value: profile.vehicle ? String(profile.vehicle.capacity_kg) : '500' });
      const errBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'button' }, 'Send request again');
      submit.addEventListener('click', async () => {
        errBox.hidden = true;
        const fullName = nameInput.value.trim();
        const license = licenseInput.value.trim();
        const vehicleNumber = numberInput.value.trim();
        const capRaw = capInput.value.trim();
        const cap = capRaw === '' ? undefined : Number(capRaw);
        if (fullName.length < 2) {
          showFormErr(errBox, 'Enter your full name.');
          return;
        }
        if (license.length < 3) {
          showFormErr(errBox, 'Enter your driving licence number.');
          return;
        }
        if (vehicleNumber.length < 3) {
          showFormErr(errBox, 'Enter your vehicle number. Example: DL-05.');
          return;
        }
        if (cap !== undefined && (!Number.isInteger(cap) || cap < 50 || cap > 5000)) {
          showFormErr(errBox, 'Capacity must be a whole number from 50 to 5000 kg.');
          return;
        }
        submit.disabled = true;
        submit.textContent = 'Sending…';
        try {
          await auth.api('/drivers/reapply', {
            method: 'POST',
            body: {
              full_name: fullName,
              license_number: license,
              vehicle_type: typeSel.value,
              vehicle_number: vehicleNumber,
              ...(cap !== undefined ? { capacity_kg: cap } : {}),
            },
          });
          toast('Request sent to the admin again.');
          viewHome(app);
        } catch (err) {
          showFormErr(errBox, err.message || 'Could not send the request. Try again.');
          submit.disabled = false;
          submit.textContent = 'Send request again';
        }
      });
      return h('div', { class: 'card form-stack' },
        h('h2', {}, 'Change your details and send again'),
        field('Full name', nameInput),
        field('Licence number', licenseInput),
        h('div', { class: 'inline-fields' }, field('Vehicle type', typeSel), field('Vehicle number', numberInput)),
        field('Capacity (kg)', capInput),
        errBox,
        submit);
    }

    function showFormErr(node, message) {
      node.textContent = message;
      node.hidden = false;
    }

    // ---------------------------------------------------------------- approved driver home

    function startApprovedHome(profile) {
      let online = isOnline();
      let activeBooking = null;
      let currentOffer = null;
      let sendingLocation = false;
      let coords = loadCoords();
      let nearby = { requests: [] };
      let map = null;
      let mapSig = '';

      const head = h('div', { class: 'page-title' },
        h('div', { class: 'head-row' },
          h('div', {}, h('h1', {}, `Hello, ${(profile.full_name || 'driver').split(' ')[0]}`), h('p', {}, 'Your driver dashboard.')),
          h('span', { class: 'chip chip-success' }, `★ ${Number(profile.rating || 5).toFixed(1)}`)));
      const dutyWrap = h('div', {});
      const activeWrap = h('div', {});
      const offerWrap = h('div', {});
      const mapHost = h('div', { class: 'cargo-map driver-map' });
      const mapSummary = h('p', { class: 'hint map-status' }, '');
      const onlineChip = h('span', { class: 'chip chip-neutral' }, 'Offline');
      const mapCard = h('div', { class: 'card map-card' },
        h('div', { class: 'map-card-head' }, h('h2', {}, 'Map'), onlineChip),
        h('div', { class: 'map-shell' }, mapHost),
        h('div', { class: 'map-tools' },
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: usePhoneLocation }, icon('navigation'), 'Use my phone location'),
          h('span', { class: 'small muted' }, 'Tap the map to move your pin.' + (online ? ' Updates while online.' : ''))),
        h('div', { class: 'map-legend' },
          h('span', {}, h('span', { class: 'legend-dot driver', 'aria-hidden': 'true' }), 'You'),
          h('span', {}, h('span', { class: 'legend-dot req', 'aria-hidden': 'true' }), 'Customer pickup request')),
        mapSummary);
      content.replaceChildren(head, dutyWrap, activeWrap, mapCard, offerWrap);

      try {
        map = MapKit.create(mapHost, { center: coords, zoom: 13, scrollWheelZoom: false });
        state.map = map;
        map.setMe(coords);
        map.onPick(({ lat, lng }) => {
          applyCoords({ lat, lng });
          toast('Location set on the map.');
          if (online) sendLocation();
        });
        setTimeout(() => {
          if (map) map.invalidate();
        }, 80);
      } catch {
        mapHost.replaceChildren(h('div', { class: 'map-empty' }, 'The map is not available now.'));
      }

      function applyCoords(point) {
        coords = { lat: Number(point.lat), lng: Number(point.lng) };
        saveCoords(coords);
        if (map) map.setMe(coords);
      }

      function usePhoneLocation() {
        if (!navigator.geolocation) {
          toast('This browser cannot read your phone location. Tap the map to set your location.', 'error');
          return;
        }
        navigator.geolocation.getCurrentPosition((pos) => {
          applyCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          toast('Location updated from your phone.');
          if (online) sendLocation();
        }, () => {
          toast('Could not get your phone location. Tap the map to set your location.', 'error');
        }, { enableHighAccuracy: true, timeout: 8000 });
      }

      function refreshGps() {
        if (!navigator.geolocation) return;
        navigator.geolocation.getCurrentPosition((pos) => {
          applyCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          sendLocation();
        }, () => {}, { enableHighAccuracy: true, timeout: 6000, maximumAge: 4000 });
      }

      function renderDuty() {
        const busy = Boolean(activeBooking);
        onlineChip.className = 'chip ' + (online ? 'chip-success' : 'chip-neutral');
        onlineChip.textContent = online ? (busy ? 'Online · on a trip' : 'Online') : 'Offline';
        const btn = online
          ? h('button', { class: 'btn btn-danger-outline btn-lg btn-block', type: 'button', disabled: busy, onclick: goOffline }, icon('power'), 'Go offline')
          : h('button', { class: 'btn btn-success btn-lg btn-block', type: 'button', onclick: goOnline }, icon('power'), 'Go online');
        dutyWrap.replaceChildren(h('div', { class: 'card duty-card' + (online ? ' online' : '') },
          h('div', { class: 'duty-head' },
            h('span', { class: 'duty-dot', 'aria-hidden': 'true' }),
            h('div', {},
              h('h2', {}, online ? 'You are online' : 'You are offline'),
              h('p', {}, online
                ? (busy ? 'Finish your active trip. New offers wait until you are free.' : 'Trip requests near you show up here. Keep this screen open.')
                : 'Go online to receive trip requests and see customer pickups on the map.'))),
          btn,
          online && busy ? h('p', { class: 'hint center' }, 'Finish your current trip before you go offline.') : null));
      }

      function renderActive() {
        if (!activeBooking) {
          activeWrap.replaceChildren();
          return;
        }
        const b = activeBooking;
        activeWrap.replaceChildren(h('div', { class: 'card active-card' },
          h('div', { class: 'head-row' }, h('h2', {}, 'Active trip'), chip(b.status, STATUS_LABEL[b.status] || humanize(b.status))),
          routeLine(b.pickup, b.dropoff),
          h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: () => navigate('#/trip/' + encodeURIComponent(b.id)) }, 'Continue trip', icon('arrowRight'))));
      }

      function updateMap(allowFit) {
        if (!map) return;
        map.setMe(coords);
        const active = activeBooking || (nearby && nearby.active_trip) || null;
        map.setPickup(active ? active.pickup : null);
        map.setDropoff(active ? active.dropoff : null);
        const requests = online ? (nearby.requests || []) : [];
        map.setRequests(requests.map((r) => ({
          id: r.booking_id,
          lat: r.pickup.lat,
          lng: r.pickup.lng,
          title: `${r.category_name} · ${vehicleShort(r.vehicle_type)}`,
          lines: [
            r.pickup.address,
            `${fmtMoney(r.estimated_fare)} estimated fare`,
            r.pickup_distance_km !== null && r.pickup_distance_km !== undefined ? `${Number(r.pickup_distance_km).toFixed(1)} km from you` : null,
          ].filter(Boolean),
        })));
        const sig = (online ? 'on' : 'off') + '|' + (active ? active.id : '') + '|' + requests.map((r) => r.booking_id).join(',');
        if (allowFit && sig !== mapSig) {
          mapSig = sig;
          const pts = [coords, ...(active ? [active.pickup, active.dropoff] : []), ...requests.map((r) => r.pickup)];
          map.fit(pts, { maxZoom: 14 });
        }
        mapSummary.textContent = !online
          ? 'Go online to see customer pickup requests near you.'
          : requests.length === 0
            ? 'No open customer requests near you right now. New requests show here and as trip offers.'
            : `${requests.length} customer request${requests.length > 1 ? 's' : ''} waiting near you. Tap a pin to see the details.`;
      }

      async function sendLocation() {
        if (sendingLocation) return;
        sendingLocation = true;
        try {
          await auth.api('/drivers/location', { method: 'POST', body: { points: [{ lat: coords.lat, lng: coords.lng }] } });
        } catch {
          /* the next ping tries again */
        } finally {
          sendingLocation = false;
        }
      }

      async function refreshNearby() {
        if (!online) {
          nearby = { requests: [] };
          updateMap();
          return;
        }
        try {
          const data = await auth.api('/drivers/nearby');
          if (token !== state.token) return;
          if (data && data.approved === false) {
            viewHome(app);
            return;
          }
          if (data && data.online === false && online) {
            online = false;
            setOnlineFlag(false);
            clearOffers();
            stopOnlineLoop();
            renderDuty();
          }
          nearby = data || { requests: [] };
          updateMap(true);
        } catch {
          /* next poll tries again */
        }
      }

      function clearOfferTick() {
        if (state.offerTick) {
          clearInterval(state.offerTick);
          state.offerTick = null;
        }
      }

      function clearOffers() {
        currentOffer = null;
        clearOfferTick();
        offerWrap.replaceChildren();
      }

      function showOffer(offer) {
        clearOfferTick();
        currentOffer = offer;
        const toastRegion = document.getElementById('toast-region');
        if (toastRegion) toastRegion.replaceChildren();
        const countEl = h('div', { class: 'offer-count' }, '');
        const acceptBtn = h('button', { class: 'btn btn-success btn-lg', type: 'button' }, 'Accept');
        const declineBtn = h('button', { class: 'btn btn-outline btn-lg', type: 'button' }, 'Decline');
        acceptBtn.addEventListener('click', () => acceptOffer(offer, acceptBtn, declineBtn));
        declineBtn.addEventListener('click', () => rejectOffer(offer, acceptBtn, declineBtn));

        const card = h('div', { class: 'offer-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'offer-title' },
          h('div', { class: 'offer-top' }, h('span', { class: 'offer-label' }, 'New trip request'), countEl),
          h('h2', { id: 'offer-title' }, `Estimated fare ${fmtMoney(offer.estimated_fare)}`),
          h('div', { class: 'offer-tags' },
            h('span', { class: 'chip chip-warning' }, offer.category_name || humanize(offer.category)),
            h('span', { class: 'chip chip-neutral' }, vehicleShort(offer.vehicle_type))),
          routeLine({ address: offer.pickup_address }, { address: offer.drop_address }),
          h('div', { class: 'offer-meta' }, `Trip distance ${fmtDistance(offer.distance_km)}. Accept before the timer ends.`),
          h('div', { class: 'offer-actions' }, declineBtn, acceptBtn));
        offerWrap.replaceChildren(h('div', { class: 'offer-overlay' }, card));

        function updateCount() {
          const left = Math.ceil((new Date(offer.expires_at).getTime() - Date.now()) / 1000);
          if (left <= 0) {
            clearOfferTick();
            if (currentOffer && currentOffer.offer_id === offer.offer_id) {
              currentOffer = null;
              offerWrap.replaceChildren();
              pollOffers();
            }
            return;
          }
          countEl.textContent = `Auto-declined in 0:${String(left).padStart(2, '0')}`;
        }
        updateCount();
        state.offerTick = setInterval(updateCount, 500);
        setTimeout(() => {
          if (document.body.contains(acceptBtn)) acceptBtn.focus();
        }, 0);
      }

      async function acceptOffer(offer, acceptBtn, declineBtn) {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        const label = acceptBtn.textContent;
        acceptBtn.textContent = 'Accepting…';
        try {
          const booking = await auth.api('/offers/' + encodeURIComponent(offer.offer_id) + '/accept', { method: 'POST', body: {} });
          clearOffers();
          stopTimers();
          toast('Trip accepted. Go to the pickup point.');
          navigate('#/trip/' + encodeURIComponent(booking.id));
        } catch (err) {
          toast(err.message || 'Could not accept this trip.', 'error');
          clearOffers();
          acceptBtn.disabled = false;
          declineBtn.disabled = false;
          acceptBtn.textContent = label;
          pollOffers();
        }
      }

      async function rejectOffer(offer, acceptBtn, declineBtn) {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        try {
          await auth.api('/offers/' + encodeURIComponent(offer.offer_id) + '/reject', { method: 'POST', body: {} });
        } catch {
          /* already expired is fine */
        }
        if (currentOffer && currentOffer.offer_id === offer.offer_id) clearOffers();
        pollOffers();
      }

      async function pollOffers() {
        if (!online || activeBooking) {
          if (currentOffer) clearOffers();
          return;
        }
        try {
          const data = await auth.api('/drivers/offers');
          if (token !== state.token) return;
          const offers = (data && data.offers) || [];
          const top = offers[0] || null;
          if (!top) {
            if (currentOffer) clearOffers();
            return;
          }
          if (!currentOffer || currentOffer.offer_id !== top.offer_id) showOffer(top);
        } catch {
          /* next poll tries again */
        }
      }

      function startOnlineLoop() {
        if (!state.offerPollTimer) {
          state.offerPollTimer = setInterval(() => {
            if (online && !activeBooking) pollOffers();
          }, 2500);
        }
        if (!state.locationTimer) {
          state.locationTimer = setInterval(() => {
            if (online) sendLocation();
          }, 5000);
        }
        if (!state.nearbyTimer) {
          state.nearbyTimer = setInterval(() => {
            if (online) refreshNearby();
          }, 4000);
        }
        if (!state.gpsTimer) {
          state.gpsTimer = setInterval(() => {
            if (online) refreshGps();
          }, 15000);
        }
      }

      function stopOnlineLoop() {
        for (const key of ['offerPollTimer', 'locationTimer', 'nearbyTimer', 'gpsTimer']) {
          if (state[key]) {
            clearInterval(state[key]);
            state[key] = null;
          }
        }
      }

      async function goOnline() {
        try {
          await auth.api('/drivers/online', { method: 'POST', body: {} });
          online = true;
          setOnlineFlag(true);
          toast('You are online.');
          renderDuty();
          updateMap(true);
          refreshGps();
          sendLocation();
          startOnlineLoop();
          pollOffers();
          refreshNearby();
        } catch (err) {
          toast(err.message || 'Could not go online.', 'error');
        }
      }

      async function goOffline() {
        try {
          await auth.api('/drivers/offline', { method: 'POST', body: {} });
          online = false;
          setOnlineFlag(false);
          clearOffers();
          stopOnlineLoop();
          nearby = { requests: [] };
          updateMap(true);
          toast('You are offline.');
          renderDuty();
        } catch (err) {
          toast(err.message || 'Could not go offline.', 'error');
        }
      }

      async function refreshActive() {
        try {
          const data = await auth.api('/bookings');
          if (token !== state.token) return;
          const trips = (data && data.bookings) || [];
          const next = trips.find((t) => ACTIVE_STATUSES.includes(t.status)) || null;
          const changed = (next && next.id) !== (activeBooking && activeBooking.id) || (next && activeBooking && next.status !== activeBooking.status);
          activeBooking = next;
          if (changed) {
            renderActive();
            renderDuty();
            updateMap(true);
          }
          if (activeBooking && currentOffer) clearOffers();
        } catch {
          /* ignore poll errors */
        }
      }

      renderDuty();
      renderActive();
      updateMap(false);
      refreshActive();
      state.pollTimer = setInterval(refreshActive, 4000);
      if (online) {
        startOnlineLoop();
        pollOffers();
        refreshNearby();
        refreshGps();
      }
    }
  }

  // ------------------------------------------------------------------ trip view (driver steps)

  function viewTrip(app, id) {
    if (tripUi.id !== id) tripUi = { id, score: 0, comment: '', skip: false };
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/home', content));
    content.replaceChildren(loadingBlock('Loading trip…'));
    destroyMap();

    let latest = null;
    let lastJson = '';
    let coords = loadCoords();
    let sending = false;
    const tripMap = { wrap: null, host: null, map: null, fitted: false, fullscreen: false, fullscreenBtn: null };

    function setTripFullscreen(on) {
      if (!tripMap.wrap) return;
      tripMap.fullscreen = Boolean(on);
      tripMap.wrap.classList.toggle('map-fullscreen', tripMap.fullscreen);
      document.body.classList.toggle('map-fullscreen-open', tripMap.fullscreen);
      if (tripMap.fullscreenBtn) {
        tripMap.fullscreenBtn.setAttribute('aria-pressed', tripMap.fullscreen ? 'true' : 'false');
        tripMap.fullscreenBtn.replaceChildren(
          icon(tripMap.fullscreen ? 'collapse' : 'expand'),
          h('span', {}, tripMap.fullscreen ? 'Exit full screen' : 'Full screen'));
      }
      if (tripMap.map) tripMap.map.invalidate();
    }

    function tripMapCard(b) {
      if (!tripMap.wrap) {
        tripMap.host = h('div', { class: 'cargo-map driver-map' });
        tripMap.fullscreenBtn = h('button', {
          class: 'btn btn-outline btn-sm map-fullscreen-btn',
          type: 'button',
          'aria-pressed': 'false',
          onclick: () => setTripFullscreen(!tripMap.fullscreen),
        }, icon('expand'), h('span', {}, 'Full screen'));
        tripMap.wrap = h('div', { class: 'card map-card' },
          h('div', { class: 'map-card-head' },
            h('h2', {}, 'Trip map'),
            h('div', { class: 'map-card-actions' },
              h('span', { class: 'chip chip-info' }, 'Live'),
              tripMap.fullscreenBtn)),
          h('div', { class: 'map-shell' }, tripMap.host),
          h('div', { class: 'map-tools' },
            h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => usePhoneLocation() }, icon('navigation'), 'Use my phone location'),
            h('span', { class: 'small muted' }, 'Tap the map to move your pin.')),
          h('div', { class: 'map-legend' },
            h('span', {}, h('span', { class: 'legend-dot driver', 'aria-hidden': 'true' }), 'You'),
            h('span', {}, h('span', { class: 'legend-dot a', 'aria-hidden': 'true' }), 'Pickup'),
            h('span', {}, h('span', { class: 'legend-dot b', 'aria-hidden': 'true' }), 'Drop-off')),
          h('p', { class: 'hint map-status' }, 'The rider sees your live location while the trip is active. Trip steps update by themselves from your location.'));
      }
      if (!tripMap.map) {
        try {
          tripMap.map = MapKit.create(tripMap.host, { center: b.pickup, zoom: 12 });
          state.map = tripMap.map;
          tripMap.map.onPick(({ lat, lng }) => {
            coords = { lat, lng };
            saveCoords(coords);
            tripMap.map.setDriver(coords);
            toast('Location set on the map.');
            pingLocation();
          });
        } catch {
          tripMap.host.replaceChildren(h('div', { class: 'map-empty' }, 'The map is not available now.'));
        }
      }
      if (tripMap.map) {
        tripMap.map.setPickup(b.pickup);
        tripMap.map.setDropoff(b.dropoff);
        tripMap.map.setDriver(coords);
        if (!tripMap.fitted) {
          tripMap.fitted = true;
          tripMap.map.fit([coords, b.pickup, b.dropoff], { maxZoom: 14 });
        }
      }
      return tripMap.wrap;
    }

    async function pingLocation() {
      if (sending) return;
      sending = true;
      try {
        await auth.api('/drivers/location', { method: 'POST', body: { points: [{ lat: coords.lat, lng: coords.lng }] } });
      } catch {
        /* next ping tries again */
      } finally {
        sending = false;
      }
    }

    function refreshGpsAndPing() {
      if (!navigator.geolocation) {
        pingLocation();
        return;
      }
      navigator.geolocation.getCurrentPosition((pos) => {
        coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        saveCoords(coords);
        if (tripMap.map) tripMap.map.setDriver(coords);
        pingLocation();
      }, () => pingLocation(), { enableHighAccuracy: true, timeout: 6000, maximumAge: 2000 });
    }

    function usePhoneLocation() {
      if (!navigator.geolocation) {
        toast('This browser cannot read your phone location. Tap the map to set your location.', 'error');
        return;
      }
      navigator.geolocation.getCurrentPosition((pos) => {
        coords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        saveCoords(coords);
        if (tripMap.map) tripMap.map.setDriver(coords);
        toast('Location updated from your phone.');
        pingLocation();
      }, () => {
        toast('Could not get your phone location. Tap the map to set your location.', 'error');
      }, { enableHighAccuracy: true, timeout: 8000 });
    }

    function startTripPings() {
      if (state.locationTimer) return;
      refreshGpsAndPing();
      state.locationTimer = setInterval(() => {
        if (latest && ACTIVE_STATUSES.includes(latest.status)) refreshGpsAndPing();
      }, 3000);
    }

    function render() {
      const b = latest;
      const nodes = [];
      nodes.push(h('div', { class: 'head-row' },
        h('button', { class: 'back-link', type: 'button', onclick: () => navigate('#/home') }, icon('arrowLeft'), 'Home'),
        chip(b.status, STATUS_LABEL[b.status] || humanize(b.status))));

      if (ACTIVE_STATUSES.includes(b.status)) {
        const copy = {
          ACCEPTED: ['Go to the pickup point', 'Head to the pickup point. Your trip starts by itself from your live location.'],
          EN_ROUTE_TO_PICKUP: ['Head to the pickup point', 'Keep the app open. The trip marks "At pickup" by itself when you reach the pickup point.'],
          ARRIVED_PICKUP: ['At the pickup point', 'Load the items. The trip starts by itself when you drive away toward the drop-off. Waiting is free for 5 min after you arrive, then $0.50/min.'],
          IN_TRANSIT: ['Drive to the drop-off', 'Keep the app open. The trip completes by itself when you reach the drop-off point.'],
        }[b.status];
        nodes.push(h('div', { class: 'card status-card' }, h('h2', {}, copy[0]), h('p', {}, copy[1])));
        nodes.push(tripMapCard(b));
        nodes.push(h('div', { class: 'callout' }, icon('info'), h('p', {}, 'Automatic tracking is on. Your phone location updates the trip steps and the rider map. You do not need to tap step buttons.')));
        nodes.push(h('div', { class: 'card route-line' }, routeLine(b.pickup, b.dropoff)));
        nodes.push(fareBlock(b));

        if (b.actions && b.actions.can_cancel) {
          nodes.push(h('button', { class: 'btn btn-danger-outline btn-block', type: 'button', onclick: () => openCancelDialog() }, 'Cancel trip'));
        }
      }

      if (b.status === 'COMPLETED') {
        const fare = b.final_fare !== null && b.final_fare !== undefined ? b.final_fare : b.estimate.amount;
        nodes.push(h('div', { class: 'card status-card' },
          h('h2', {}, 'Trip complete'),
          h('p', {}, `You earned ${fmtMoney(fare)} on this trip. The rider pays through the app.${b.timestamps.completed_at ? ' Finished ' + fmtDateTime(b.timestamps.completed_at) + '.' : ''}`)));
        nodes.push(h('div', { class: 'card route-line' }, routeLine(b.pickup, b.dropoff)));
        nodes.push(fareBlock(b));
        nodes.push(h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => navigate('#/home') }, 'Back to home'));
      }

      if (b.status === 'CANCELLED') {
        nodes.push(h('div', { class: 'card status-card' }, h('h2', {}, 'Trip cancelled'), h('p', {}, 'This trip is cancelled. Go back home to get new requests.')));
        nodes.push(h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => navigate('#/home') }, 'Back to home'));
      }

      content.replaceChildren(...nodes);
      if (ACTIVE_STATUSES.includes(b.status)) {
        if (tripMap.map) tripMap.map.invalidate();
      } else if (tripMap.map) {
        destroyMap();
        tripMap.map = null;
        tripMap.wrap = null;
        tripMap.host = null;
        tripMap.fullscreen = false;
        tripMap.fullscreenBtn = null;
        tripMap.fitted = false;
      }
    }

    async function refresh() {
      try {
        const data = await auth.api('/bookings/' + encodeURIComponent(id));
        if (token !== state.token) return;
        // Driver location must not rebuild the page while the marker moves.
        const json = JSON.stringify(data, (key, value) => (key === 'location' ? (value ? 'live' : null) : value));
        if (json !== lastJson) {
          lastJson = json;
          latest = data;
          render();
        } else {
          latest = data;
          if (ACTIVE_STATUSES.includes(data.status) && tripMap.map) tripMapCard(data);
        }
        if (ACTIVE_STATUSES.includes(data.status)) startTripPings();
        if (TERMINAL_STATUSES.includes(data.status)) {
          if (state.pollTimer) {
            clearInterval(state.pollTimer);
            state.pollTimer = null;
          }
          if (state.locationTimer) {
            clearInterval(state.locationTimer);
            state.locationTimer = null;
          }
        } else if (!state.pollTimer) {
          state.pollTimer = setInterval(refresh, 2500);
        }
      } catch (err) {
        if (token !== state.token) return;
        if (!latest) {
          content.replaceChildren(errorBlock(err, () => { content.replaceChildren(loadingBlock('Loading trip…')); refresh(); }));
        }
      }
    }

    function openCancelDialog() {
      confirmDialog({
        title: 'Cancel this trip?',
        description: 'The rider gets a full refund. Cancel only if you cannot complete this trip.',
        submitLabel: 'Cancel trip',
        cancelLabel: 'Keep trip',
        tone: 'danger',
        onSubmit: async () => {
          const data = await auth.api('/bookings/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: { reason: 'driver_cancelled' } });
          toast(data.message || 'Trip cancelled.');
          lastJson = '';
          await refresh();
        },
      });
    }

    refresh();
  }

  // ------------------------------------------------------------------ earnings

  function viewEarnings(app) {
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/earnings', content));
    const head = h('div', { class: 'head-row' },
      h('div', { class: 'page-title' }, h('h1', {}, 'Earnings'), h('p', {}, 'Completed trips and what you earned.')),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => viewEarnings(app) }, icon('refresh'), 'Refresh'));
    const body = h('div', {});
    content.replaceChildren(head, body);
    body.replaceChildren(loadingBlock('Loading earnings…'));

    (async () => {
      try {
        const data = await auth.api('/drivers/earnings');
        if (token !== state.token) return;
        const trips = (data && data.trips) || [];
        const now = new Date();
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const mondayOffset = (now.getDay() + 6) % 7;
        const startWeek = startToday - mondayOffset * 86400000;
        let today = 0;
        let week = 0;
        for (const t of trips) {
          const ts = new Date(t.completed_at).getTime();
          if (ts >= startToday) today += Number(t.fare);
          if (ts >= startWeek) week += Number(t.fare);
        }

        const kpis = h('div', { class: 'kpi-row' },
          h('div', { class: 'card kpi-card' }, h('div', { class: 'kpi-label' }, 'Today'), h('div', { class: 'kpi-value' }, fmtMoney(today)), h('div', { class: 'kpi-sub' }, 'Completed fares')),
          h('div', { class: 'card kpi-card' }, h('div', { class: 'kpi-label' }, 'This week'), h('div', { class: 'kpi-value' }, fmtMoney(week)), h('div', { class: 'kpi-sub' }, 'Since Monday')),
          h('div', { class: 'card kpi-card' }, h('div', { class: 'kpi-label' }, 'All time'), h('div', { class: 'kpi-value' }, fmtMoney(data && data.total_earnings)), h('div', { class: 'kpi-sub' }, `${(data && data.trip_count) || 0} trips`)),
          h('div', { class: 'card kpi-card' }, h('div', { class: 'kpi-label' }, 'Trips done'), h('div', { class: 'kpi-value' }, String((data && data.trip_count) || 0)), h('div', { class: 'kpi-sub' }, 'All time')));

        const list = trips.length === 0
          ? emptyBlock({ title: 'No completed trips yet', text: 'Finish a trip and your fare shows here.', iconName: 'wallet' })
          : h('div', { class: 'earn-list' }, trips.map((t) =>
              h('div', { class: 'earn-item' },
                h('div', {}, h('div', { class: 'earn-date' }, fmtDateTime(t.completed_at)), h('div', { class: 'earn-id' }, 'Booking ' + t.booking_id)),
                h('div', { class: 'earn-fare' }, fmtMoney(t.fare)))));

        body.replaceChildren(kpis, list);
      } catch (err) {
        if (token !== state.token) return;
        body.replaceChildren(errorBlock(err, () => viewEarnings(app)));
      }
    })();
  }

  // ------------------------------------------------------------------ account

  function viewAccount(app) {
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/account', content));
    const title = h('div', { class: 'page-title' }, h('h1', {}, 'Account'), h('p', {}, 'Your driver profile.'));

    (async () => {
      let me;
      try {
        me = await auth.api('/me');
      } catch (err) {
        if (token !== state.token) return;
        content.replaceChildren(title, errorBlock(err, () => viewAccount(app)));
        return;
      }
      if (token !== state.token) return;

      const initial = ((me.full_name || me.phone || 'D').trim().charAt(0) || 'D').toUpperCase();
      const nameInput = h('input', { id: 'drv-name', type: 'text', maxlength: '120', value: me.full_name || '', placeholder: 'Your name', autocomplete: 'name' });
      const saveName = h('button', { class: 'btn btn-primary btn-block', type: 'button' }, 'Save name');
      saveName.addEventListener('click', async () => {
        saveName.disabled = true;
        try {
          const data = await auth.api('/me', { method: 'PATCH', body: { full_name: nameInput.value.trim() } });
          const s = auth.load();
          if (s) {
            s.user.full_name = data.full_name;
            auth.save(s);
          }
          toast('Name saved.');
          viewAccount(app);
        } catch (err) {
          toast(err.message || 'Could not save your name.', 'error');
          saveName.disabled = false;
        }
      });

      const profileCard = h('div', { class: 'card' },
        h('div', { class: 'profile-row' },
          h('div', { class: 'profile-avatar', 'aria-hidden': 'true' }, initial),
          h('div', {}, h('div', { class: 'profile-name' }, me.full_name || 'Driver'), h('div', { class: 'profile-phone' }, me.phone))),
        h('div', { class: 'form-stack' }, field('Your name', nameInput), saveName));

      const signOut = h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => auth.endSession() }, icon('logout'), 'Sign out');

      content.replaceChildren(
        title,
        profileCard,
        h('div', { class: 'callout' }, icon('info'), h('p', {}, 'Your account must be approved by the ops team before you can go online. If going online fails, ask the admin to check your documents.')),
        signOut,
        h('p', { class: 'small muted center' }, 'Local demo. Earnings and payments use a mock gateway.'));
    })();
  }

  // ------------------------------------------------------------------ boot

  window.addEventListener('hashchange', router);
  auth.startIdleWatch();
  router();
})();
