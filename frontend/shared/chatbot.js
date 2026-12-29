/* Cargo assistant — floating chat widget shared by the customer, driver and admin apps.
   Loaded after the app script (defer). It is self-contained: no CargoCore dependency,
   because the admin console does not load core.js.

   It uses the signed-in session from localStorage, talks to /api/v1/chatbot/query and
   shows the answer with its citations, thumbs feedback and a "human agent" hand-off. */
(() => {
  'use strict';

  const API = '/api/v1';
  const SESSION_KEYS = ['cargo_customer_session', 'cargo_driver_session', 'cargo_admin_session'];
  const OPEN_KEY = 'cargo_chat_open';

  // ------------------------------------------------------------------ session

  function readSession() {
    for (const key of SESSION_KEYS) {
      try {
        const value = JSON.parse(localStorage.getItem(key) || 'null');
        if (value && value.access && value.user && value.user.id) return { storeKey: key, value };
      } catch {
        /* ignore a broken entry */
      }
    }
    return null;
  }

  function writeSession(storeKey, value) {
    try {
      localStorage.setItem(storeKey, JSON.stringify(value));
    } catch {
      /* storage may be off */
    }
  }

  async function refreshSession(session) {
    if (!session.value.refresh) return false;
    try {
      const res = await fetch(API + '/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: session.value.refresh }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      session.value.access = data.access_token;
      session.value.refresh = data.refresh_token;
      writeSession(session.storeKey, session.value);
      return true;
    } catch {
      return false;
    }
  }

  async function apiCall(path, options, session) {
    const opts = options || {};
    const send = async () => {
      const headers = { 'Content-Type': 'application/json' };
      headers.Authorization = 'Bearer ' + session.value.access;
      const res = await fetch(API + path, {
        method: opts.method || 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
      return res;
    };
    let res;
    try {
      res = await send();
    } catch {
      throw new Error('Cannot reach the server. Check your connection and try again.');
    }
    if (res.status === 401 && (await refreshSession(session))) res = await send();
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* empty body */
    }
    if (!res.ok) {
      const e = (data && data.error) || {};
      const err = new Error(e.message || 'Something went wrong. Please try again.');
      err.code = e.code;
      err.details = e.details;
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ------------------------------------------------------------------ DOM

  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'html') node.innerHTML = value; // static icon markup only
        else if (key === 'text') node.textContent = value;
        else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
        else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }

  const CHAT_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

  const SUGGESTIONS = [
    'How is the waiting charge calculated?',
    'Can I cancel and get a refund?',
    'When can I file a dispute?',
    'What are the current rates?',
  ];

  // ------------------------------------------------------------------ widget

  let session = readSession();
  let panel = null;
  let log = null;
  let input = null;
  let sendBtn = null;
  let typing = null;
  let errorBox = null;
  let fab = null;
  let chatId = null;
  let busy = false;

  function chatStorageKey() {
    const user = session && session.value.user;
    return user ? 'cargo_chat_' + session.value.user.role.toLowerCase() + '_' + user.id : null;
  }

  function loadChatId() {
    const key = chatStorageKey();
    if (!key) return null;
    try {
      return localStorage.getItem(key) || null;
    } catch {
      return null;
    }
  }

  function saveChatId(id) {
    const key = chatStorageKey();
    if (!key) return;
    try {
      if (id) localStorage.setItem(key, id);
      else localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }

  function scrollToEnd() {
    if (log) log.scrollTop = log.scrollHeight;
  }

  function showError(message) {
    if (!errorBox) return;
    errorBox.textContent = message || '';
    errorBox.hidden = !message;
  }

  function addMessage(role, text) {
    const node = el('div', { class: 'cb-msg ' + (role === 'user' ? 'cb-msg-user' : 'cb-msg-bot'), text });
    log.appendChild(node);
    scrollToEnd();
    return node;
  }

  function addAssistant(data) {
    const bubble = addMessage('assistant', data.response);
    if (data.mode === 'degraded') bubble.classList.add('is-degraded');

    if (Array.isArray(data.citations) && data.citations.length > 0) {
      const chips = el('div', { class: 'cb-cites' });
      const seen = new Set();
      for (const cite of data.citations) {
        const label = (cite.sourceType || 'source') + ' · ' + (cite.referenceId || '');
        if (seen.has(label)) continue;
        seen.add(label);
        chips.appendChild(el('span', { class: 'cb-cite', title: cite.snippet || '' }, label));
      }
      bubble.appendChild(chips);

      const details = el('details', { class: 'cb-cite-detail' },
        el('summary', {}, 'Sources'),
        el('ul', {}, data.citations.slice(0, 5).map((cite) =>
          el('li', {}, (cite.sourceType || 'source') + ' ' + (cite.referenceId || '') + ': ' + (cite.snippet || '')))));
      bubble.appendChild(details);
    }

    if (Array.isArray(data.quickReplies) && data.quickReplies.length > 0) {
      const quick = el('div', { class: 'cb-quick' });
      for (const reply of data.quickReplies) {
        quick.appendChild(el('button', { type: 'button', onclick: () => send(reply) }, reply));
      }
      bubble.appendChild(quick);
    }

    const actions = el('div', { class: 'cb-feedback' });
    const up = el('button', { class: 'cb-fb-btn', type: 'button', 'aria-pressed': 'false', 'aria-label': 'This answer helped' }, 'Helpful');
    const down = el('button', { class: 'cb-fb-btn', type: 'button', 'aria-pressed': 'false', 'aria-label': 'This answer did not help' }, 'Not helpful');
    const rate = async (rating, node, other) => {
      try {
        await apiCall('/chat/feedback', { method: 'POST', body: { messageId: data.messageId, rating } }, session);
        node.setAttribute('aria-pressed', 'true');
        other.setAttribute('aria-pressed', 'false');
        addMessage('assistant', 'Thank you for the feedback.');
      } catch (err) {
        showError(err.message);
      }
    };
    up.addEventListener('click', () => rate(1, up, down));
    down.addEventListener('click', () => rate(-1, down, up));
    actions.appendChild(up);
    actions.appendChild(down);
    bubble.appendChild(actions);

    if (typeof data.confidence === 'number') {
      bubble.appendChild(el('span', { class: 'cb-msg-note' },
        data.mode === 'hybrid_extractive' ? 'Sources: platform policy and your booking records.' : ''));
    }
    scrollToEnd();
  }

  function setBusy(value) {
    busy = value;
    if (sendBtn) sendBtn.disabled = value;
    if (input) input.disabled = value;
    if (typing) typing.hidden = !value;
  }

  async function send(text) {
    const message = String(text || '').trim();
    if (!message || busy || !session) return;
    showError('');
    addMessage('user', message);
    if (input) input.value = '';
    setBusy(true);
    try {
      const data = await apiCall('/chatbot/query', { method: 'POST', body: { sessionId: chatId || undefined, query: message } }, session);
      if (data.sessionId) {
        chatId = data.sessionId;
        saveChatId(chatId);
      }
      addAssistant(data);
      if (data.retrieval && data.retrieval.candidates === 0) {
        addMessage('assistant', 'I could not find a matching policy or booking yet. You can ask a human agent from the menu above.');
      }
    } catch (err) {
      if (err.code === 'RATE_LIMITED') {
        showError('Too many questions in a short time. Wait a minute and try again.');
      } else if (err.status === 401) {
        showError('Your session has ended. Sign in again to use the assistant.');
      } else {
        showError(err.message);
      }
    } finally {
      setBusy(false);
      if (input) input.focus();
    }
  }

  async function loadHistory() {
    log.replaceChildren();
    typing = el('div', { class: 'cb-typing', hidden: 'true' }, 'Checking the platform records…');
    chatId = loadChatId();
    if (!chatId) {
      addMessage('assistant',
        'Hello. I am the Cargo assistant. I can explain platform policies, fares, refunds and the status of your own bookings. ' +
        'I cannot cancel a trip or move money.');
      const quick = el('div', { class: 'cb-quick' });
      for (const suggestion of SUGGESTIONS) {
        quick.appendChild(el('button', { type: 'button', onclick: () => send(suggestion) }, suggestion));
      }
      log.appendChild(quick);
      log.appendChild(typing);
      return;
    }
    try {
      const data = await apiCall('/chat/sessions/' + encodeURIComponent(chatId) + '/messages', {}, session);
      if (!data.messages || data.messages.length === 0) {
        saveChatId(null);
        chatId = null;
        await loadHistory();
        return;
      }
      for (const message of data.messages) {
        if (message.sender === 'user') addMessage('user', message.content);
        else addAssistant({ messageId: message.id, response: message.content, citations: message.citations, mode: message.mode, confidence: null });
      }
    } catch (err) {
      saveChatId(null);
      chatId = null;
      addMessage('assistant', 'I could not load your earlier questions. Start a new one below.');
    }
    log.appendChild(typing);
    scrollToEnd();
  }

  async function newChat() {
    try {
      const data = await apiCall('/chat/sessions', { method: 'POST', body: {} }, session);
      chatId = data.id;
      saveChatId(chatId);
    } catch {
      chatId = null;
      saveChatId(null);
    }
    await loadHistory();
  }

  async function escalate() {
    showError('');
    try {
      await apiCall('/chat/escalate', { method: 'POST', body: { sessionId: chatId || undefined, query: 'User asked for a human agent from the chat panel' } }, session);
      addMessage('assistant', 'I sent this chat to the human support queue. An agent will review it.');
    } catch (err) {
      showError(err.message);
    }
  }

  function buildPanel() {
    const closeBtn = el('button', { class: 'cb-head-btn', type: 'button', 'aria-label': 'Close the assistant', onclick: () => toggle(false) }, 'Close');
    const humanBtn = el('button', { class: 'cb-head-btn', type: 'button', onclick: escalate }, 'Human agent');
    const newBtn = el('button', { class: 'cb-head-btn', type: 'button', onclick: newChat }, 'New chat');

    log = el('div', { class: 'cb-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Assistant conversation' });
    errorBox = el('div', { class: 'cb-error', role: 'alert', hidden: 'true' });
    input = el('textarea', {
      class: 'cb-input',
      rows: '1',
      placeholder: 'Ask about your booking or a policy',
      'aria-label': 'Your question',
      maxlength: '1000',
    });
    sendBtn = el('button', { class: 'cb-send', type: 'submit' }, 'Send');
    const form = el('form', { class: 'cb-form' }, input, sendBtn);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      send(input.value);
    });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        send(input.value);
      }
    });

    panel = el('div', { class: 'cb-panel', role: 'dialog', 'aria-modal': 'false', 'aria-label': 'Cargo assistant', hidden: 'true' },
      el('div', { class: 'cb-head' },
        el('div', {}, el('div', { class: 'cb-head-title' }, 'Cargo assistant'), el('div', { class: 'cb-head-sub' }, 'Policies and your own bookings')),
        el('div', { class: 'cb-head-spacer' }),
        humanBtn, newBtn, closeBtn),
      log,
      errorBox,
      form);
    return panel;
  }

  function toggle(open) {
    if (!panel || !fab) return;
    const next = open === undefined ? panel.hidden : open;
    panel.hidden = !next;
    fab.hidden = next;
    try {
      localStorage.setItem(OPEN_KEY, next ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (next) {
      if (!chatId) loadHistory();
      setTimeout(() => {
        if (input) input.focus();
        scrollToEnd();
      }, 30);
    }
  }

  function build() {
    const root = el('div', { class: 'cb-root' });
    fab = el('button', { class: 'cb-fab', type: 'button', 'aria-label': 'Open the Cargo assistant', onclick: () => toggle(true) });
    fab.innerHTML = CHAT_ICON;
    fab.appendChild(document.createTextNode('Help'));
    root.appendChild(fab);
    root.appendChild(buildPanel());
    document.body.appendChild(root);

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && panel && !panel.hidden) toggle(false);
    });
  }

  function applySessionState() {
    session = readSession();
    const signedIn = Boolean(session);
    if (fab) fab.hidden = !signedIn || (panel && !panel.hidden);
    if (!signedIn && panel && !panel.hidden) toggle(false);
    return signedIn;
  }

  function boot() {
    build();
    const signedIn = applySessionState();
    let open = false;
    try {
      open = localStorage.getItem(OPEN_KEY) === '1';
    } catch {
      /* ignore */
    }
    if (signedIn) chatId = loadChatId();
    if (signedIn && open) toggle(true);
    // Sign in or sign out in another tab, or in this app.
    setInterval(applySessionState, 5000);
    window.addEventListener('focus', applySessionState);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
