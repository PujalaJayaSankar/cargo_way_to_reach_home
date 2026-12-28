/* Cargo customer (rider) web app. Requires /shared/core.js (window.CargoCore). */
(() => {
  'use strict';

  const {
    h, icon, chip, humanize, vehicleLabel, vehicleShort, vehicleCapacity,
    fmtMoney, fmtDateTime, fmtClock, fmtDistance, fmtCountdown, fmtWait,
    toast, loadingBlock, errorBlock, emptyBlock, field, select, confirmDialog, closeDialog,
    createAuth, publicPost,
  } = window.CargoCore;
  const MapKit = window.CargoMap;

  const CATEGORY_BADGE = { cat_furniture: 'F', cat_appliance: 'A', cat_bulk: 'B', cat_general: 'G' };
  const ACTIVE_STATUSES = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT'];
  const TERMINAL_STATUSES = ['COMPLETED', 'CANCELLED', 'EXPIRED'];
  const TIMELINE_ORDER = ['ACCEPTED', 'EN_ROUTE_TO_PICKUP', 'ARRIVED_PICKUP', 'IN_TRANSIT', 'COMPLETED'];
  const TIMELINE_LABELS = ['Driver assigned', 'On the way to pickup', 'At the pickup point', 'Moving to drop-off', 'Trip done'];

  const appEl = () => document.getElementById('app');

  const state = {
    flash: '',
    token: 0,
    pollTimer: null,
    loginCleanup: null,
    me: null,
    categories: null,
    map: null,
  };

  const auth = createAuth({
    storageKey: 'cargo_customer_session',
    onSessionEnded(notice) {
      state.flash = notice || '';
      state.me = null;
      if (location.hash === '#/login') router();
      else location.hash = '#/login';
    },
  });

  // ------------------------------------------------------------------ booking draft state

  function newBookState() {
    return {
      step: 'route',
      pickup: { address: '12 Connaught Place, New Delhi', lat: 28.6139, lng: 77.209 },
      dropoff: { address: 'Saket District Centre, New Delhi', lat: 28.5708, lng: 77.209 },
      category: null,
      vehicle: null,
      estimate: null,
      notice: '',
      refreshingPrice: false,
    };
  }

  let book = newBookState();

  function newTripUi(id) {
    return {
      id,
      score: 0,
      comment: '',
      skip: false,
      method: 'upi',
      disputeOpen: false,
      disputeCategory: 'fare',
      disputeText: '',
      disputeSent: false,
      paid: null,
      cancelInfo: loadCancelInfo(id),
    };
  }

  let tripUi = newTripUi(null);

  function saveCancelInfo(id, info) {
    try {
      sessionStorage.setItem('cargo_cancel_' + id, JSON.stringify(info));
    } catch {
      /* ignore */
    }
  }

  function loadCancelInfo(id) {
    if (!id) return null;
    try {
      const raw = sessionStorage.getItem('cargo_cancel_' + id);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ helpers

  function stopPoll() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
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

  function navigate(hash) {
    if (location.hash === hash) router();
    else location.hash = hash;
  }

  function parseHash() {
    const raw = location.hash.replace(/^#/, '');
    const i = raw.indexOf('?');
    return { path: i === -1 ? raw : raw.slice(0, i) };
  }

  function showErr(node, message) {
    node.textContent = message;
    node.hidden = false;
  }

  function categoryName(categoryId) {
    if (state.categories) {
      const cat = state.categories.find((c) => c.id === categoryId);
      if (cat) return cat.name;
    }
    return humanize(String(categoryId || '').replace(/^cat_/, ''));
  }

  function badgeFor(cat) {
    return (CATEGORY_BADGE[cat.id] || (cat.name || '?').charAt(0)).toUpperCase();
  }

  function bottomNav(active) {
    const items = [
      ['/book', 'Book', 'truck'],
      ['/trips', 'Trips', 'bookings'],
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
    const initial = ((user && (user.full_name || user.phone || 'R')) || 'R').trim().charAt(0).toUpperCase();
    return h('div', { class: 'app-shell' },
      h('header', { class: 'app-header' },
        h('a', { class: 'app-brand', href: '#/book', 'aria-label': 'Cargo_Way_To_Home book page' },
          h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
          h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'Book a tempo or pickup'))),
        h('a', { class: 'avatar', href: '#/account', 'aria-label': 'Your account' }, initial)),
      h('main', { class: 'app-main', id: 'main-content' }, inner),
      bottomNav(active));
  }

  function routeSummary(pickup, dropoff) {
    return h('div', { class: 'card route-line' },
      h('div', { class: 'route-point' },
        h('span', { class: 'route-dot a', 'aria-hidden': 'true' }),
        h('div', {}, h('div', { class: 'route-label' }, 'Pickup'), pickup.address)),
      h('div', { class: 'route-point' },
        h('span', { class: 'route-dot b', 'aria-hidden': 'true' }),
        h('div', {}, h('div', { class: 'route-label' }, 'Drop-off'), dropoff.address)));
  }

  // ------------------------------------------------------------------ customer login (sign in + new account)

  function buildCustomerLogin({ onSignedIn }) {
    let mode = 'signin';
    let step = 'form';
    let phoneValue = '';
    let nameValue = '';
    let pending = null;
    let timer = null;
    let resendSeconds = 0;
    let resendBtnRef = null;
    let otpInput = null;
    let devCode = null;

    const root = h('div', { class: 'login-screen' });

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
      return h('div', { class: 'auth-tabs', role: 'group', 'aria-label': 'Sign in or create a customer account' }, mk('signin', 'Sign in'), mk('signup', 'New customer'));
    }

    async function requestCode(kind, errNode, btn) {
      hideErr(errNode);
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Sending…';
      try {
        const data = await publicPost('/auth/otp/request', {
          phone: pending.phone,
          purpose: kind === 'signup' ? 'customer_signup' : 'customer_signin',
        });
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
      const phoneInput = h('input', { id: 'login-phone', name: 'phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', value: phoneValue, required: true, placeholder: '+91 98765 43210' });
      phoneInput.addEventListener('input', () => { phoneValue = phoneInput.value; });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Send code');
      const form = h('form', { class: 'login-form', novalidate: '' },
        tabs(),
        field('Phone number', phoneInput, 'Use the phone number of your account.'),
        err, submit);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        hideErr(err);
        const phone = phoneInput.value.trim();
        if (!/^\+?[1-9]\d{7,14}$/.test(phone.replace(/[\s\-().]/g, ''))) {
          showErr(err, 'Enter a phone number with country code. Example: +919876543210.');
          phoneInput.focus();
          return;
        }
        phoneValue = phone;
        pending = { phone, mode: 'signin' };
        requestCode('signin', err, submit);
      });
      return form;
    }

    function signupForm() {
      const nameInput = h('input', { id: 'cu-name', type: 'text', maxlength: '120', autocomplete: 'name', placeholder: 'Your full name', value: nameValue });
      const phoneInput = h('input', { id: 'cu-phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '+91 98765 43210', value: phoneValue });
      nameInput.addEventListener('input', () => { nameValue = nameInput.value; });
      phoneInput.addEventListener('input', () => { phoneValue = phoneInput.value; });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Send code');
      const form = h('form', { class: 'login-form', novalidate: '' },
        tabs(),
        field('Full name', nameInput, 'Your driver sees this name on the trip.'),
        field('Phone number', phoneInput, 'Use your phone with country code. Example: +919876543210.'),
        err, submit);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        hideErr(err);
        const fullName = nameInput.value.trim();
        const phone = phoneInput.value.trim();
        if (fullName.length < 2) {
          showErr(err, 'Enter your full name.');
          nameInput.focus();
          return;
        }
        if (!/^\+?[1-9]\d{7,14}$/.test(phone.replace(/[\s\-().]/g, ''))) {
          showErr(err, 'Enter a phone number with country code. Example: +919876543210.');
          phoneInput.focus();
          return;
        }
        nameValue = fullName;
        phoneValue = phone;
        pending = { phone, mode: 'signup', full_name: fullName };
        requestCode('signup', err, submit);
      });
      return form;
    }

    function codeStep() {
      const phone = pending.phone;
      const isSignup = pending.mode === 'signup';
      otpInput = h('input', { id: 'login-otp', name: 'code', class: 'otp-input', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', required: true });
      const errBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
      const submit = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, isSignup ? 'Verify and create account' : 'Verify and sign in');
      const resendBtn = h('button', { class: 'link-btn', type: 'button' }, 'Resend code');
      resendBtnRef = resendBtn;
      updateResendBtn();
      resendBtn.addEventListener('click', async () => {
        resendBtn.disabled = true;
        hideErr(errBox);
        try {
          const data = await publicPost('/auth/otp/request', {
            phone: pending.phone,
            purpose: isSignup ? 'customer_signup' : 'customer_signin',
          });
          devCode = data && data.dev_code ? data.dev_code : null;
          startResendCountdown();
          render();
          toast(devCode ? 'A new code is on the screen.' : 'We sent a new code.');
        } catch (err) {
          showErr(errBox, err && err.message ? err.message : 'Could not send a new code.');
          updateResendBtn();
        }
      });
      const changeBtn = h('button', { class: 'link-btn', type: 'button', onclick: () => { stopTimer(); devCode = null; step = 'form'; render(); } }, isSignup ? 'Change details' : 'Change number');
      const codeLine = devCode
        ? h('div', { class: 'dev-code', role: 'status' }, h('span', {}, 'Your code'), h('strong', {}, devCode))
        : null;
      const form = h('form', { class: 'login-form', novalidate: '' },
        h('p', { class: 'login-sent' }, devCode ? 'Use the code shown below to continue.' : `We sent a 6-digit code to ${phone}.`),
        codeLine,
        field('6-digit code', otpInput),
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
        submit.textContent = isSignup ? 'Creating account…' : 'Checking…';
        try {
          let data;
          if (isSignup) {
            data = await publicPost('/auth/customer/register', { phone, code, full_name: pending.full_name });
          } else {
            data = await publicPost('/auth/otp/verify', { phone, code, purpose: 'customer_signin' });
          }
          if (!data.user || data.user.role !== 'RIDER') {
            showErr(errBox, 'This app is for customer accounts. Drivers use the driver app, and staff use the admin console.');
            return;
          }
          stopTimer();
          onSignedIn(data, isSignup);
        } catch (err) {
          showErr(errBox, err && err.message ? err.message : 'Something went wrong. Please try again.');
          if (err && err.code === 'ACCOUNT_EXISTS') {
            errBox.appendChild(h('button', { class: 'link-btn', type: 'button', onclick: () => { stopTimer(); mode = 'signin'; step = 'form'; render(); } }, 'Sign in with this number'));
          } else if (err && err.code === 'ACCOUNT_NOT_FOUND') {
            errBox.appendChild(h('button', { class: 'link-btn', type: 'button', onclick: () => { stopTimer(); mode = 'signup'; step = 'form'; render(); } }, 'Create a new account'));
          }
        } finally {
          submit.disabled = false;
          submit.textContent = label;
        }
      });
      return form;
    }

    function render() {
      const card = h('div', { class: 'login-card' },
        h('div', { class: 'login-brand' },
          h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'C'),
          h('div', {}, h('div', { class: 'brand-name' }, 'Cargo_Way_To_Home'), h('div', { class: 'brand-sub' }, 'Book a tempo or pickup'))),
        h('h1', {}, mode === 'signin' ? 'Sign in to book' : 'Create a customer account'),
        h('p', { class: 'login-sub' }, mode === 'signin'
          ? 'Enter the phone number of your account. We send you a 6-digit code.'
          : 'Enter your name and phone number. We send you a 6-digit code, then we save your account.'),
        step === 'form' ? (mode === 'signin' ? signinForm() : signupForm()) : codeStep(),
        h('p', { class: 'login-foot' }, 'Customer app. ', h('a', { href: '/' }, 'All apps')));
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
    stopPoll();
    destroyMap();
    closeDialog();
    const token = ++state.token;
    const app = appEl();
    if (!app) return;
    if (state.loginCleanup) {
      state.loginCleanup();
      state.loginCleanup = null;
    }

    const user = auth.user();
    const { path } = parseHash();

    if (!user) {
      if (path !== '/login') {
        location.replace('#/login');
        return;
      }
      const login = buildCustomerLogin({
        onSignedIn(data, isSignup) {
          auth.startSession(data);
          state.flash = '';
          state.me = null;
          toast(`${isSignup ? 'Account created. Welcome' : 'Welcome'}, ${(data.user.full_name || 'there').split(' ')[0]}.`);
          navigate('#/book');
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
      location.replace('#/book');
      return;
    }
    if (path === '/book') {
      viewBook(app);
      return;
    }
    if (path === '/trips') {
      viewTrips(app);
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
    location.replace('#/book');
    void token;
  }

  // ------------------------------------------------------------------ book flow: step 1 (route)

  function viewBook(app) {
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/book', content));
    renderBookStep(content);
  }

  function renderBookStep(content) {
    stopPoll();
    destroyMap();
    window.scrollTo(0, 0);
    if (book.step === 'route') buildRouteStep(content);
    else if (book.step === 'items') buildItemsStep(content);
    else if (book.step === 'vehicle') buildVehicleStep(content);
    else buildFareStep(content);
  }

  function buildRouteStep(content) {
    destroyMap();
    const token = state.token;
    let activeTarget = 'pickup';
    let map = null;
    let mapSeq = 0;

    const mapHost = h('div', { class: 'cargo-map' });
    const mapHintText = h('p', { class: 'hint' }, 'Tap the map to drop the pickup pin.');
    const targetPickup = h('button', { class: 'target-btn on', type: 'button', 'aria-pressed': 'true', onclick: () => setTarget('pickup') }, 'A · Pickup');
    const targetDrop = h('button', { class: 'target-btn', type: 'button', 'aria-pressed': 'false', onclick: () => setTarget('dropoff') }, 'B · Drop-off');
    const errorBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const savedWrap = h('div', { hidden: 'true' });

    function setTarget(kind) {
      activeTarget = kind;
      mapHintText.textContent = kind === 'pickup' ? 'Tap the map to drop the pickup pin.' : 'Tap the map to drop the drop-off pin.';
      targetPickup.setAttribute('aria-pressed', kind === 'pickup' ? 'true' : 'false');
      targetDrop.setAttribute('aria-pressed', kind === 'dropoff' ? 'true' : 'false');
      targetPickup.classList.toggle('on', kind === 'pickup');
      targetDrop.classList.toggle('on', kind === 'dropoff');
    }

    function addressField(kind, label, placeholder) {
      const input = h('input', { id: 'addr-' + kind, type: 'text', class: 'addr-input', value: book[kind].address || '', placeholder, autocomplete: 'off', maxlength: '200' });
      const suggest = h('div', { class: 'suggest-list', hidden: 'true' });
      const status = h('div', { class: 'field-status', hidden: 'true' });
      let seq = 0;
      let timer = null;
      let results = [];

      function hideSuggest() {
        suggest.hidden = true;
        suggest.replaceChildren();
        results = [];
      }
      function setStatus(text) {
        status.textContent = text || '';
        status.hidden = !text;
      }
      function setPoint(point, { fillInput = true, fit = true } = {}) {
        book[kind] = { address: point.address || '', lat: point.lat, lng: point.lng };
        if (fillInput) input.value = book[kind].address;
        setStatus('');
        hideSuggest();
        if (map) {
          if (kind === 'pickup') map.setPickup(book.pickup);
          else map.setDropoff(book.dropoff);
          if (fit) map.fit([book.pickup, book.dropoff], { maxZoom: 13 });
        }
      }
      function pickSuggestion(item) {
        setPoint({ address: item.address, lat: item.lat, lng: item.lng });
        setTarget(kind === 'pickup' ? 'dropoff' : 'pickup');
        toast(kind === 'pickup' ? 'Pickup set.' : 'Drop-off set.');
      }
      function renderSuggest(list) {
        results = list;
        suggest.replaceChildren(...list.map((item) =>
          h('button', {
            class: 'suggest-item', type: 'button',
            onmousedown: (ev) => ev.preventDefault(),
            onclick: () => pickSuggestion(item),
          },
            h('span', { class: 'suggest-icon', 'aria-hidden': 'true' }, icon('pin')),
            h('span', { class: 'suggest-text' },
              h('span', { class: 'suggest-name' }, item.label),
              h('span', { class: 'suggest-addr' }, item.address)))));
        suggest.hidden = false;
      }
      async function search(query) {
        const q = query.trim();
        const mySeq = ++seq;
        if (q.length < 3) {
          hideSuggest();
          return false;
        }
        setStatus('Searching for this address…');
        try {
          const list = await MapKit.geocode(q);
          if (mySeq !== seq) return false;
          if (list.length === 0) {
            setStatus('No match found. Add more detail or tap the map to set the point.');
            hideSuggest();
            return false;
          }
          if (list.length === 1) {
            pickSuggestion(list[0]);
            return true;
          }
          setStatus('');
          renderSuggest(list);
          return true;
        } catch {
          if (mySeq !== seq) return false;
          setStatus('Address search is not available now. Tap the map to set the point.');
          hideSuggest();
          return false;
        }
      }

      input.addEventListener('input', () => {
        clearTimeout(timer);
        setStatus('');
        timer = setTimeout(() => {
          if (input.value.trim().length >= 3) search(input.value);
        }, 450);
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          clearTimeout(timer);
          if (!suggest.hidden && results.length > 0) pickSuggestion(results[0]);
          else search(input.value);
        }
      });
      input.addEventListener('focus', () => setTarget(kind));
      input.addEventListener('blur', () => {
        setTimeout(() => {
          if (!document.activeElement || !suggest.contains(document.activeElement)) hideSuggest();
        }, 180);
      });

      return {
        input,
        setPoint,
        setStatus,
        node: h('div', { class: 'loc-fields' },
          h('label', { class: 'field-label', for: 'addr-' + kind }, label),
          h('div', { class: 'input-wrap' }, input, suggest),
          status),
        value: () => input.value.trim(),
      };
    }

    const pickupField = addressField('pickup', 'Pickup address', 'Type a pickup address or area');
    const dropoffField = addressField('dropoff', 'Drop-off address', 'Type a drop-off address or area');

    async function applyMapPoint(lat, lng, kind) {
      const field = kind === 'pickup' ? pickupField : dropoffField;
      const mySeq = ++mapSeq;
      field.setPoint({ address: '', lat, lng }, { fillInput: false, fit: false });
      field.input.value = '';
      field.setStatus('Finding the address for this point…');
      let address = '';
      try {
        address = await MapKit.reverseGeocode(lat, lng);
      } catch {
        address = '';
      }
      if (mySeq !== mapSeq) return;
      if (!address) {
        field.setPoint({ address: 'Point selected on the map', lat, lng }, { fillInput: true, fit: false });
        field.setStatus('Could not read the street name. Type the address if you want to add it.');
      } else {
        field.setPoint({ address, lat, lng }, { fillInput: true, fit: false });
      }
      setTarget(kind === 'pickup' ? 'dropoff' : 'pickup');
      toast(kind === 'pickup' ? 'Pickup set on the map.' : 'Drop-off set on the map.');
    }

    function locateMe(kind) {
      if (!navigator.geolocation) {
        toast('This browser cannot read your location. Type the address or tap the map.');
        return;
      }
      const target = kind || activeTarget;
      toast('Looking for your location…');
      navigator.geolocation.getCurrentPosition(
        (pos) => applyMapPoint(pos.coords.latitude, pos.coords.longitude, target),
        () => toast('Could not get your location. Type the address or tap the map.', 'error'),
        { enableHighAccuracy: true, timeout: 8000 },
      );
    }

    async function submit() {
      errorBox.hidden = true;
      const pText = pickupField.value();
      const dText = dropoffField.value();
      if (!pText || !dText) {
        showErr(errorBox, 'Enter a pickup address and a drop-off address.');
        return;
      }
      submitBtn.disabled = true;
      submitLabel.textContent = 'Checking addresses…';
      try {
        if (pText !== book.pickup.address) {
          const list = await MapKit.geocode(pText).catch(() => []);
          if (list.length === 0) throw new Error('We could not find the pickup address. Add more detail or tap the map to set the pickup point.');
          pickupField.setPoint({ address: list[0].address, lat: list[0].lat, lng: list[0].lng });
        }
        if (dText !== book.dropoff.address) {
          const list = await MapKit.geocode(dText).catch(() => []);
          if (list.length === 0) throw new Error('We could not find the drop-off address. Add more detail or tap the map to set the drop-off point.');
          dropoffField.setPoint({ address: list[0].address, lat: list[0].lat, lng: list[0].lng });
        }
        if (!book.pickup.address || !book.dropoff.address) {
          throw new Error('Set the pickup and drop-off points with the address list or the map.');
        }
        if (book.pickup.lat === book.dropoff.lat && book.pickup.lng === book.dropoff.lng) {
          throw new Error('Pickup and drop-off are at the same point. Change one of them.');
        }
        book.step = 'items';
        renderBookStep(content);
      } catch (err) {
        showErr(errorBox, err && err.message ? err.message : 'Could not set the addresses. Try again.');
        submitBtn.disabled = false;
        submitLabel.textContent = 'Continue';
      }
    }

    const submitLabel = h('span', {}, 'Continue');
    const submitBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: submit }, submitLabel, icon('arrowRight'));

    const page = h('div', { class: 'form-stack' },
      h('div', { class: 'page-title' },
        h('h1', {}, 'Where are your items?'),
        h('p', {}, 'Type the pickup and drop-off addresses, or tap the map to set the exact spots.')),
      h('div', { class: 'card map-card' },
        h('div', { class: 'map-card-head' },
          h('h2', {}, 'Pick on the map'),
          h('div', { class: 'target-switch', role: 'group', 'aria-label': 'Point to set on the map' }, targetPickup, targetDrop)),
        h('div', { class: 'map-shell' }, mapHost),
        h('div', { class: 'map-tools' },
          mapHintText,
          h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => locateMe() }, icon('navigation'), 'Use my location'))),
      h('div', { class: 'card loc-card' },
        h('div', { class: 'loc-row' },
          h('div', { class: 'loc-marker a', 'aria-hidden': 'true' }, 'A'),
          pickupField.node),
        h('div', { class: 'loc-row' },
          h('div', { class: 'loc-marker b', 'aria-hidden': 'true' }, 'B'),
          dropoffField.node),
        savedWrap),
      errorBox,
      submitBtn);
    content.replaceChildren(page);

    try {
      map = MapKit.create(mapHost, { center: book.pickup, zoom: 12 });
      state.map = map;
      map.onPick(({ lat, lng }) => applyMapPoint(lat, lng, activeTarget));
      map.setPickup(book.pickup);
      map.setDropoff(book.dropoff);
      map.fit([book.pickup, book.dropoff], { maxZoom: 13 });
      setTimeout(() => {
        if (map) map.invalidate();
      }, 80);
    } catch {
      mapHost.replaceChildren(h('div', { class: 'map-empty' }, 'The map is not available now. Type both addresses instead.'));
    }

    // Saved places from /me (optional helper).
    (async () => {
      try {
        if (!state.me) state.me = await auth.api('/me');
        if (token !== state.token) return;
        const locs = (state.me && state.me.locations) || [];
        if (locs.length === 0) return;
        savedWrap.replaceChildren(
          h('p', { class: 'saved-head' }, 'Saved places'),
          h('div', { class: 'saved-list' }, locs.map((loc) =>
            h('div', { class: 'saved-item' },
              h('div', {}, h('div', { class: 'saved-name' }, humanize(loc.label)), h('div', { class: 'saved-addr' }, loc.address_text)),
              h('div', { class: 'saved-actions' },
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => {
                  pickupField.setPoint({ address: loc.address_text, lat: loc.lat, lng: loc.lng });
                  setTarget('dropoff');
                } }, 'Use as pickup'),
                h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => {
                  dropoffField.setPoint({ address: loc.address_text, lat: loc.lat, lng: loc.lng });
                  setTarget('pickup');
                } }, 'Use as drop-off'))))));
        savedWrap.hidden = false;
      } catch {
        /* saved places are optional */
      }
    })();
  }

  // ------------------------------------------------------------------ book flow: step 2 (category)

  function buildItemsStep(content) {
    const token = state.token;
    const back = h('button', { class: 'back-link', type: 'button', onclick: () => { book.step = 'route'; renderBookStep(content); } }, icon('arrowLeft'), 'Route');
    const head = h('div', { class: 'page-title' },
      h('h1', {}, 'What are you moving?'),
      h('p', {}, 'Pick a category. We show you the vehicles that can carry it safely.'));
    const body = h('div', {});
    content.replaceChildren(back, head, body);
    body.replaceChildren(loadingBlock('Loading categories…'));

    (async () => {
      try {
        if (!state.categories) {
          const data = await auth.api('/categories');
          state.categories = (data && data.categories) || [];
        }
        if (token !== state.token) return;
        const cats = state.categories.filter((c) => c.is_active);
        if (cats.length === 0) {
          body.replaceChildren(emptyBlock({ title: 'No categories available', text: 'No item category can be booked right now. Please try again later.' }));
          return;
        }
        body.replaceChildren(h('div', { class: 'cat-grid' }, cats.map((cat) => {
          const types = (cat.allowed_vehicle_types || []).map(vehicleShort).join(' or ');
          return h('button', {
            class: 'cat-card' + (book.category && book.category.id === cat.id ? ' selected' : ''),
            type: 'button',
            onclick: () => {
              book.category = cat;
              const allowed = cat.allowed_vehicle_types || [];
              book.vehicle = allowed.length === 1 ? allowed[0] : null;
              book.estimate = null;
              book.notice = '';
              book.step = 'vehicle';
              renderBookStep(content);
            },
          },
            h('span', { class: 'cat-badge', 'aria-hidden': 'true' }, badgeFor(cat)),
            h('span', { class: 'cat-name' }, cat.name),
            h('span', { class: 'cat-desc' }, cat.description || ''),
            h('span', { class: 'cat-meta' }, `${types}${cat.min_capacity_kg > 0 ? ' · min ' + cat.min_capacity_kg + ' kg' : ''}`));
        })));
      } catch (err) {
        if (token !== state.token) return;
        body.replaceChildren(errorBlock(err, () => buildItemsStep(content)));
      }
    })();
  }

  // ------------------------------------------------------------------ book flow: step 3 (vehicle)

  function buildVehicleStep(content) {
    const token = state.token;
    const cat = book.category;
    const back = h('button', { class: 'back-link', type: 'button', onclick: () => { book.step = 'items'; renderBookStep(content); } }, icon('arrowLeft'), 'Item category');
    const head = h('div', { class: 'page-title' },
      h('h1', {}, 'Choose a vehicle'),
      h('p', {}, `${cat.name} · ${vehicleShort((cat.allowed_vehicle_types || [])[0] || '4w')} options that fit this category.`));
    const route = routeSummary(book.pickup, book.dropoff);
    const body = h('div', {});
    const errorBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const priceBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', disabled: !book.vehicle }, 'Get price');
    content.replaceChildren(back, head, route, body, errorBox, priceBtn);
    body.replaceChildren(loadingBlock('Checking prices…'));

    async function getPrice() {
      if (!book.vehicle) {
        showErr(errorBox, 'Choose a vehicle first.');
        return;
      }
      errorBox.hidden = true;
      priceBtn.disabled = true;
      priceBtn.textContent = 'Getting price…';
      try {
        const data = await auth.api('/fares/estimate', {
          method: 'POST',
          body: { pickup: book.pickup, dropoff: book.dropoff, category_id: cat.id, vehicle_type: book.vehicle },
        });
        if (token !== state.token) return;
        book.estimate = data;
        book.notice = '';
        book.refreshingPrice = false;
        book.step = 'fare';
        renderBookStep(content);
      } catch (err) {
        if (token !== state.token) return;
        priceBtn.disabled = false;
        priceBtn.textContent = 'Get price';
        showErr(errorBox, err.message || 'Could not get a price. Please try again.');
      }
    }
    priceBtn.addEventListener('click', getPrice);

    (async () => {
      try {
        const faresData = await auth.api('/categories/' + encodeURIComponent(cat.id) + '/fares');
        if (token !== state.token) return;
        const fares = (faresData && faresData.vehicles) || [];
        const allowed = cat.allowed_vehicle_types || fares.map((f) => f.vehicle_type);
        const list = allowed.map((vt) => fares.find((f) => f.vehicle_type === vt) || { vehicle_type: vt, base_fare: null, per_km_rate: null });

        const cards = list.map((f) => {
          const selected = book.vehicle === f.vehicle_type;
          const priceText = f.base_fare !== null && f.base_fare !== undefined
            ? `${fmtMoney(f.base_fare)} + ${fmtMoney(f.per_km_rate)}/km`
            : 'Price not set';
          return h('button', {
            class: 'veh-card' + (selected ? ' selected' : ''),
            type: 'button',
            'aria-pressed': selected ? 'true' : 'false',
            onclick: () => {
              book.vehicle = f.vehicle_type;
              renderBookStep(content);
            },
          },
            h('span', { class: 'veh-icon', 'aria-hidden': 'true' }, icon('truck')),
            h('span', { class: 'veh-info' },
              h('span', { class: 'veh-name' }, vehicleLabel(f.vehicle_type)),
              h('span', { class: 'veh-meta' }, `Up to ${vehicleCapacity(f.vehicle_type)}`),
              h('span', { class: 'veh-price' }, `From ${priceText}`)),
            h('span', { class: 'radio-dot', 'aria-hidden': 'true' }));
        });

        const nodes = [];
        if (allowed.length === 1) {
          nodes.push(h('div', { class: 'callout' }, icon('info'), h('p', {}, `${cat.name} needs a ${vehicleLabel(allowed[0])}. Smaller vehicles cannot carry it safely.`)));
        }
        nodes.push(h('div', { class: 'veh-list', role: 'group', 'aria-label': 'Vehicle type' }, cards));
        body.replaceChildren(...nodes);
        priceBtn.disabled = !book.vehicle;
      } catch (err) {
        if (token !== state.token) return;
        body.replaceChildren(errorBlock(err, () => buildVehicleStep(content)));
      }
    })();
  }

  // ------------------------------------------------------------------ book flow: step 4 (fare)

  function buildFareStep(content) {
    const token = state.token;
    const est = book.estimate;
    const back = h('button', { class: 'back-link', type: 'button', onclick: () => { book.refreshingPrice = false; book.step = 'vehicle'; renderBookStep(content); } }, icon('arrowLeft'), 'Change vehicle');
    const head = h('div', { class: 'page-title' },
      h('h1', {}, 'Confirm your trip'),
      h('p', {}, 'Check the price and the route, then book your vehicle.'));

    const pill = h('div', { class: 'hold-pill' });
    const notice = h('div', { class: 'callout callout-warning', hidden: book.notice ? null : 'true' }, icon('info'), h('p', {}, book.notice || ''));
    const errorBox = h('div', { class: 'form-error', role: 'alert', hidden: 'true' });
    const confirmBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button' }, 'Confirm booking');

    const lines = (est.breakdown || []).map((l) =>
      h('div', { class: 'fare-line' }, h('span', { class: 'label' }, l.label), h('span', { class: 'amount' }, fmtMoney(l.amount))));
    const waiting = est.waiting_policy || {};
    const waitingText = `Waiting: first ${waiting.grace_minutes ?? 5} min free, then ${fmtMoney(waiting.rate_per_minute ?? '0.50')}/min.`;

    const fareCard = h('div', { class: 'card' },
      h('div', { class: 'fare-total-row' },
        h('div', {},
          h('div', { class: 'fare-total-label' }, 'Total fare'),
          h('div', { class: 'fare-total' }, fmtMoney(est.amount)),
          h('div', { class: 'fare-meta' }, `${fmtDistance(est.distance_km)} · about ${est.eta_minutes} min`)),
        h('div', { class: 'veh-icon', 'aria-hidden': 'true' }, icon('truck'))),
      h('div', { class: 'fare-lines' }, lines,
        h('div', { class: 'fare-line' }, h('span', { class: 'label' }, 'Waiting policy'), h('span', { class: 'amount' }, `${waiting.grace_minutes ?? 5} min free`))),
      h('p', { class: 'fare-note' }, waitingText),
      pill);

    content.replaceChildren(
      back, head,
      routeSummary(book.pickup, book.dropoff),
      fareCard,
      notice,
      errorBox,
      confirmBtn,
      h('p', { class: 'hint center' }, `You pay after the trip ends. Pay only for ${categoryName(book.category.id)} · ${vehicleShort(book.vehicle)}.`));

    function updatePill() {
      if (!book.estimate) return;
      const remaining = Math.ceil((new Date(book.estimate.expires_at).getTime() - Date.now()) / 1000);
      if (remaining > 0) {
        pill.className = 'hold-pill';
        pill.replaceChildren(icon('clock'), `Price held ${fmtCountdown(remaining)}`);
        confirmBtn.disabled = false;
      } else {
        pill.className = 'hold-pill expired';
        pill.replaceChildren(icon('refresh'), 'Price expired. Refreshing…');
        confirmBtn.disabled = true;
        refreshPrice();
      }
    }

    async function refreshPrice() {
      if (book.refreshingPrice) return;
      book.refreshingPrice = true;
      try {
        const data = await auth.api('/fares/estimate', {
          method: 'POST',
          body: { pickup: book.pickup, dropoff: book.dropoff, category_id: book.category.id, vehicle_type: book.vehicle },
        });
        if (token !== state.token || book.step !== 'fare') return;
        book.estimate = data;
        book.notice = 'The old price expired. We got a fresh price for you.';
        book.refreshingPrice = false;
        renderBookStep(content);
      } catch (err) {
        book.refreshingPrice = false;
        if (token !== state.token || book.step !== 'fare') return;
        confirmBtn.disabled = false;
        showErr(errorBox, err.message || 'Could not refresh the price. Try again.');
      }
    }

    confirmBtn.addEventListener('click', async () => {
      errorBox.hidden = true;
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Booking…';
      try {
        const data = await auth.api('/bookings', { method: 'POST', body: { estimate_id: book.estimate.estimate_id } });
        book = newBookState();
        stopPoll();
        toast('Booking placed. Finding a driver…');
        navigate('#/trip/' + encodeURIComponent(data.id));
      } catch (err) {
        if (err.code === 'BOOKING_ALREADY_OPEN' && err.details && err.details.booking_id) {
          book = newBookState();
          navigate('#/trip/' + encodeURIComponent(err.details.booking_id));
          return;
        }
        if (err.code === 'ESTIMATE_EXPIRED' && err.details && err.details.fresh_estimate) {
          book.estimate = err.details.fresh_estimate;
          book.notice = 'The old price expired. Confirm the new price to book.';
          book.refreshingPrice = false;
          book.step = 'fare';
          renderBookStep(content);
          return;
        }
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Confirm booking';
        showErr(errorBox, err.message || 'Could not place the booking. Please try again.');
      }
    });

    updatePill();
    if (book.estimate) state.pollTimer = setInterval(updatePill, 1000);
  }

  // ------------------------------------------------------------------ trip view

  function driverCard(b) {
    if (!b.driver) return null;
    const d = b.driver;
    const initial = (d.name || 'D').trim().charAt(0).toUpperCase();
    return h('div', { class: 'card driver-card' },
      h('div', { class: 'driver-avatar', 'aria-hidden': 'true' }, initial),
      h('div', { class: 'driver-info' },
        h('div', { class: 'driver-name' }, d.name || 'Your driver'),
        h('div', { class: 'driver-meta' }, `★ ${Number(d.rating).toFixed(2)} · ${vehicleLabel(d.vehicle_type)}`)),
      d.vehicle_number ? h('span', { class: 'plate' }, d.vehicle_number) : null);
  }

  function timelineCard(status) {
    const idx = TIMELINE_ORDER.indexOf(status);
    return h('div', { class: 'card' },
      h('div', { class: 'timeline', 'aria-label': 'Trip progress' },
        TIMELINE_ORDER.map((st, i) => {
          const cls = 'tl-step' + (i < idx ? ' done' : i === idx ? (status === 'COMPLETED' ? ' done' : ' active') : '');
          return h('div', { class: cls, 'aria-current': i === idx ? 'step' : null },
            h('span', { class: 'tl-dot', 'aria-hidden': 'true' }, icon('check')),
            h('span', {}, TIMELINE_LABELS[i]));
        })));
  }

  function fareCard(b) {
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
          h('div', { class: 'fare-total-label' }, isFinal ? 'Final fare' : 'Estimated fare'),
          h('div', { class: 'fare-total' }, fmtMoney(total)),
          h('div', { class: 'fare-meta' }, `${categoryName(b.category_id)} · ${vehicleShort(b.vehicle_type)} · ${fmtDistance(b.distance_km)}`)),
        h('div', { class: 'veh-icon', 'aria-hidden': 'true' }, icon('truck'))),
      h('div', { class: 'fare-lines' }, lines),
      h('p', { class: 'fare-note' }, 'Waiting is free for the first 5 min, then $0.50/min.'));
  }

  function viewTrip(app, id) {
    if (tripUi.id !== id) tripUi = newTripUi(id);
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/trips', content));
    content.replaceChildren(loadingBlock('Loading trip…'));

    let latest = null;
    let lastJson = '';
    const liveMap = { wrap: null, host: null, map: null, fitted: false, status: null, fullscreen: false, fullscreenBtn: null };

    function setLiveFullscreen(on) {
      if (!liveMap.wrap) return;
      liveMap.fullscreen = Boolean(on);
      liveMap.wrap.classList.toggle('map-fullscreen', liveMap.fullscreen);
      document.body.classList.toggle('map-fullscreen-open', liveMap.fullscreen);
      if (liveMap.fullscreenBtn) {
        liveMap.fullscreenBtn.setAttribute('aria-pressed', liveMap.fullscreen ? 'true' : 'false');
        liveMap.fullscreenBtn.replaceChildren(
          icon(liveMap.fullscreen ? 'collapse' : 'expand'),
          h('span', {}, liveMap.fullscreen ? 'Exit full screen' : 'Full screen'));
      }
      if (liveMap.map) liveMap.map.invalidate();
    }

    function liveMapCard(b) {
      const loc = b.driver && b.driver.location ? b.driver.location : null;
      if (!liveMap.wrap) {
        liveMap.host = h('div', { class: 'cargo-map' });
        liveMap.status = h('p', { class: 'hint map-status' }, '');
        liveMap.fullscreenBtn = h('button', {
          class: 'btn btn-outline btn-sm map-fullscreen-btn',
          type: 'button',
          'aria-pressed': 'false',
          onclick: () => setLiveFullscreen(!liveMap.fullscreen),
        }, icon('expand'), h('span', {}, 'Full screen'));
        liveMap.wrap = h('div', { class: 'card map-card' },
          h('div', { class: 'map-card-head' },
            h('h2', {}, 'Live trip map'),
            h('div', { class: 'map-card-actions' },
              h('span', { class: 'chip chip-info' }, 'Live'),
              liveMap.fullscreenBtn)),
          h('div', { class: 'map-shell' }, liveMap.host),
          h('div', { class: 'map-legend' },
            h('span', {}, h('span', { class: 'legend-dot a', 'aria-hidden': 'true' }), 'Pickup'),
            h('span', {}, h('span', { class: 'legend-dot b', 'aria-hidden': 'true' }), 'Drop-off'),
            h('span', {}, h('span', { class: 'legend-dot driver', 'aria-hidden': 'true' }), 'Your driver')),
          liveMap.status);
      }
      if (!liveMap.map) {
        try {
          liveMap.map = MapKit.create(liveMap.host, { center: b.pickup, zoom: 12 });
          state.map = liveMap.map;
        } catch {
          liveMap.host.replaceChildren(h('div', { class: 'map-empty' }, 'The map is not available now.'));
        }
      }
      if (liveMap.map) {
        liveMap.map.setPickup(b.pickup);
        liveMap.map.setDropoff(b.dropoff);
        liveMap.map.setDriver(loc);
        if (!liveMap.fitted) {
          liveMap.fitted = true;
          liveMap.map.fit([b.pickup, b.dropoff, loc], { maxZoom: 14 });
        }
      }
      liveMap.status.textContent = loc
        ? 'The blue truck shows your live driver location. Trip steps update by themselves when your driver reaches each point.'
        : 'Waiting for your driver to share location…';
      return liveMap.wrap;
    }

    function render() {
      const b = latest;
      const nodes = [];
      nodes.push(h('div', { class: 'head-row' },
        h('button', { class: 'back-link', type: 'button', onclick: () => navigate('#/trips') }, icon('arrowLeft'), 'All trips'),
        chip(b.status)));

      if (b.status === 'REQUESTED') {
        const elapsed = Math.max(0, Math.floor((Date.now() - new Date(b.timestamps.requested_at).getTime()) / 1000));
        nodes.push(h('div', { class: 'card status-card' },
          h('div', { class: 'radar', 'aria-hidden': 'true' }, h('div', { class: 'radar-dot' }, icon('truck'))),
          h('h2', {}, 'Finding a nearby driver…'),
          h('p', {}, `We are offering your trip to nearby drivers. Searching for ${fmtWait(elapsed)}.`),
          h('p', { class: 'small muted' }, `We stop looking at ${fmtClock(new Date(b.timestamps.match_deadline_at))}. Cancel before a driver accepts for a full refund.`)));
        nodes.push(routeSummary(b.pickup, b.dropoff));
        nodes.push(fareCard(b));
        if (b.actions && b.actions.can_cancel) {
          nodes.push(h('button', { class: 'btn btn-danger-outline btn-block', type: 'button', onclick: () => openCancelDialog(b) }, 'Cancel trip'));
        }
      }

      if (ACTIVE_STATUSES.includes(b.status)) {
        const copy = {
          ACCEPTED: ['Driver assigned', 'Your driver has accepted the trip and is getting ready.'],
          EN_ROUTE_TO_PICKUP: ['Driver on the way', 'Your driver is on the way to the pickup point.'],
          ARRIVED_PICKUP: ['Driver at pickup', 'Your driver has arrived at the pickup point.'],
          IN_TRANSIT: ['On the way to drop-off', 'Your items are moving to the drop-off point.'],
        }[b.status];
        nodes.push(h('div', { class: 'card status-card' }, h('h2', {}, copy[0]), h('p', {}, copy[1])));
        nodes.push(driverCard(b));
        nodes.push(liveMapCard(b));
        nodes.push(timelineCard(b.status));
        nodes.push(routeSummary(b.pickup, b.dropoff));
        nodes.push(fareCard(b));
        if (b.actions && b.actions.can_cancel) {
          nodes.push(h('button', { class: 'btn btn-danger-outline btn-block', type: 'button', onclick: () => openCancelDialog(b) }, 'Cancel trip'));
        }
      }

      if (b.status === 'COMPLETED') {
        nodes.push(h('div', { class: 'card status-card' },
          h('h2', {}, 'Trip completed'),
          h('p', {}, `Thanks for riding with Cargo_Way_To_Home.${b.timestamps.completed_at ? ' Finished ' + fmtDateTime(b.timestamps.completed_at) + '.' : ''}`)));
        nodes.push(driverCard(b));
        nodes.push(timelineCard('COMPLETED'));
        nodes.push(routeSummary(b.pickup, b.dropoff));
        nodes.push(fareCard(b));

        // Payment
        if (b.actions && b.actions.can_pay) {
          const total = Number(b.final_fare !== null && b.final_fare !== undefined ? b.final_fare : b.estimate.amount);
          const methods = [['upi', 'UPI'], ['card', 'Card'], ['wallet', 'Wallet'], ['cash', 'Cash']];
          const payBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'button', onclick: () => payNow(payBtn) }, `Pay ${fmtMoney(total)}`);
          nodes.push(h('div', { class: 'card form-stack' },
            h('h2', {}, 'Pay for this trip'),
            h('div', { class: 'pay-methods', role: 'group', 'aria-label': 'Payment method' },
              methods.map(([val, label]) =>
                h('button', {
                  class: 'pay-method', type: 'button', 'aria-pressed': tripUi.method === val ? 'true' : 'false',
                  onclick: () => { tripUi.method = val; render(); },
                }, label))),
            payBtn,
            h('p', { class: 'hint' }, tripUi.method === 'cash'
              ? 'Pay the fare in cash to your driver, then tap the button to record it.'
              : 'You pay securely through Razorpay. Choose UPI, card or wallet on the next screen.')));
        } else {
          const invoice = tripUi.paid && tripUi.paid.invoice ? tripUi.paid.invoice.invoice_number : null;
          nodes.push(h('div', { class: 'callout callout-success' }, icon('check'), h('p', {}, invoice ? `Paid. Invoice ${invoice}.` : 'This trip is paid.')));
        }

        // Rating
        if (b.actions && b.actions.can_rate && !tripUi.skip) {
          const stars = h('div', { class: 'star-row', role: 'radiogroup', 'aria-label': 'Rate your driver' },
            [1, 2, 3, 4, 5].map((n) =>
              h('button', {
                class: 'star-btn' + (n <= tripUi.score ? ' on' : ''), type: 'button', role: 'radio',
                'aria-checked': tripUi.score === n ? 'true' : 'false', 'aria-label': `${n} star${n > 1 ? 's' : ''}`,
                onclick: () => { tripUi.score = n; render(); },
              }, icon('star'))));
          const comment = h('textarea', { id: 'rate-comment', maxlength: '500', placeholder: 'Say a few words about your driver (optional).' });
          comment.value = tripUi.comment;
          comment.addEventListener('input', () => { tripUi.comment = comment.value; });
          const submit = h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => rateDriver(submit) }, 'Submit rating');
          nodes.push(h('div', { class: 'card form-stack' },
            h('h2', {}, 'Rate your driver'),
            stars,
            field('Comment (optional)', comment),
            submit,
            h('button', { class: 'link-btn center', type: 'button', onclick: () => { tripUi.skip = true; render(); } }, 'Skip')));
        } else if (b.actions && b.actions.can_rate && tripUi.skip) {
          nodes.push(h('p', { class: 'hint center' }, 'You skipped the rating.'));
        } else {
          nodes.push(h('div', { class: 'callout' }, icon('check'), h('p', {}, 'You rated this trip. Thank you.')));
        }

        // Dispute
        if (b.actions && b.actions.can_dispute) {
          if (tripUi.disputeSent) {
            nodes.push(h('div', { class: 'callout' }, icon('info'), h('p', {}, 'We got your report. Our team will reply within 48 hours.')));
          } else if (tripUi.disputeOpen) {
            const catSel = select([['fare', 'Fare problem'], ['quality', 'Item quality'], ['damage', 'Damage'], ['other', 'Other']], tripUi.disputeCategory, { id: 'dispute-category' });
            catSel.addEventListener('change', () => { tripUi.disputeCategory = catSel.value; });
            const desc = h('textarea', { id: 'dispute-desc', maxlength: '1000', placeholder: 'Tell us what happened. Include details that help us check.' });
            desc.value = tripUi.disputeText;
            desc.addEventListener('input', () => { tripUi.disputeText = desc.value; });
            const send = h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => sendDispute(send) }, 'Send report');
            nodes.push(h('div', { class: 'card form-stack' },
              h('h2', {}, 'Report a problem'),
              h('p', { class: 'hint' }, 'You can report a problem for up to 48 hours after the trip ends.'),
              field('What is the problem?', catSel),
              field('Description', desc),
              send,
              h('button', { class: 'link-btn center', type: 'button', onclick: () => { tripUi.disputeOpen = false; render(); } }, 'Close')));
          } else {
            nodes.push(h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => { tripUi.disputeOpen = true; render(); } }, icon('alert'), 'Report a problem'));
          }
        }
        nodes.push(h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => navigate('#/trips') }, 'Back to trips'));
      }

      if (b.status === 'CANCELLED') {
        const info = tripUi.cancelInfo;
        nodes.push(h('div', { class: 'card status-card' },
          h('h2', {}, 'Trip cancelled'),
          h('p', {}, info && info.message ? info.message : 'This trip was cancelled.')));
        if (info && info.refund) {
          nodes.push(h('div', { class: 'card' },
            h('h2', {}, 'Refund'),
            h('dl', { class: 'kv' },
              h('div', {}, h('dt', {}, 'Refund type'), h('dd', {}, info.refund.mode === 'AUTO' ? 'Automatic' : 'Manual review')),
              h('div', {}, h('dt', {}, 'Amount'), h('dd', {}, fmtMoney(info.refund.amount))),
              h('div', {}, h('dt', {}, 'Status'), h('dd', {}, info.refund.status === 'PROCESSED' ? 'Processed' : 'Pending review'))),
            info.refund.mode !== 'AUTO'
              ? h('p', { class: 'fare-note' }, `Our team reviews this refund within ${info.refund.sla_hours || 48} hours. If the review takes longer, ${fmtMoney(info.refund.auto_partial_amount || 0)} (50% of the base fare) is refunded automatically.`)
              : null));
        }
        nodes.push(h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => { book = newBookState(); navigate('#/book'); } }, 'Book another trip'));
      }

      if (b.status === 'EXPIRED') {
        nodes.push(h('div', { class: 'card status-card' },
          h('h2', {}, 'No driver found'),
          h('p', {}, 'We could not find an available driver in time. No money was taken for this trip.')));
        nodes.push(h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => { book = newBookState(); navigate('#/book'); } }, 'Try again'));
      }

      content.replaceChildren(...nodes);
      if (ACTIVE_STATUSES.includes(b.status)) {
        if (liveMap.map) liveMap.map.invalidate();
      } else if (liveMap.map) {
        destroyMap();
        liveMap.map = null;
        liveMap.wrap = null;
        liveMap.host = null;
        liveMap.status = null;
        liveMap.fullscreen = false;
        liveMap.fullscreenBtn = null;
        liveMap.fitted = false;
      }
    }

    function ensurePoll() {
      if (state.pollTimer) return;
      state.pollTimer = setInterval(() => refresh(), 2500);
    }

    async function refresh() {
      try {
        const data = await auth.api('/bookings/' + encodeURIComponent(id));
        if (token !== state.token) return;
        // Driver location moves often. It must not rebuild the whole page.
        const json = JSON.stringify(data, (key, value) => (key === 'location' ? (value ? 'live' : null) : value));
        if (json !== lastJson || data.status === 'REQUESTED') {
          lastJson = json;
          latest = data;
          render();
        } else {
          latest = data;
          if (ACTIVE_STATUSES.includes(data.status) && liveMap.map) liveMapCard(data);
        }
        if (TERMINAL_STATUSES.includes(data.status)) stopPoll();
        else ensurePoll();
      } catch (err) {
        if (token !== state.token) return;
        if (!latest) {
          content.replaceChildren(errorBlock(err, () => { content.replaceChildren(loadingBlock('Loading trip…')); refresh(); }));
        }
      }
    }

    function openCancelDialog(b) {
      const free = Boolean(b.actions && b.actions.cancel_free);
      const amount = b.estimate.amount;
      const inTransit = b.status === 'IN_TRANSIT';
      confirmDialog({
        title: 'Cancel this trip?',
        description: free
          ? `Cancel now and get a full refund of ${fmtMoney(amount)}.`
          : (inTransit
            ? 'Your items are already on the way. If you cancel now, our team reviews the refund and replies within about 48 hours. If the review takes longer, half of the base fare is refunded automatically.'
            : 'A driver is already on the way to your pickup point. If you cancel now, our team reviews the refund and replies within about 48 hours. If the review takes longer, half of the base fare is refunded automatically.'),
        submitLabel: free ? 'Cancel and refund' : 'Cancel trip',
        cancelLabel: 'Keep trip',
        tone: 'danger',
        onSubmit: async () => {
          const data = await auth.api('/bookings/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: { reason: 'rider_cancelled' } });
          tripUi.cancelInfo = data;
          saveCancelInfo(id, data);
          toast(data.message || 'Trip cancelled.');
          lastJson = '';
          await refresh();
        },
      });
    }

    function loadRazorpay() {
      if (window.Razorpay) return Promise.resolve(window.Razorpay);
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://checkout.razorpay.com/v1/checkout.js';
        s.async = true;
        s.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error('Payment checkout did not load.')));
        s.onerror = () => reject(new Error('Payment checkout did not load. Check your internet connection.'));
        document.head.appendChild(s);
      });
    }

    async function payNow(btn) {
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = tripUi.method === 'cash' ? 'Saving…' : 'Opening payment…';
      const key = window.crypto && crypto.randomUUID ? crypto.randomUUID() : 'idem-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      const done = async (data) => {
        tripUi.paid = data;
        toast('Payment complete.');
        lastJson = '';
        await refresh();
      };
      const fail = (err) => {
        toast(err.message || 'Payment failed. Try another method.', 'error');
        btn.disabled = false;
        btn.textContent = label;
      };
      try {
        if (tripUi.method === 'cash') {
          const data = await auth.api('/bookings/' + encodeURIComponent(id) + '/pay', {
            method: 'POST',
            body: { method: 'cash' },
            headers: { 'Idempotency-Key': key },
          });
          await done(data);
          return;
        }
        const order = await auth.api('/bookings/' + encodeURIComponent(id) + '/pay/order', { method: 'POST', body: {} });
        const Razorpay = await loadRazorpay();
        const me = auth.user() || {};
        const checkout = new Razorpay({
          key: order.key_id,
          amount: order.amount,
          currency: order.currency,
          name: order.name,
          description: order.description,
          order_id: order.order_id,
          prefill: { name: me.full_name || '', contact: me.phone || '' },
          theme: { color: '#1D4ED8' },
          handler: async (resp) => {
            try {
              const data = await auth.api('/bookings/' + encodeURIComponent(id) + '/pay/verify', {
                method: 'POST',
                body: {
                  razorpay_order_id: resp.razorpay_order_id,
                  razorpay_payment_id: resp.razorpay_payment_id,
                  razorpay_signature: resp.razorpay_signature,
                  method: tripUi.method,
                },
                headers: { 'Idempotency-Key': key },
              });
              await done(data);
            } catch (err) {
              fail(err);
            }
          },
          modal: {
            ondismiss: () => {
              if (btn.disabled && btn.textContent !== label) {
                btn.disabled = false;
                btn.textContent = label;
              }
            },
          },
        });
        checkout.on('payment.failed', () => {
          fail(new Error('Payment failed. Try another method.'));
        });
        checkout.open();
      } catch (err) {
        fail(err);
      }
    }

    async function rateDriver(btn) {
      if (tripUi.score < 1) {
        toast('Pick a star rating first.');
        return;
      }
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = 'Sending…';
      try {
        const body = { score: tripUi.score };
        if (tripUi.comment.trim()) body.comment = tripUi.comment.trim();
        await auth.api('/bookings/' + encodeURIComponent(id) + '/rating', { method: 'POST', body });
        toast('Thanks for your rating.');
        lastJson = '';
        await refresh();
      } catch (err) {
        toast(err.message || 'Could not send the rating.', 'error');
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    async function sendDispute(btn) {
      const text = tripUi.disputeText.trim();
      if (text.length < 5) {
        toast('Describe the problem in a few words.');
        return;
      }
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = 'Sending…';
      try {
        await auth.api('/bookings/' + encodeURIComponent(id) + '/disputes', {
          method: 'POST',
          body: { category: tripUi.disputeCategory, description: text },
        });
        tripUi.disputeSent = true;
        tripUi.disputeOpen = false;
        toast('Report sent.');
        lastJson = '';
        await refresh();
      } catch (err) {
        if (err.code === 'DISPUTE_ALREADY_OPEN') {
          tripUi.disputeSent = true;
          tripUi.disputeOpen = false;
          render();
          return;
        }
        toast(err.message || 'Could not send the report. Try again.', 'error');
        btn.disabled = false;
        btn.textContent = label;
      }
    }

    refresh();
  }

  // ------------------------------------------------------------------ trips list

  function tripCard(t) {
    const fare = t.final_fare !== null && t.final_fare !== undefined ? t.final_fare : t.estimate.amount;
    return h('a', { class: 'trip-card', href: '#/trip/' + encodeURIComponent(t.id) },
      h('div', { class: 'trip-top' },
        chip(t.status),
        h('span', { class: 'trip-date' }, fmtDateTime(t.timestamps.requested_at))),
      h('div', { class: 'trip-route' },
        h('div', { class: 'trip-point' }, h('span', { class: 'route-dot a', 'aria-hidden': 'true' }), h('span', {}, t.pickup.address)),
        h('div', { class: 'trip-point' }, h('span', { class: 'route-dot b', 'aria-hidden': 'true' }), h('span', {}, t.dropoff.address))),
      h('div', { class: 'trip-bottom' },
        h('span', {}, `${categoryName(t.category_id)} · ${vehicleShort(t.vehicle_type)}`),
        h('span', { class: 'trip-fare' }, fmtMoney(fare))));
  }

  function viewTrips(app) {
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/trips', content));
    const head = h('div', { class: 'head-row' },
      h('div', { class: 'page-title' }, h('h1', {}, 'Your trips'), h('p', {}, 'Every trip you booked. Tap one to see details.')),
      h('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => viewTrips(app) }, icon('refresh'), 'Refresh'));
    const body = h('div', {});
    content.replaceChildren(head, body);
    body.replaceChildren(loadingBlock('Loading trips…'));

    (async () => {
      try {
        const data = await auth.api('/bookings');
        if (token !== state.token) return;
        const trips = (data && data.bookings) || [];
        if (trips.length === 0) {
          body.replaceChildren(emptyBlock({
            title: 'No trips yet',
            text: 'Book a tempo or pickup for your goods. Your trips will show here.',
            actionLabel: 'Book a trip',
            onAction: () => navigate('#/book'),
            iconName: 'truck',
          }));
        } else {
          body.replaceChildren(h('div', { class: 'trip-list' }, trips.map(tripCard)));
        }
      } catch (err) {
        if (token !== state.token) return;
        body.replaceChildren(errorBlock(err, () => viewTrips(app)));
      }
    })();
  }

  // ------------------------------------------------------------------ account

  function viewAccount(app) {
    destroyMap();
    const token = state.token;
    const content = h('div', { class: 'form-stack' });
    app.replaceChildren(shell('/account', content));
    const title = h('div', { class: 'page-title' }, h('h1', {}, 'Account'), h('p', {}, 'Your details and saved places.'));

    function reload() {
      state.me = null;
      viewAccount(app);
    }

    (async () => {
      let me;
      try {
        me = await auth.api('/me');
      } catch (err) {
        if (token !== state.token) return;
        content.replaceChildren(title, errorBlock(err, () => reload()));
        return;
      }
      if (token !== state.token) return;
      state.me = me;

      const initial = ((me.full_name || me.phone || 'R').trim().charAt(0) || 'R').toUpperCase();
      const nameInput = h('input', { id: 'acc-name', type: 'text', maxlength: '120', value: me.full_name || '', placeholder: 'Your name', autocomplete: 'name' });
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
          reload();
        } catch (err) {
          toast(err.message || 'Could not save your name.', 'error');
          saveName.disabled = false;
        }
      });

      const profileCard = h('div', { class: 'card' },
        h('div', { class: 'profile-row' },
          h('div', { class: 'profile-avatar', 'aria-hidden': 'true' }, initial),
          h('div', {}, h('div', { class: 'profile-name' }, me.full_name || 'Rider'), h('div', { class: 'profile-phone' }, me.phone))),
        h('div', { class: 'form-stack' }, field('Your name', nameInput), saveName));

      const locs = me.locations || [];
      destroyMap();
      let pickedPlace = null;
      const labelSel = select([['home', 'Home'], ['store', 'Store'], ['landmark', 'Landmark']], 'home', { id: 'loc-label' });
      const addr = h('input', { id: 'loc-address', type: 'text', maxlength: '300', placeholder: 'Street address, area, city' });
      const findBtn = h('button', { class: 'btn btn-outline btn-sm', type: 'button' }, icon('pin'), 'Find on map');
      const pickStatus = h('p', { class: 'hint', hidden: 'true' });
      const mapHost = h('div', { class: 'cargo-map picker-map' });
      let pickMap = null;

      function setPickStatus(text) {
        pickStatus.textContent = text || '';
        pickStatus.hidden = !text;
      }
      function setPicked(point) {
        pickedPlace = point;
        if (pickMap) {
          pickMap.setPlace(point);
          pickMap.fit([point], { maxZoom: 15 });
        }
      }
      async function findAddress() {
        const text = addr.value.trim();
        if (text.length < 3) {
          toast('Type the address first, then tap Find on map.');
          addr.focus();
          return;
        }
        findBtn.disabled = true;
        setPickStatus('Looking for this address…');
        try {
          const list = await MapKit.geocode(text).catch(() => []);
          if (list.length === 0) {
            setPickStatus('No match found. Tap the map to set the place.');
            return;
          }
          addr.value = list[0].address;
          setPicked({ lat: list[0].lat, lng: list[0].lng, address: list[0].address });
          setPickStatus('Point set on the map. Tap Add saved place to save it.');
        } finally {
          findBtn.disabled = false;
        }
      }
      findBtn.addEventListener('click', findAddress);
      addr.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          findAddress();
        }
      });

      const addBtn = h('button', { class: 'btn btn-outline btn-block', type: 'button' }, 'Add saved place');
      addBtn.addEventListener('click', async () => {
        let text = addr.value.trim();
        if (!text) {
          toast('Enter the address text.');
          addr.focus();
          return;
        }
        addBtn.disabled = true;
        try {
          if (!pickedPlace || (pickedPlace.address && pickedPlace.address !== text)) {
            // The address text changed after the pin was set. Look it up again.
            const list = await MapKit.geocode(text).catch(() => []);
            if (list.length > 0) {
              pickedPlace = { lat: list[0].lat, lng: list[0].lng, address: list[0].address };
              text = list[0].address;
              addr.value = text;
              if (pickMap) {
                pickMap.setPlace(pickedPlace);
                pickMap.fit([pickedPlace], { maxZoom: 15 });
              }
            } else if (!pickedPlace) {
              throw new Error('Tap the map to set the place, or type the full address and tap Find on map.');
            }
          }
          await auth.api('/me/locations', { method: 'POST', body: { label: labelSel.value, address_text: text, lat: pickedPlace.lat, lng: pickedPlace.lng } });
          toast('Place saved.');
          reload();
        } catch (err) {
          toast(err.message || 'Could not save the place.', 'error');
          addBtn.disabled = false;
        }
      });

      const placesCard = h('div', { class: 'card' },
        h('h2', {}, 'Saved places'),
        locs.length > 0
          ? h('div', {}, locs.map((loc) =>
              h('div', { class: 'addr-item' },
                h('div', {}, h('div', { class: 'addr-label' }, humanize(loc.label)), h('div', { class: 'addr-text' }, loc.address_text)),
                h('button', {
                  class: 'btn btn-danger-outline btn-sm', type: 'button',
                  onclick: async () => {
                    try {
                      await auth.api('/me/locations/' + encodeURIComponent(loc.id), { method: 'DELETE' });
                      toast('Address removed.');
                      reload();
                    } catch (err) {
                      toast(err.message || 'Could not remove the address.', 'error');
                    }
                  },
                }, 'Remove'))))
          : h('p', { class: 'hint' }, 'No saved places yet. Add your home, a store or a landmark for quick booking.'),
        h('div', { class: 'divider' }),
        h('div', { class: 'form-stack' },
          field('Label', labelSel),
          h('div', { class: 'field' },
            h('label', { for: 'loc-address' }, 'Address'),
            h('div', { class: 'addr-row' }, addr, findBtn),
            h('p', { class: 'hint' }, 'Type the address and tap Find on map, or tap the map below to set the point.')),
          mapHost,
          pickStatus,
          addBtn));

      const signOut = h('button', { class: 'btn btn-outline btn-block', type: 'button', onclick: () => auth.endSession() }, icon('logout'), 'Sign out');

      content.replaceChildren(
        title,
        profileCard,
        placesCard,
        signOut,
        h('p', { class: 'small muted center' }, 'Online payments are processed securely.'));

      try {
        pickMap = MapKit.create(mapHost, { center: locs[0] || MapKit.DELHI, zoom: 12 });
        state.map = pickMap;
        pickMap.onPick(async ({ lat, lng }) => {
          pickedPlace = { lat, lng, address: '' };
          pickMap.setPlace({ lat, lng });
          setPickStatus('Finding the address for this point…');
          try {
            const address = await MapKit.reverseGeocode(lat, lng);
            pickedPlace.address = address;
            addr.value = address;
            pickMap.setPlace({ lat, lng, address });
            setPickStatus('Point set on the map. Tap Add saved place to save it.');
          } catch {
            setPickStatus('Could not read the street name. Type the address in the box above.');
          }
        });
        if (locs.length > 0) pickMap.fit([locs[locs.length - 1]], { maxZoom: 13 });
        setTimeout(() => {
          if (pickMap) pickMap.invalidate();
        }, 80);
      } catch {
        mapHost.replaceChildren(h('div', { class: 'map-empty' }, 'The map is not available now.'));
      }
    })();
  }

  // ------------------------------------------------------------------ boot

  window.addEventListener('hashchange', router);
  router();
})();
