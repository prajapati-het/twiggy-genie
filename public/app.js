const BUILD = '2026-12-26T09:15Z';
const VERSION = '1.0.0';
const ALLERGENS = [
  ['peanut', 'Peanut'], ['tree_nut', 'Tree nuts'], ['dairy', 'Dairy'], ['gluten', 'Gluten'],
  ['soy', 'Soy'], ['egg', 'Egg'], ['shellfish', 'Shellfish'], ['fish', 'Fish'],
];

const state = {
  token: localStorage.getItem('twiggy_token') || '',
  user: null,
  conversationId: localStorage.getItem('twiggy_conversation') || null,
  conversations: [],
  cart: null,
  orders: [],
  streaming: false,
  tts: false,
  currentTurn: null,
  orderStreams: new Map(),
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

function toast(message, ms = 2600) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function inlineMd(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>');
}
function renderMarkdown(text) {
  const lines = String(text || '').split(/\r?\n/);
  let html = ''; let inList = false;
  for (const line of lines) {
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inlineMd(line.replace(/^\s*[-*]\s+/, ''))}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      if (line.trim()) html += `<p>${inlineMd(line)}</p>`;
    }
  }
  if (inList) html += '</ul>';
  return html || '<p></p>';
}
function plainText(text) {
  return String(text || '').replace(/\*\*/g, '').replace(/`/g, '').replace(/^\s*[-*]\s+/gm, '');
}

async function api(path, { method = 'GET', body, auth = true } = {}) {
  const res = await fetch(path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(auth && state.token ? { authorization: `Bearer ${state.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) {
    if (res.status === 401 && auth) { logout(false); }
    const err = new Error(data?.error?.message || `Request failed (${res.status})`);
    err.code = data?.error?.code; err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}

function showAuthError(message) {
  const el = $('#authError');
  if (!message) { el.classList.add('hidden'); el.textContent = ''; return; }
  el.textContent = message; el.classList.remove('hidden');
}

/* ---------------- Auth ---------------- */
function buildAllergenChecks(container, selected = []) {
  container.innerHTML = ALLERGENS.map(([key, label]) => `
    <label class="chip-check"><input type="checkbox" value="${key}" ${selected.includes(key) ? 'checked' : ''}><span>${esc(label)}</span></label>
  `).join('');
}
function readAllergenChecks(container) {
  return $$('input:checked', container).map((i) => i.value);
}

function switchAuthTab(tab) {
  const login = tab === 'login';
  $('#tabLogin').classList.toggle('active', login);
  $('#tabSignup').classList.toggle('active', !login);
  $('#tabLogin').setAttribute('aria-selected', String(login));
  $('#tabSignup').setAttribute('aria-selected', String(!login));
  $('#loginForm').classList.toggle('hidden', !login);
  $('#signupForm').classList.toggle('hidden', login);
  showAuthError('');
}

async function afterAuth(result) {
  state.token = result.token;
  state.user = result.user || result.profile || null;
  state.conversationId = null;
  localStorage.setItem('twiggy_token', state.token);
  localStorage.removeItem('twiggy_conversation');
  await enterApp();
}

async function enterApp() {
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  renderUser();
  resetChatUI();
  showView('chat');
  await Promise.all([loadConversations(), loadCart(), loadOrders()]);
  if (state.conversationId) await loadConversation(state.conversationId);
  for (const order of state.orders) ensureOrderStream(order);
}

function logout(callApi = true) {
  if (callApi && state.token) api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  for (const ctrl of state.orderStreams.values()) { try { ctrl.abort(); } catch { /* ignore */ } }
  state.orderStreams.clear();
  state.token = ''; state.user = null; state.conversationId = null; state.cart = null; state.orders = [];
  localStorage.removeItem('twiggy_token'); localStorage.removeItem('twiggy_conversation');
  $('#appView').classList.add('hidden');
  $('#authView').classList.remove('hidden');
  switchAuthTab('login');
}

function renderUser() {
  if (!state.user) return;
  const name = state.user.name || 'Twiggy user';
  $('#userName').textContent = name;
  $('#avatar').textContent = (name[0] || 'T').toUpperCase();
  const dietLabel = { veg: 'veg', jain: 'Jain', eggetarian: 'eggetarian', nonveg: 'non-veg' }[state.user.diet] || state.user.diet;
  $('#userMeta').textContent = `${dietLabel} · ${state.user.city}`;
  $('#welcomeName').textContent = name.split(' ')[0];
  $('#buildStamp').textContent = `v${VERSION} · build ${BUILD}`;
}

/* ---------------- Navigation ---------------- */
const VIEW_META = {
  chat: ['Order with Genie', 'Talk naturally. Genie uses the same guarded tools as the MCP server.'],
  orders: ['Orders', 'Live status from the accelerated order simulator.'],
  profile: ['Profile', 'Diet, allergens and address enforced in code on every order.'],
};
function showView(view) {
  for (const v of ['chat', 'orders', 'profile']) $(`#${v}View`).classList.toggle('hidden', v !== view);
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#viewTitle').textContent = VIEW_META[view][0];
  $('#viewSub').textContent = VIEW_META[view][1];
  if (view === 'orders') loadOrders();
  if (view === 'profile') renderProfile();
  closeSidebar();
}
function openSidebar() { $('#sidebar').classList.add('open'); $('#sidebarScrim').classList.remove('hidden'); }
function closeSidebar() { $('#sidebar').classList.remove('open'); $('#sidebarScrim').classList.add('hidden'); }

/* ---------------- Chat ---------------- */
function resetChatUI() {
  $('#messages').innerHTML = `
    <div class="welcome" id="welcomeCard">
      <div class="welcome-kicker">Namaste, <span id="welcomeName">${esc((state.user?.name || 'there').split(' ')[0])}</span></div>
      <h2>What are you craving?</h2>
      <p>Tell me your mood, budget, timing or a dish. I’ll find a safe match, show the full bill and wait for your yes.</p>
      <div class="welcome-notes">
        <span><b>Diet-aware</b> veg, Jain, eggetarian, non-veg</span>
        <span><b>Allergen-safe</b> enforced before every add</span>
        <span><b>No surprise orders</b> preview + yes first</span>
      </div>
    </div>`;
  $('#typing').classList.add('hidden');
  state.currentTurn = null;
  if (state.user) renderUser();
  $('#messages').scrollTop = 0;
}

function addMessage(role, content, events = []) {
  const wrap = document.createElement('div');
  wrap.className = `msg ${role}`;
  const avatar = role === 'assistant' ? 'g' : (state.user?.name || 'Y')[0].toUpperCase();
  wrap.innerHTML = `<div class="msg-avatar">${esc(avatar)}</div><div class="msg-body"><div class="bubble"></div></div>`;
  $('.bubble', wrap).innerHTML = renderMarkdown(content);
  const trace = traceFromEvents(events);
  if (trace) $('.msg-body', wrap).appendChild(trace);
  $('#messages').appendChild(wrap);
  scrollMessages();
  return wrap;
}

function traceFromEvents(events) {
  const ends = (events || []).filter((e) => e.type === 'tool_end');
  if (!ends.length) return null;
  const trace = document.createElement('div');
  trace.className = 'trace';
  trace.innerHTML = `<span class="trace-label">${ends.length} tool call${ends.length === 1 ? '' : 's'}</span>`;
  for (const e of ends) trace.appendChild(toolChip(e.name, e.ok, e.ok ? e.summary : (e.error?.code || 'failed')));
  return trace;
}
function toolChip(name, ok, summary, pending = false) {
  const chip = document.createElement('span');
  chip.className = `tool-chip ${pending ? 'pending' : ok ? '' : 'fail'}`;
  chip.dataset.tool = name;
  chip.title = `${name}: ${summary || ''}`;
  const text = `${name}${summary ? ` · ${summary}` : ''}`;
  chip.innerHTML = `<span class="tick">${pending ? '…' : ok ? '✓' : '!'}</span><span class="tool-text">${esc(text.length > 64 ? text.slice(0, 61) + '…' : text)}</span>`;
  return chip;
}

function addUserMessage(text) {
  const el = addMessage('user', text);
  $('#welcomeCard')?.remove();
  return el;
}

function addAssistantPlaceholder() {
  const wrap = document.createElement('div');
  wrap.className = 'msg assistant';
  wrap.innerHTML = `<div class="msg-avatar">g</div><div class="msg-body"><div class="bubble"></div><div class="trace hidden"><span class="trace-label">Tools</span></div><div class="tracking-host"></div></div>`;
  $('#messages').appendChild(wrap);
  scrollMessages();
  state.currentTurn = { el: wrap, bubble: $('.bubble', wrap), trace: $('.trace', wrap), trackingHost: $('.tracking-host', wrap), text: '', tools: [] };
  return state.currentTurn;
}

function addToolStart(name, args) {
  const t = state.currentTurn; if (!t) return;
  t.trace.classList.remove('hidden');
  const chip = toolChip(name, true, '', true);
  chip.title = `${name}(${JSON.stringify(args || {})})`;
  t.trace.appendChild(chip);
  t.tools.push({ name, ok: null });
  scrollMessages();
}
function addToolEnd(name, ok, summary) {
  const t = state.currentTurn; if (!t) return;
  const pending = [...t.trace.querySelectorAll('.tool-chip.pending')].filter((c) => c.dataset.tool === name);
  const chip = pending[pending.length - 1];
  if (chip) {
    const replacement = toolChip(name, ok, summary);
    replacement.title = chip.title;
    chip.replaceWith(replacement);
  } else {
    t.trace.classList.remove('hidden');
    t.trace.appendChild(toolChip(name, ok, summary));
  }
  const last = [...t.tools].reverse().find((x) => x.name === name && x.ok === null);
  if (last) last.ok = ok;
  scrollMessages();
}
function appendToken(text) {
  const t = state.currentTurn; if (!t) return;
  t.text += text;
  t.bubble.innerHTML = renderMarkdown(t.text);
  scrollMessages();
}
function scrollMessages() {
  const box = $('#messages');
  box.scrollTop = box.scrollHeight;
}

async function streamSse(url, options, onEvent, signal) {
  const res = await fetch(url, {
    ...options,
    signal,
    headers: { ...(options.headers || {}), authorization: `Bearer ${state.token}` },
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { const j = await res.json(); msg = j?.error?.message || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, idx); buffer = buffer.slice(idx + 2);
      let event = 'message'; const dataLines = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      }
      if (!dataLines.length) continue;
      let data; try { data = JSON.parse(dataLines.join('\n')); } catch { continue; }
      onEvent(event, data);
    }
  }
}

async function sendMessage(text) {
  const message = String(text ?? '').trim();
  if (!message || state.streaming) return;
  state.streaming = true;
  $('#sendBtn').disabled = true;
  $('#chatInput').value = ''; autoGrow();
  addUserMessage(message);
  $('#typing').classList.remove('hidden');
  addAssistantPlaceholder();
  let finalText = '';
  try {
    await streamSse('/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message, conversation_id: state.conversationId, hour: new Date().getHours() }),
    }, (event, data) => {
      if (event === 'meta') {
        state.conversationId = data.conversation_id;
        localStorage.setItem('twiggy_conversation', state.conversationId);
      } else if (event === 'tool_start') {
        addToolStart(data.name, data.args);
      } else if (event === 'tool_end') {
        addToolEnd(data.name, data.ok, data.ok ? data.summary : (data.error?.code || 'failed'));
      } else if (event === 'token') {
        appendToken(data.text || '');
        finalText += data.text || '';
      } else if (event === 'cart') {
        setCart(data.cart);
      } else if (event === 'order') {
        addTrackingCard(data.order);
        upsertOrder(data.order);
      } else if (event === 'notice') {
        appendToken(`\n_${data.message}_\n`);
      } else if (event === 'error') {
        appendToken(`\n${data.message || 'Something went wrong.'}\n`);
        finalText += data.message || '';
      } else if (event === 'done') {
        if (data.conversation_id) state.conversationId = data.conversation_id;
        $('#typing').classList.add('hidden');
      }
    });
  } catch (e) {
    appendToken(`\nI couldn't reach Genie: ${e.message}\n`);
    finalText += e.message;
  } finally {
    state.streaming = false;
    $('#sendBtn').disabled = false;
    $('#typing').classList.add('hidden');
    if (!state.currentTurn?.text) appendToken('Done.');
    state.currentTurn = null;
    loadConversations();
    loadCart();
    loadOrders();
    if (state.tts && finalText.trim()) speak(plainText(finalText));
    $('#chatInput').focus();
  }
}

function autoGrow() {
  const ta = $('#chatInput');
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight, 120)}px`;
}

/* ---------------- Conversations ---------------- */
async function loadConversations() {
  try {
    const data = await api('/api/conversations');
    state.conversations = data.conversations || [];
    const list = $('#convList');
    if (!state.conversations.length) {
      list.innerHTML = '<div class="side-label" style="padding:6px 10px;color:#769582;letter-spacing:0">No chats yet</div>';
      return;
    }
    list.innerHTML = '';
    for (const c of state.conversations) {
      const b = document.createElement('button');
      b.className = `conv-item${c.id === state.conversationId ? ' active' : ''}`;
      b.textContent = c.title || 'New chat';
      b.title = c.title || 'New chat';
      b.addEventListener('click', () => loadConversation(c.id));
      list.appendChild(b);
    }
  } catch { /* sidebar is non-critical */ }
}
async function loadConversation(id) {
  try {
    const data = await api(`/api/conversations/${id}`);
    state.conversationId = id;
    localStorage.setItem('twiggy_conversation', id);
    $('#messages').innerHTML = '';
    for (const m of data.messages) addMessage(m.role, m.content, m.events || []);
    if (!data.messages.length) resetChatUI();
    $$('.conv-item').forEach((b) => b.classList.toggle('active', b.textContent === data.conversation.title));
    showView('chat');
    scrollMessages();
  } catch (e) {
    toast(e.message);
    state.conversationId = null; localStorage.removeItem('twiggy_conversation'); resetChatUI();
  }
}
function newChat() {
  state.conversationId = null; localStorage.removeItem('twiggy_conversation');
  resetChatUI();
  $$('.conv-item').forEach((b) => b.classList.remove('active'));
  showView('chat');
  $('#chatInput').focus();
}

/* ---------------- Cart ---------------- */
function setCart(cart) {
  state.cart = cart;
  renderCart();
}
async function loadCart() {
  try { const data = await api('/api/cart'); setCart(data.cart); } catch { /* ignore */ }
}
function vegClass(v) { return v === 'nonveg' ? 'nonveg' : v === 'egg' ? 'egg' : ''; }
function renderCart() {
  const cart = state.cart;
  const count = cart?.item_count || 0;
  $('#mobileCartCount').textContent = count;
  const title = $('#cartTitle'), body = $('#cartBody'), foot = $('#cartFoot'), clear = $('#clearCartBtn');
  if (!cart || cart.empty) {
    title.textContent = 'Nothing here yet';
    clear.classList.add('hidden'); foot.classList.add('hidden');
    body.innerHTML = `<div class="cart-empty"><div class="cart-empty-art"><span></span><span></span><span></span></div><p>Your cart is empty. Ask Genie for something good.</p></div>`;
    return;
  }
  title.textContent = cart.restaurant?.name || 'Your cart';
  clear.classList.remove('hidden');
  const issues = (cart.issues || []).map((i) => `<div class="cart-issue">${esc(i.message || i.name)}</div>`).join('');
  body.innerHTML = `${issues}
    <div class="cart-rest"><div><strong>${esc(cart.restaurant?.name || '')}</strong><span>${esc(cart.restaurant?.cuisine || '')} · ${esc(cart.restaurant?.city || '')}${cart.restaurant?.is_open === false ? ' · CLOSED' : ''}</span></div><span class="eta-badge">${cart.eta_minutes ?? '—'} min</span></div>
    ${cart.items.map((i) => `
      <div class="cart-item">
        <span class="veg-mark ${vegClass(i.veg_type)}" title="${esc(i.veg_type)}"></span>
        <div><div class="cart-item-name">${esc(i.name)}</div><div class="cart-item-meta">${i.qty} × ${money(i.unit_price)} · spice ${i.spice_level}/5${i.allergens?.length ? ` · ${esc(i.allergens.join(', '))}` : ''}</div></div>
        <div class="cart-item-price">${money(i.line_total)}</div>
      </div>`).join('')}`;
  foot.classList.remove('hidden');
  foot.innerHTML = `
    <div class="sum-row"><span>Subtotal</span><span>${money(cart.subtotal)}</span></div>
    <div class="sum-row"><span>Delivery</span><span>${cart.delivery_fee ? money(cart.delivery_fee) : 'FREE'}</span></div>
    <div class="sum-row total"><span>Total</span><span>${money(cart.total)}</span></div>
    ${cart.over_2000 ? `<div class="over-warn">Above ₹2,000. Genie will ask you to confirm once more before placing this order.</div>` : ''}
    <p class="cart-hint">Ask Genie to change quantities, swap a dish or checkout. Nothing is ordered until you reply <b>yes</b> to the preview.</p>`;
}
async function clearCart() {
  try {
    const data = await api('/api/cart', { method: 'DELETE' });
    setCart(data.cart); toast('Cart cleared');
  } catch (e) { toast(e.message); }
}

/* ---------------- Orders & live tracking ---------------- */
const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const STEP_LABEL = { PLACED: 'Placed', ACCEPTED: 'Accepted', PREPARING: 'Preparing', OUT_FOR_DELIVERY: 'On the way', DELIVERED: 'Delivered' };
function statusClass(status) {
  if (status === 'DELIVERED') return 'delivered';
  if (status === 'CANCELLED') return 'cancelled';
  if (status === 'OUT_FOR_DELIVERY') return 'out';
  return '';
}
function trackingStepsHtml(order) {
  const idx = STEPS.indexOf(order.status);
  return `<div class="track-steps">${STEPS.map((s, i) => {
    const cls = order.status === 'CANCELLED' ? '' : i < idx ? 'done' : i === idx ? 'done current' : '';
    return `<div class="track-step ${cls}"><span>${esc(STEP_LABEL[s])}</span></div>`;
  }).join('')}</div>`;
}
function trackingMeta(order) {
  if (order.status === 'CANCELLED') return 'Cancelled. You can start a new order with Genie.';
  if (order.status === 'DELIVERED') return `Delivered · ${order.item_count} item${order.item_count === 1 ? '' : 's'} · ${money(order.total)}`;
  return `ETA ${order.eta_minutes} min · ${order.item_count} item${order.item_count === 1 ? '' : 's'} · ${money(order.total)} · ${esc(order.restaurant?.name || '')}`;
}
function addTrackingCard(order) {
  const host = state.currentTurn?.trackingHost || $('#messages');
  let card = host.querySelector(`[data-tracking-order="${CSS.escape(order.id)}"]`);
  if (!card) {
    card = document.createElement('div');
    card.className = 'tracking-card';
    card.dataset.trackingOrder = order.id;
    card.innerHTML = `<div class="tracking-head"><strong>Live order · ${esc(order.id)}</strong><span class="track-status"></span></div>${trackingStepsHtml(order)}<div class="tracking-meta"></div>`;
    host.appendChild(card);
  }
  updateTrackingCard(card, order);
  ensureOrderStream(order);
  scrollMessages();
}
function updateTrackingCard(card, order) {
  card.querySelector('.track-steps')?.replaceWith(htmlToEl(trackingStepsHtml(order)));
  card.querySelector('.track-status').textContent = order.status.replaceAll('_', ' ');
  card.querySelector('.tracking-meta').textContent = trackingMeta(order);
}
function htmlToEl(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }

function ensureOrderStream(order) {
  if (!order || ['DELIVERED', 'CANCELLED'].includes(order.status) || state.orderStreams.has(order.id)) return;
  const ctrl = new AbortController();
  state.orderStreams.set(order.id, ctrl);
  streamSse(`/api/orders/${order.id}/stream`, { method: 'GET' }, (event, data) => {
    if (event === 'order' && data.order) {
      upsertOrder(data.order);
      if (['DELIVERED', 'CANCELLED'].includes(data.order.status)) {
        state.orderStreams.delete(order.id); ctrl.abort();
      }
    }
  }, ctrl.signal).catch(() => { state.orderStreams.delete(order.id); });
}
function upsertOrder(order) {
  const idx = state.orders.findIndex((o) => o.id === order.id);
  if (idx >= 0) state.orders[idx] = order; else state.orders.unshift(order);
  state.orders.sort((a, b) => new Date(b.placed_at) - new Date(a.placed_at));
  renderOrders();
  for (const card of $$(`[data-tracking-order="${CSS.escape(order.id)}"]`)) updateTrackingCard(card, order);
  if (!['DELIVERED', 'CANCELLED'].includes(order.status)) ensureOrderStream(order);
}
async function loadOrders() {
  try {
    const data = await api('/api/orders');
    state.orders = data.orders || [];
    renderOrders();
    for (const o of state.orders) ensureOrderStream(o);
  } catch { /* ignore */ }
}
function renderOrders() {
  const box = $('#ordersList'); if (!box) return;
  if (!state.orders.length) {
    box.innerHTML = `<div class="empty-state"><h3>No orders yet</h3><p>Ask Genie for something spicy, light or sweet. Your orders and live status will appear here.</p></div>`;
    return;
  }
  box.innerHTML = state.orders.map((o) => `
    <article class="order-card" data-order-card="${esc(o.id)}">
      <div class="order-top">
        <div><h3>${esc(o.restaurant?.name || 'Restaurant')} <span style="font-weight:500;color:var(--muted)">· ${esc(o.id)}</span></h3><p>${new Date(o.placed_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${esc(o.address)}</p></div>
        <span class="status-badge ${statusClass(o.status)}">${esc(o.status.replaceAll('_', ' '))}</span>
      </div>
      ${trackingStepsHtml(o)}
      <div class="order-items">${o.items.map((i) => `<span>${i.qty} × ${esc(i.name)}</span>`).join('')}</div>
      <div class="order-bottom">
        <div class="order-total">${money(o.total)} <span style="font-weight:500;color:var(--muted);font-size:11px">· ${o.item_count} item${o.item_count === 1 ? '' : 's'} · ETA ${o.eta_minutes} min</span></div>
        <div class="order-actions">
          ${o.can_cancel ? `<button class="btn small ghost" data-cancel-order="${esc(o.id)}">Cancel order</button>` : ''}
          ${['DELIVERED', 'CANCELLED'].includes(o.status) ? `<span class="tracking-meta">${o.status === 'DELIVERED' ? 'Delivered' : 'Cancelled'}</span>` : '<span class="tracking-meta">Live tracking on</span>'}
        </div>
      </div>
    </article>`).join('');
  $$('[data-cancel-order]', box).forEach((b) => b.addEventListener('click', () => cancelOrder(b.dataset.cancelOrder)));
}
async function cancelOrder(id) {
  try {
    const data = await api(`/api/orders/${id}/cancel`, { method: 'POST', body: { reason: 'Cancelled in Genie' } });
    upsertOrder(data.order); toast(`Order ${id} cancelled`);
  } catch (e) { toast(e.message); }
}

/* ---------------- Profile ---------------- */
function renderProfile() {
  const u = state.user; if (!u) return;
  $('#pfName').value = u.name || ''; $('#pfPhone').value = u.phone || ''; $('#pfEmail').value = u.email || '';
  $('#pfAddress').value = u.address || ''; $('#pfCity').value = u.city; $('#pfDiet').value = u.diet; $('#pfBudget').value = u.default_budget;
  buildAllergenChecks($('#pfAllergens'), u.allergens || []);
  $('#profileSaved').classList.add('hidden');
}
async function saveProfile(e) {
  e.preventDefault();
  const body = {
    name: $('#pfName').value.trim(), phone: $('#pfPhone').value.trim(), address: $('#pfAddress').value.trim(),
    city: $('#pfCity').value, diet: $('#pfDiet').value, default_budget: Number($('#pfBudget').value) || 500,
    allergens: readAllergenChecks($('#pfAllergens')),
  };
  try {
    const data = await api('/api/me', { method: 'PATCH', body });
    state.user = data.user; renderUser(); renderProfile();
    $('#profileSaved').classList.remove('hidden');
    if (data.cart_removed?.length) toast(`Removed ${data.cart_removed.length} unsafe item${data.cart_removed.length === 1 ? '' : 's'} from your cart`, 3600);
    else toast('Profile saved');
    loadCart();
  } catch (err) { toast(err.message); }
}

/* ---------------- Voice ---------------- */
let recognition = null; let voiceTranscript = '';
function setupVoice() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('#micBtn');
  if (!SR) { btn.title = 'Voice input is not supported in this browser'; btn.addEventListener('click', () => toast('Voice input works in Chrome or Edge. Type instead.')); return; }
  recognition = new SR();
  recognition.lang = 'en-IN'; recognition.interimResults = true; recognition.continuous = false; recognition.maxAlternatives = 1;
  recognition.onstart = () => { voiceTranscript = ''; btn.classList.add('listening'); btn.textContent = '■'; toast('Listening… speak your order', 1600); };
  recognition.onresult = (event) => {
    let text = '';
    for (let i = event.resultIndex; i < event.results.length; i++) text += event.results[i][0].transcript;
    voiceTranscript = text.trim(); $('#chatInput').value = voiceTranscript; autoGrow();
  };
  recognition.onerror = (event) => { btn.classList.remove('listening'); btn.textContent = '●'; if (event.error !== 'no-speech' && event.error !== 'aborted') toast(`Voice error: ${event.error}`); };
  recognition.onend = () => {
    btn.classList.remove('listening'); btn.textContent = '●';
    const text = voiceTranscript.trim();
    if (text && !state.streaming) sendMessage(text);
  };
  btn.addEventListener('click', () => {
    if (btn.classList.contains('listening')) { recognition.stop(); return; }
    try { recognition.start(); } catch { /* already started */ }
  });
}
function speak(text) {
  if (!('speechSynthesis' in window)) return;
  try { window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text.slice(0, 900)); u.lang = 'en-IN'; u.rate = 1.04; window.speechSynthesis.speak(u); } catch { /* ignore */ }
}

/* ---------------- Events ---------------- */
function bindEvents() {
  $('#tabLogin').addEventListener('click', () => switchAuthTab('login'));
  $('#tabSignup').addEventListener('click', () => switchAuthTab('signup'));
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); showAuthError('');
    try { await afterAuth(await api('/api/auth/login', { method: 'POST', body: { email: $('#loginEmail').value, password: $('#loginPassword').value }, auth: false })); }
    catch (err) { showAuthError(err.message); }
  });
  $('#signupForm').addEventListener('submit', async (e) => {
    e.preventDefault(); showAuthError('');
    try {
      const body = {
        name: $('#suName').value.trim(), phone: $('#suPhone').value.trim(), email: $('#suEmail').value.trim(), password: $('#suPassword').value,
        city: $('#suCity').value, address: $('#suAddress').value.trim(), diet: $('#suDiet').value, default_budget: Number($('#suBudget').value) || 500,
        allergens: readAllergenChecks($('#suAllergens')),
      };
      await afterAuth(await api('/api/auth/signup', { method: 'POST', body, auth: false }));
    } catch (err) { showAuthError(err.message); }
  });
  $('#demoBtn').addEventListener('click', async () => {
    showAuthError('');
    try {
      const data = await api('/api/eval/token', { method: 'POST', body: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }, auth: false });
      await afterAuth({ token: data.token, user: data.user || data.profile });
      toast('Demo profile ready: veg, peanut allergy, Bengaluru');
    } catch (err) { showAuthError(err.message); }
  });
  $('#logoutBtn').addEventListener('click', () => logout(true));
  $$('.nav-btn').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));
  $('#newChatBtn').addEventListener('click', newChat);
  $('#openSidebar').addEventListener('click', openSidebar);
  $('#closeSidebar').addEventListener('click', closeSidebar);
  $('#sidebarScrim').addEventListener('click', closeSidebar);
  $('#chatForm').addEventListener('submit', (e) => { e.preventDefault(); sendMessage($('#chatInput').value); });
  $('#chatInput').addEventListener('input', autoGrow);
  $('#chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage($('#chatInput').value); } });
  $('#suggestions').addEventListener('click', (e) => { const b = e.target.closest('button[data-msg]'); if (b) sendMessage(b.dataset.msg); });
  $('#clearCartBtn').addEventListener('click', clearCart);
  $('#refreshOrders').addEventListener('click', loadOrders);
  $('#profileForm').addEventListener('submit', saveProfile);
  $('#ttsBtn').addEventListener('click', () => {
    state.tts = !state.tts; $('#ttsBtn').setAttribute('aria-pressed', String(state.tts));
    if (!state.tts && 'speechSynthesis' in window) window.speechSynthesis.cancel();
    toast(state.tts ? 'Replies will be read aloud' : 'Read-aloud off');
  });
  $('#mobileCartBtn').addEventListener('click', () => {
    const panel = $('#cartPanel');
    panel.classList.toggle('mobile-open');
    $('#mobileCartBtn').innerHTML = panel.classList.contains('mobile-open') ? 'Close cart' : `Cart <span id="mobileCartCount">${state.cart?.item_count || 0}</span>`;
  });
}

async function boot() {
  buildAllergenChecks($('#suAllergens'), []);
  bindEvents(); setupVoice();
  $('#buildStamp').textContent = `v${VERSION} · build ${BUILD}`;
  if (!state.token) return;
  try {
    const data = await api('/api/me');
    state.user = data.user;
    await enterApp();
  } catch { logout(false); }
}

boot();
