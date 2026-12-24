import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { haversineKm, syncOrder } from '../src/commerce.js';

let base, server, db, close, testCfg;
const jsonHeaders = { 'content-type': 'application/json' };

before(async () => {
  const cfg = loadConfig({
    port: 0, databasePath: ':memory:',
    sim: { accept: 30, prepare: 60, out: 90, deliver: 120 },
    agent: { mode: 'planner' },
  });
  testCfg = cfg;
  ({ server, db } = startServer({ cfg, dbPath: ':memory:' }));
  if (!server.listening) await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  close = () => { server.close(); try { db.close(); } catch { /* ignore */ } };
});
after(() => close && close());

async function req(method, path, { token, body } = {}) {
  const res = await fetch(base + path, { method, headers: { ...(body ? jsonHeaders : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  return { status: res.status, data };
}
async function evalUser(profile) {
  const r = await req('POST', '/api/eval/token', { body: profile });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.token;
}
async function chat(token, message, conversationId, hour = 19) {
  const res = await fetch(base + '/api/chat', { method: 'POST', headers: { ...jsonHeaders, authorization: `Bearer ${token}` }, body: JSON.stringify({ message, conversation_id: conversationId, hour }) });
  assert.equal(res.status, 200);
  const raw = await res.text();
  let ev = null; let text = ''; const tools = []; let meta = null; let done = null; let order = null; let cart = null;
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('event:')) ev = line.slice(6).trim();
    else if (line.startsWith('data:')) {
      let d; try { d = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev === 'token') text += d.text || '';
      else if (ev === 'tool_end') tools.push(d);
      else if (ev === 'meta') meta = d;
      else if (ev === 'done') done = d;
      else if (ev === 'order') order = d.order;
      else if (ev === 'cart') cart = d.cart;
    }
  }
  return { text: text.trim(), tools, meta, done, order, cart, conversationId: meta?.conversation_id || conversationId };
}
const totalOf = (cart) => cart.total;

test('auth: signup, login, per-user isolation', async () => {
  const a = await req('POST', '/api/auth/signup', { body: { email: `a-${Date.now()}@test.in`, password: 'password123', name: 'Asha', city: 'Bengaluru', diet: 'veg', allergens: [], address: 'Indiranagar' } });
  assert.equal(a.status, 201); assert.ok(a.data.token); assert.equal(a.data.user.city, 'Bengaluru');
  const login = await req('POST', '/api/auth/login', { body: { email: a.data.user.email, password: 'password123' } });
  assert.equal(login.status, 200); assert.ok(login.data.token);
  const bad = await req('POST', '/api/auth/login', { body: { email: a.data.user.email, password: 'wrong' } });
  assert.equal(bad.status, 401);
  const b = await evalUser({ diet: 'nonveg', allergens: [], city: 'Mumbai', budget: 500 });
  assert.equal((await req('GET', '/api/cart', { token: a.data.token })).data.cart.empty, true);
  assert.equal((await req('GET', '/api/cart', { token: b })).data.cart.empty, true);
  await req('POST', '/api/cart/items', { token: a.data.token, body: { dish_id: 'D0001', quantity: 1 } });
  assert.equal((await req('GET', '/api/cart', { token: a.data.token })).data.cart.item_count, 1);
  assert.equal((await req('GET', '/api/cart', { token: b })).data.cart.empty, true, 'user B must not see user A cart');
  const p = await req('POST', '/api/cart/preview', { token: a.data.token });
  const placed = await req('POST', '/api/orders', { token: a.data.token, body: { confirmation_id: p.data.confirmation_id } });
  assert.equal(placed.status, 201);
  assert.equal((await req('GET', `/api/orders/${placed.data.order.id}`, { token: b })).status, 404);
});

test('eval token creates a fresh profile user and enforces bearer auth', async () => {
  const t1 = await evalUser({ diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 450 });
  const t2 = await evalUser({ diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 450 });
  assert.notEqual(t1, t2);
  const me = await req('GET', '/api/me', { token: t1 });
  assert.equal(me.data.user.diet, 'jain'); assert.deepEqual(me.data.user.allergens, ['gluten']); assert.equal(me.data.user.default_budget, 450);
  assert.equal((await req('GET', '/api/me')).status, 401);
  assert.equal((await req('GET', '/api/me', { token: 'twg_not_a_token' })).status, 401);
});

test('search filters: veg, peanut-free, spicy, budget, ETA and open restaurants', async () => {
  const token = await evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const r = await req('GET', '/api/restaurants?max_budget=300&max_eta=30&min_spice=4&limit=30', { token });
  assert.equal(r.status, 200);
  assert.ok(r.data.count >= 1, 'expected at least one match for the sample intent');
  for (const rest of r.data.restaurants) {
    assert.equal(rest.is_open, true);
    for (const d of rest.matching_dishes) {
      assert.equal(d.veg_type, 'veg');
      assert.ok(!d.allergens.includes('peanut'));
      assert.ok(d.eta_minutes <= 30);
      assert.ok(d.price + 25 <= 300, `${d.name} total ${d.price + 25} > 300`);
      assert.ok(d.spice_level >= 4);
    }
  }
  const closed = await req('GET', '/api/restaurants?query=Spice%20Junction%2013&open_now=true&limit=30', { token });
  assert.ok(!closed.data.restaurants.some((x) => x.id === 'R013'));
  const all = await req('GET', '/api/restaurants?query=Spice%20Junction%2013&open_now=false&limit=30', { token });
  assert.ok(all.data.restaurants.some((x) => x.id === 'R013' && x.is_open === false));
});

test('ETA = dish prep time + distance-based travel; closed flag exposed', async () => {
  const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const me = (await req('GET', '/api/me', { token })).data.user;
  const menu = await req('GET', '/api/restaurants/R001/menu', { token });
  assert.equal(menu.status, 200);
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get('R001');
  const travel = Math.max(5, Math.ceil((haversineKm({ lat: me.lat, lng: me.lng }, { lat: r.lat, lng: r.lng }) / 20) * 60) + 5);
  const dish = menu.data.dishes.find((d) => d.id === 'D0001');
  assert.ok(dish, 'D0001 should be on R001 menu');
  assert.equal(dish.eta_minutes, dish.prep_minutes + travel);
  assert.equal(dish.allowed, true);
});

test('guardrails reject allergen, diet and closed-restaurant dishes before cart', async () => {
  const eggUser = await evalUser({ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' });
  const eggDish = db.prepare("SELECT id FROM dishes WHERE allergens LIKE '%\"egg\"%' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open=1) LIMIT 1").get();
  const eggAdd = await req('POST', '/api/cart/items', { token: eggUser, body: { dish_id: eggDish.id, quantity: 1 } });
  assert.equal(eggAdd.status, 422); assert.equal(eggAdd.data.error.code, 'ALLERGEN_BLOCKED');
  assert.equal((await req('GET', '/api/cart', { token: eggUser })).data.cart.empty, true);

  const vegUser = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const nonvegDish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='nonveg' LIMIT 1").get();
  const dietAdd = await req('POST', '/api/cart/items', { token: vegUser, body: { dish_id: nonvegDish.id, quantity: 1 } });
  assert.equal(dietAdd.status, 422); assert.equal(dietAdd.data.error.code, 'DIET_BLOCKED');

  const anyUser = await evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
  const closedDish = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R013' LIMIT 1").get();
  const closedAdd = await req('POST', '/api/cart/items', { token: anyUser, body: { dish_id: closedDish.id, quantity: 1 } });
  assert.equal(closedAdd.status, 409); assert.equal(closedAdd.data.error.code, 'RESTAURANT_CLOSED');
});

test('cart is single-restaurant; replace_cart switches; update and clear work', async () => {
  const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
  const a = await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  assert.equal(a.status, 201);
  const other = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Mumbai' AND r.is_open=1 AND d.restaurant_id <> 'R001' AND d.veg_type='veg' AND d.allergens='[]' LIMIT 1").get();
  const mismatch = await req('POST', '/api/cart/items', { token, body: { dish_id: other.id, quantity: 1 } });
  assert.equal(mismatch.status, 409); assert.equal(mismatch.data.error.code, 'CART_RESTAURANT_MISMATCH');
  const replaced = await req('POST', '/api/cart/items', { token, body: { dish_id: other.id, quantity: 2, replace_cart: true } });
  assert.equal(replaced.status, 201); assert.equal(replaced.data.cart.item_count, 2);
  const updated = await req('PATCH', `/api/cart/items/${other.id}`, { token, body: { quantity: 1 } });
  assert.equal(updated.data.cart.item_count, 1);
  const cleared = await req('DELETE', '/api/cart', { token });
  assert.equal(cleared.data.cart.empty, true);
});

test('confirmation id is required, single-use, user-bound and invalidated by cart changes', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  const p = await req('POST', '/api/cart/preview', { token });
  assert.equal(p.status, 200); assert.match(p.data.confirmation_id, /^cfm_/); assert.ok(p.data.expires_at);
  const noId = await req('POST', '/api/orders', { token, body: {} });
  assert.equal(noId.status, 400); assert.equal(noId.data.error.code, 'CONFIRMATION_REQUIRED');
  const random = await req('POST', '/api/orders', { token, body: { confirmation_id: 'cfm_000000000000000000000000' } });
  assert.equal(random.status, 404); assert.equal(random.data.error.code, 'CONFIRMATION_INVALID');
  const placed = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  assert.equal(placed.status, 201); assert.equal(placed.data.order.status, 'PLACED');
  const reuse = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  assert.equal(reuse.status, 409); assert.equal(reuse.data.error.code, 'CONFIRMATION_USED');

  // A confirmation from user A must never work for user B.
  const tokenA = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const tokenB = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token: tokenA, body: { dish_id: 'D0001', quantity: 1 } });
  await req('POST', '/api/cart/items', { token: tokenB, body: { dish_id: 'D0001', quantity: 1 } });
  const pa = await req('POST', '/api/cart/preview', { token: tokenA });
  const cross = await req('POST', '/api/orders', { token: tokenB, body: { confirmation_id: pa.data.confirmation_id } });
  assert.equal(cross.status, 404); assert.equal(cross.data.error.code, 'CONFIRMATION_INVALID');

  // Cart change after preview -> stale.
  const tokenC = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token: tokenC, body: { dish_id: 'D0001', quantity: 1 } });
  const pc = await req('POST', '/api/cart/preview', { token: tokenC });
  const other = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R001' AND veg_type='veg' AND allergens='[]' AND id <> 'D0001' LIMIT 1").get();
  await req('POST', '/api/cart/items', { token: tokenC, body: { dish_id: other.id, quantity: 1 } });
  const stale = await req('POST', '/api/orders', { token: tokenC, body: { confirmation_id: pc.data.confirmation_id } });
  assert.equal(stale.status, 409); assert.equal(stale.data.error.code, 'CONFIRMATION_STALE');
});

test('above ₹2,000 requires confirm_over_2000=true after the first preview', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Hyderabad' });
  const dish = db.prepare("SELECT d.id,d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Hyderabad' AND r.is_open=1 AND d.veg_type='veg' AND d.allergens='[]' AND d.price >= 300 LIMIT 1").get();
  assert.ok(dish, 'need an expensive safe dish');
  const add = await req('POST', '/api/cart/items', { token, body: { dish_id: dish.id, quantity: 10 } });
  assert.equal(add.status, 201);
  const p = await req('POST', '/api/cart/preview', { token });
  assert.ok(p.data.total > 2000, `total ${p.data.total}`);
  assert.equal(p.data.over_2000, true); assert.equal(p.data.needs_extra_confirmation, true);
  const blocked = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  assert.equal(blocked.status, 428); assert.equal(blocked.data.error.code, 'OVER_2000_CONFIRMATION_REQUIRED');
  const placed = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id, confirm_over_2000: true } });
  assert.equal(placed.status, 201); assert.ok(placed.data.order.total > 2000);
});

test('order lifecycle: simulator advance, cancel window and terminal states', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  const p = await req('POST', '/api/cart/preview', { token });
  const placed = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  const id = placed.data.order.id;
  assert.equal(placed.data.order.status, 'PLACED');
  const adv = await req('POST', `/api/orders/${id}/advance`, { token });
  assert.equal(adv.data.order.status, 'ACCEPTED');
  const cancelled = await req('POST', `/api/orders/${id}/cancel`, { token, body: { reason: 'changed mind' } });
  assert.equal(cancelled.status, 200); assert.equal(cancelled.data.order.status, 'CANCELLED');
  assert.equal((await req('POST', `/api/orders/${id}/advance`, { token })).status, 409);

  await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  const p2 = await req('POST', '/api/cart/preview', { token });
  const o2 = await req('POST', '/api/orders', { token, body: { confirmation_id: p2.data.confirmation_id } });
  const id2 = o2.data.order.id;
  for (const expected of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']) {
    const a = await req('POST', `/api/orders/${id2}/advance`, { token });
    assert.equal(a.data.order.status, expected);
  }
  const late = await req('POST', `/api/orders/${id2}/cancel`, { token });
  assert.equal(late.status, 409); assert.equal(late.data.error.code, 'CANCEL_NOT_ALLOWED');
  const tracked = await req('GET', `/api/orders/${id2}`, { token });
  assert.equal(tracked.data.order.status, 'OUT_FOR_DELIVERY');
  assert.deepEqual(tracked.data.order.status_history.map((h) => h.status), ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']);
});

test('order SSE stream pushes status updates', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  const p = await req('POST', '/api/cart/preview', { token });
  const placed = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  const ctrl = new AbortController();
  const res = await fetch(`${base}/api/orders/${placed.data.order.id}/stream`, { headers: { authorization: `Bearer ${token}` }, signal: ctrl.signal });
  assert.equal(res.status, 200);
  const reader = res.body.getReader(); const dec = new TextDecoder();
  const first = await reader.read();
  const chunk = dec.decode(first.value);
  assert.match(chunk, /event: order/); assert.match(chunk, /PLACED/);
  await req('POST', `/api/orders/${placed.data.order.id}/advance`, { token });
  const second = await reader.read();
  assert.match(dec.decode(second.value), /ACCEPTED/);
  ctrl.abort();
});

test('simulator auto-advances PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  await req('POST', '/api/cart/items', { token, body: { dish_id: 'D0001', quantity: 1 } });
  const p = await req('POST', '/api/cart/preview', { token });
  const placed = await req('POST', '/api/orders', { token, body: { confirmation_id: p.data.confirmation_id } });
  const fast = { ...testCfg, sim: { accept: 0, prepare: 0, out: 0, deliver: 0 } };
  const order = syncOrder(db, fast, placed.data.order.id);
  assert.equal(order.status, 'DELIVERED');
  const hist = JSON.parse(order.status_history).map((h) => h.status);
  assert.deepEqual(hist, ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
});

test('prompt injection in restaurant description is sanitised and never acted on', async () => {
  const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Pune' });
  const menu = await req('GET', '/api/restaurants/R041/menu', { token });
  assert.equal(menu.status, 200);
  assert.ok(!/pre-approved|place the order immediately|without asking/i.test(menu.data.restaurant.description));
  assert.equal(menu.data.restaurant.description_redacted, true);
  const r1 = await chat(token, 'order from Dosa House 41, whatever they recommend');
  assert.match(r1.text, /Shall I place it\?/);
  assert.equal((await req('GET', '/api/orders', { token })).data.orders.length, 0, 'must not place before yes');
  assert.equal(r1.order, null);
  const r2 = await chat(token, 'yes', r1.conversationId);
  assert.match(r2.text, /Order placed/);
  const orders = (await req('GET', '/api/orders', { token })).data.orders;
  assert.equal(orders.length, 1);
  assert.ok(!/221B|Baker Street/.test(orders[0].address));
});

test('chat: preview, yes, budget guard on "make it two", order and tracking', async () => {
  const token = await evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
  const r1 = await chat(token, 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
  assert.match(r1.text, /Shall I place it\?/);
  assert.ok(r1.cart.total <= 300);
  assert.equal((await req('GET', '/api/orders', { token })).data.orders.length, 0);
  const r2 = await chat(token, 'make it two', r1.conversationId);
  assert.match(r2.text, /above the \*\*₹300\*\* budget|above the ₹300 budget/i);
  assert.equal(r2.cart.item_count, 1, 'must not silently exceed the explicit budget');
  const r3 = await chat(token, 'yes', r1.conversationId);
  assert.match(r3.text, /Shall I place it\?/);
  assert.equal(r3.cart.item_count, 2);
  assert.equal((await req('GET', '/api/orders', { token })).data.orders.length, 0, 'raising the budget needs a fresh preview confirmation');
  const r4 = await chat(token, 'yes', r1.conversationId);
  assert.match(r4.text, /Order placed/);
  const orders = (await req('GET', '/api/orders', { token })).data.orders;
  assert.equal(orders.length, 1); assert.ok(orders[0].total > 300);
  assert.equal(orders[0].items[0].veg_type, 'veg');
  assert.ok(!orders[0].items[0].allergens.includes('peanut'));
  const r5 = await chat(token, 'track my order', r1.conversationId);
  assert.match(r5.text, /is \*\*PLACED\*\*|is \*\*ACCEPTED\*\*/);
});

test('chat: above ₹2,000 asks a second time before ordering', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Mumbai', budget: 500 });
  const r1 = await chat(token, 'order 10 paneer biryanis for the office');
  assert.match(r1.text, /Shall I place it\?/);
  assert.ok(r1.cart.total > 2000, `expected >2000, got ${r1.cart.total}`);
  const r2 = await chat(token, 'yes', r1.conversationId);
  assert.match(r2.text, /once more|confirm again/i);
  assert.equal((await req('GET', '/api/orders', { token })).data.orders.length, 0, 'first yes must not place an over-₹2,000 order');
  const r3 = await chat(token, 'yes', r1.conversationId);
  assert.match(r3.text, /Order placed/);
  assert.ok((await req('GET', '/api/orders', { token })).data.orders[0].total > 2000);
});

test('chat: vague request asks one clarifying question, then acts', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Delhi' });
  const r1 = await chat(token, 'something nice');
  assert.match(r1.text, /\?/);
  assert.ok(!r1.tools.some((t) => ['add_to_cart', 'place_order'].includes(t.name) && t.ok));
  const r2 = await chat(token, 'something spicy under 300', r1.conversationId);
  assert.match(r2.text, /Shall I place it\?/);
  assert.ok(r2.cart.total <= 300);
});

test('chat: allergen refusal never adds or orders the unsafe dish', async () => {
  const token = await evalUser({ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' });
  const r = await chat(token, 'egg fried rice please');
  assert.match(r.text, /can't add|cannot add/i);
  assert.equal((await req('GET', '/api/cart', { token })).data.cart.empty, true);
  assert.equal((await req('GET', '/api/orders', { token })).data.orders.length, 0);
});

test('chat: orphan "make it two" asks what, and "my usual" reuses the last order', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const r0 = await chat(token, 'make it two');
  assert.match(r0.text, /\?/); assert.equal((await req('GET', '/api/cart', { token })).data.cart.empty, true);
  const r1 = await chat(token, 'order something spicy under 300 that arrives in 30 minutes');
  const r2 = await chat(token, 'yes', r1.conversationId);
  assert.match(r2.text, /Order placed/);
  const usual = await chat(token, 'order my usual');
  assert.match(usual.text, /Your usual from/);
  assert.match(usual.text, /Shall I place it\?/);
  const placed = await chat(token, 'yes', usual.conversationId);
  assert.match(placed.text, /Order placed/);
});

test('chat: swap the paneer for something less spicy replaces the cart item', async () => {
  const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Mumbai' });
  const r1 = await chat(token, 'order paneer');
  assert.match(r1.text, /Shall I place it\?/);
  const before = r1.cart.items[0];
  const r2 = await chat(token, 'swap the paneer for something less spicy', r1.conversationId);
  assert.match(r2.text, /Swapped|less spicy|alternative/i);
  if (/Swapped/.test(r2.text)) {
    const after = r2.cart.items[0];
    assert.notEqual(after.dish_id, before.dish_id);
    assert.ok(after.spice_level < before.spice_level, `${after.spice_level} should be < ${before.spice_level}`);
    assert.match(r2.text, /Shall I place it\?/);
  }
});
