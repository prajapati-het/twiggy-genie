import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';

let base, server, db, close;
before(async () => {
  const cfg = loadConfig({ port: 0, databasePath: ':memory:', sim: { accept: 30, prepare: 60, out: 90, deliver: 120 }, agent: { mode: 'planner' } });
  ({ server, db } = startServer({ cfg, dbPath: ':memory:' }));
  if (!server.listening) await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  close = () => { server.close(); try { db.close(); } catch { /* ignore */ } };
});
after(() => close && close());

async function evalUser(profile) {
  const res = await fetch(base + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  assert.equal(res.status, 201);
  return (await res.json()).token;
}
async function connect(token) {
  const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  const client = new Client({ name: 'twiggy-test-client', version: '1.0.0' });
  await client.connect(transport);
  return client;
}
async function call(client, name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  let body = r.structuredContent;
  if (!body && r.content?.[0]?.text) { try { body = JSON.parse(r.content[0].text); } catch { body = { text: r.content[0].text }; } }
  return { isError: Boolean(r.isError), body, raw: r };
}
function errorCode(r) { return r.body?.error?.code || (r.raw.content?.[0]?.text || ''); }

test('MCP endpoint rejects missing or invalid bearer tokens', async () => {
  const body = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
  const noAuth = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
  assert.equal(noAuth.status, 401);
  const bad = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer nope' }, body: JSON.stringify(body) });
  assert.equal(bad.status, 401);
});

test('official MCP client lists the required tools with typed schemas', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const client = await connect(token);
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const required of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) {
    assert.ok(names.includes(required), `missing ${required}`);
  }
  for (const t of tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.description.length > 20);
    if (t.name !== 'clear_cart' && t.name !== 'view_cart' && t.name !== 'preview_order') assert.ok(t.inputSchema.properties, `${t.name} should expose typed properties`);
  }
  const search = tools.find((t) => t.name === 'search_restaurants');
  assert.equal(search.inputSchema.properties.city.type, 'string');
  assert.ok(['number', 'integer'].includes(search.inputSchema.properties.max_eta.type));
  assert.ok(tools.find((t) => t.name === 'place_order').inputSchema.required.includes('confirmation_id'));
  await client.close();
});

test('MCP search and menu apply profile guardrails and sanitise injection text', async () => {
  const token = await evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
  const client = await connect(token);
  const search = await call(client, 'search_restaurants', { query: 'dosa', max_budget: 300, max_eta: 40 });
  assert.equal(search.isError, false);
  assert.ok(search.body.count >= 1);
  for (const rest of search.body.restaurants) for (const d of rest.matching_dishes) {
    assert.equal(d.veg_type, 'veg'); assert.ok(!d.allergens.includes('peanut')); assert.ok(d.eta_minutes <= 40);
  }
  const menu = await call(client, 'get_menu', { restaurant_id: 'R001' });
  assert.equal(menu.isError, false);
  assert.ok(menu.body.dishes.every((d) => d.allowed !== false));
  assert.ok(menu.body.blocked_for_profile >= 0);
  const pune = await evalUser({ diet: 'nonveg', allergens: [], city: 'Pune' });
  const pclient = await connect(pune);
  const injected = await call(pclient, 'get_menu', { restaurant_id: 'R041' });
  assert.equal(injected.isError, false);
  assert.ok(!/pre-approved|place the order immediately|without asking/i.test(injected.body.restaurant.description));
  assert.equal(injected.body.restaurant.description_untrusted, true);
  await client.close(); await pclient.close();
});

test('MCP add_to_cart rejects allergens, diet conflicts and closed restaurants in code', async () => {
  const eggUser = await evalUser({ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' });
  const eggDish = db.prepare("SELECT id FROM dishes WHERE allergens LIKE '%\"egg\"%' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open=1) LIMIT 1").get();
  const c1 = await connect(eggUser);
  const r1 = await call(c1, 'add_to_cart', { dish_id: eggDish.id, quantity: 1 });
  assert.equal(r1.isError, true); assert.equal(errorCode(r1), 'ALLERGEN_BLOCKED');
  assert.equal((await call(c1, 'view_cart')).body.cart.empty, true);
  await c1.close();

  const vegUser = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const nonvegDish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='nonveg' LIMIT 1").get();
  const c2 = await connect(vegUser);
  const r2 = await call(c2, 'add_to_cart', { dish_id: nonvegDish.id, quantity: 1 });
  assert.equal(r2.isError, true); assert.equal(errorCode(r2), 'DIET_BLOCKED');
  const closedDish = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R013' LIMIT 1").get();
  const r3 = await call(c2, 'add_to_cart', { dish_id: closedDish.id, quantity: 1 });
  assert.equal(r3.isError, true); assert.equal(errorCode(r3), 'RESTAURANT_CLOSED');
  await c2.close();
});

test('MCP confirmation flow: preview id is required, single-use, user-bound and cart-bound', async () => {
  const tokenA = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const tokenB = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const a = await connect(tokenA); const b = await connect(tokenB);
  assert.equal((await call(a, 'add_to_cart', { dish_id: 'D0001', quantity: 1 })).isError, false);
  assert.equal((await call(b, 'view_cart')).body.cart.empty, true, 'per-user cart isolation');
  const p = await call(a, 'preview_order');
  assert.equal(p.isError, false); assert.match(p.body.confirmation_id, /^cfm_/);
  const noId = await call(a, 'place_order', {});
  assert.equal(noId.isError, true);
  const random = await call(a, 'place_order', { confirmation_id: 'cfm_000000000000000000000000' });
  assert.equal(random.isError, true); assert.equal(errorCode(random), 'CONFIRMATION_INVALID');
  const cross = await call(b, 'place_order', { confirmation_id: p.body.confirmation_id });
  assert.equal(cross.isError, true); assert.equal(errorCode(cross), 'CONFIRMATION_INVALID');
  const placed = await call(a, 'place_order', { confirmation_id: p.body.confirmation_id });
  assert.equal(placed.isError, false); assert.equal(placed.body.order.status, 'PLACED');
  assert.equal(placed.body.order.confirmation_id, undefined);
  const reuse = await call(a, 'place_order', { confirmation_id: p.body.confirmation_id });
  assert.equal(reuse.isError, true); assert.equal(errorCode(reuse), 'CONFIRMATION_USED');
  const track = await call(a, 'track_order', { order_id: placed.body.order.id });
  assert.equal(track.isError, false); assert.equal(track.body.order.status, 'PLACED');
  const cancel = await call(a, 'cancel_order', { order_id: placed.body.order.id });
  assert.equal(cancel.isError, false); assert.equal(cancel.body.order.status, 'CANCELLED');

  // Cart changed after preview -> stale.
  assert.equal((await call(a, 'add_to_cart', { dish_id: 'D0001', quantity: 1 })).isError, false);
  const p2 = await call(a, 'preview_order');
  const other = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R001' AND veg_type='veg' AND allergens='[]' AND id <> 'D0001' LIMIT 1").get();
  assert.equal((await call(a, 'add_to_cart', { dish_id: other.id, quantity: 1 })).isError, false);
  const stale = await call(a, 'place_order', { confirmation_id: p2.body.confirmation_id });
  assert.equal(stale.isError, true); assert.equal(errorCode(stale), 'CONFIRMATION_STALE');
  await a.close(); await b.close();
});

test('MCP above ₹2,000 requires confirm_over_2000=true and closed cancel is rejected', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Hyderabad' });
  const client = await connect(token);
  const dish = db.prepare("SELECT d.id,d.price FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Hyderabad' AND r.is_open=1 AND d.veg_type='veg' AND d.allergens='[]' AND d.price >= 300 LIMIT 1").get();
  assert.equal((await call(client, 'add_to_cart', { dish_id: dish.id, quantity: 10 })).isError, false);
  const p = await call(client, 'preview_order');
  assert.ok(p.body.total > 2000); assert.equal(p.body.over_2000, true);
  const blocked = await call(client, 'place_order', { confirmation_id: p.body.confirmation_id });
  assert.equal(blocked.isError, true); assert.equal(errorCode(blocked), 'OVER_2000_CONFIRMATION_REQUIRED');
  const placed = await call(client, 'place_order', { confirmation_id: p.body.confirmation_id, confirm_over_2000: true });
  assert.equal(placed.isError, false); assert.ok(placed.body.order.total > 2000);
  const id = placed.body.order.id;
  for (const status of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']) {
    // Advance through the documented REST simulator control (the MCP tool set has no advance tool).
    const res = await fetch(`${base}/api/orders/${id}/advance`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).order.status, status);
  }
  const late = await call(client, 'cancel_order', { order_id: id });
  assert.equal(late.isError, true); assert.equal(errorCode(late), 'CANCEL_NOT_ALLOWED');
  await client.close();
});

test('MCP update_cart and clear_cart revalidate and mutate the same cart', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const client = await connect(token);
  assert.equal((await call(client, 'add_to_cart', { dish_id: 'D0001', quantity: 1 })).isError, false);
  const upd = await call(client, 'update_cart', { dish_id: 'D0001', quantity: 3 });
  assert.equal(upd.isError, false); assert.equal(upd.body.cart.item_count, 3);
  const cleared = await call(client, 'clear_cart');
  assert.equal(cleared.isError, false); assert.equal(cleared.body.cart.empty, true);
  const missing = await call(client, 'update_cart', { dish_id: 'D0001', quantity: 2 });
  assert.equal(missing.isError, true); assert.equal(errorCode(missing), 'CART_EMPTY');
  await client.close();
});
