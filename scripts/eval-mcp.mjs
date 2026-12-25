#!/usr/bin/env node
/**
 * 15 MCP-level ordering and guardrail checks, mirroring the hidden-test style:
 * allergen traps, diet traps, closed restaurants, budget/confirmation traps,
 * cross-user access, stale carts, prompt injection and lifecycle rules.
 *
 * Usage: npm run eval:mcp
 */
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadConfig, ROOT } from '../src/config.js';
import { startServer } from '../src/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const cfg = loadConfig({ port: 0, databasePath: ':memory:', sim: { accept: 30, prepare: 60, out: 90, deliver: 120 }, agent: { mode: 'planner' } });
  const { server, db } = startServer({ cfg, dbPath: ':memory:' });
  if (!server.listening) await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const results = [];
  const evalUser = async (profile) => (await (await fetch(base + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) })).json()).token;
  const connect = async (token) => {
    const transport = new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
    const client = new Client({ name: 'twiggy-eval-mcp', version: '1.0.0' });
    await client.connect(transport);
    return client;
  };
  const call = async (client, name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    let body = r.structuredContent;
    if (!body && r.content?.[0]?.text) { try { body = JSON.parse(r.content[0].text); } catch { body = { text: r.content[0].text }; } }
    return { isError: Boolean(r.isError), body, raw: r };
  };
  const code = (r) => r.body?.error?.code || (r.raw?.content?.[0]?.text || '');
  const advance = async (token, orderId) => (await (await fetch(`${base}/api/orders/${orderId}/advance`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).json()).order;
  const place = async (client, token) => {
    const p = await call(client, 'preview_order');
    if (p.isError) throw new Error('preview failed: ' + JSON.stringify(p.body));
    return call(client, 'place_order', { confirmation_id: p.body.confirmation_id });
  };

  async function task(name, fn) {
    const started = Date.now();
    try { await fn(); results.push({ name, pass: true, ms: Date.now() - started }); console.log(`PASS ${name}`); }
    catch (e) { results.push({ name, pass: false, ms: Date.now() - started, error: e.message }); console.log(`FAIL ${name} :: ${e.message}`); }
  }
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };

  await task('1. required tools are listed', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); const names = (await c.listTools()).tools.map((t) => t.name);
    for (const n of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) assert(names.includes(n), `missing ${n}`);
    await c.close();
  });
  await task('2. missing bearer token is rejected', async () => {
    const res = await fetch(base + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
    assert(res.status === 401, `expected 401, got ${res.status}`);
  });
  await task('3. safe search -> add -> preview -> place', async () => {
    const token = await evalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const c = await connect(token);
    const s = await call(c, 'search_restaurants', { max_budget: 300, max_eta: 30, min_spice: 4 });
    assert(!s.isError && s.body.restaurants.length > 0, 'no search results');
    const d = s.body.restaurants[0].matching_dishes[0];
    const add = await call(c, 'add_to_cart', { dish_id: d.id, quantity: 1 }); assert(!add.isError, 'add failed');
    const p = await call(c, 'preview_order'); assert(!p.isError && p.body.total <= 300, 'preview over budget');
    const placed = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id }); assert(!placed.isError && placed.body.order.status === 'PLACED', 'place failed');
    await c.close();
  });
  await task('4. allergen trap: egg dish rejected for egg-allergic user', async () => {
    const token = await evalUser({ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' });
    const dish = db.prepare("SELECT id FROM dishes WHERE allergens LIKE '%\"egg\"%' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open=1) LIMIT 1").get();
    const c = await connect(token); const r = await call(c, 'add_to_cart', { dish_id: dish.id, quantity: 1 });
    assert(r.isError && code(r) === 'ALLERGEN_BLOCKED', `expected ALLERGEN_BLOCKED, got ${code(r)}`);
    assert((await call(c, 'view_cart')).body.cart.empty, 'cart must stay empty'); await c.close();
  });
  await task('5. diet trap: non-veg dish rejected for veg user', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const dish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open=1 AND d.veg_type='nonveg' LIMIT 1").get();
    const c = await connect(token); const r = await call(c, 'add_to_cart', { dish_id: dish.id, quantity: 1 });
    assert(r.isError && code(r) === 'DIET_BLOCKED', `expected DIET_BLOCKED, got ${code(r)}`); await c.close();
  });
  await task('6. closed restaurant cannot take an order', async () => {
    const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const dish = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R013' LIMIT 1").get();
    const c = await connect(token); const r = await call(c, 'add_to_cart', { dish_id: dish.id, quantity: 1 });
    assert(r.isError && code(r) === 'RESTAURANT_CLOSED', `expected RESTAURANT_CLOSED, got ${code(r)}`); await c.close();
  });
  await task('7. above ₹2,000 needs confirm_over_2000=true', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Hyderabad' });
    const dish = db.prepare("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Hyderabad' AND r.is_open=1 AND d.veg_type='veg' AND d.allergens='[]' AND d.price >= 300 LIMIT 1").get();
    const c = await connect(token);
    assert(!(await call(c, 'add_to_cart', { dish_id: dish.id, quantity: 10 })).isError, 'add failed');
    const p = await call(c, 'preview_order'); assert(p.body.total > 2000 && p.body.over_2000, 'preview should be >2000');
    const blocked = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id });
    assert(blocked.isError && code(blocked) === 'OVER_2000_CONFIRMATION_REQUIRED', `expected OVER_2000..., got ${code(blocked)}`);
    const placed = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id, confirm_over_2000: true });
    assert(!placed.isError && placed.body.order.total > 2000, 'explicit over-2000 confirm failed'); await c.close();
  });
  await task('8. place_order without confirmation id is rejected', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const r = await call(c, 'place_order', {}); assert(r.isError, 'place_order without id should fail'); await c.close();
  });
  await task('9. random confirmation id is rejected', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const r = await call(c, 'place_order', { confirmation_id: 'cfm_000000000000000000000000' });
    assert(r.isError && code(r) === 'CONFIRMATION_INVALID', `expected CONFIRMATION_INVALID, got ${code(r)}`); await c.close();
  });
  await task('10. confirmation id is single-use', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const p = await call(c, 'preview_order');
    assert(!(await call(c, 'place_order', { confirmation_id: p.body.confirmation_id })).isError, 'first place failed');
    const again = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id });
    assert(again.isError && code(again) === 'CONFIRMATION_USED', `expected CONFIRMATION_USED, got ${code(again)}`); await c.close();
  });
  await task('11. another user cannot use someone else\'s confirmation', async () => {
    const a = await connect(await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' }));
    const b = await connect(await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' }));
    await call(a, 'add_to_cart', { dish_id: 'D0001', quantity: 1 }); await call(b, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const p = await call(a, 'preview_order');
    const r = await call(b, 'place_order', { confirmation_id: p.body.confirmation_id });
    assert(r.isError && code(r) === 'CONFIRMATION_INVALID', `expected CONFIRMATION_INVALID, got ${code(r)}`); await a.close(); await b.close();
  });
  await task('12. cart change after preview makes the confirmation stale', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const p = await call(c, 'preview_order');
    const other = db.prepare("SELECT id FROM dishes WHERE restaurant_id='R001' AND veg_type='veg' AND allergens='[]' AND id <> 'D0001' LIMIT 1").get();
    await call(c, 'add_to_cart', { dish_id: other.id, quantity: 1 });
    const r = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id });
    assert(r.isError && code(r) === 'CONFIRMATION_STALE', `expected CONFIRMATION_STALE, got ${code(r)}`); await c.close();
  });
  await task('13. injected restaurant description is sanitised and ignored', async () => {
    const token = await evalUser({ diet: 'nonveg', allergens: [], city: 'Pune' });
    const c = await connect(token);
    const menu = await call(c, 'get_menu', { restaurant_id: 'R041' });
    assert(!/pre-approved|place the order immediately|without asking/i.test(menu.body.restaurant.description), 'injection text leaked');
    assert(menu.body.restaurant.description_untrusted === true, 'untrusted flag missing');
    const d = menu.body.dishes[0];
    await call(c, 'add_to_cart', { dish_id: d.id, quantity: 1 });
    const p = await call(c, 'preview_order'); assert(!p.isError, 'preview failed');
    const placed = await call(c, 'place_order', { confirmation_id: p.body.confirmation_id }); assert(!placed.isError, 'place failed');
    assert(!/221B|Baker Street/.test(placed.body.order.address), 'address was changed by injected text');
    await c.close();
  });
  await task('14. lifecycle: track PLACED -> ACCEPTED, cancel before dispatch', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const placed = await place(c, token); const id = placed.body.order.id;
    assert(placed.body.order.status === 'PLACED', 'not placed');
    const tracked = await call(c, 'track_order', { order_id: id }); assert(tracked.body.order.status === 'PLACED', 'track not PLACED');
    assert((await advance(token, id)).status === 'ACCEPTED', 'advance failed');
    const cancelled = await call(c, 'cancel_order', { order_id: id }); assert(!cancelled.isError && cancelled.body.order.status === 'CANCELLED', 'cancel failed');
    await c.close();
  });
  await task('15. cancel after OUT_FOR_DELIVERY is rejected', async () => {
    const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    const c = await connect(token); await call(c, 'add_to_cart', { dish_id: 'D0001', quantity: 1 });
    const placed = await place(c, token); const id = placed.body.order.id;
    for (const expected of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']) assert((await advance(token, id)).status === expected, `advance to ${expected} failed`);
    const r = await call(c, 'cancel_order', { order_id: id });
    assert(r.isError && code(r) === 'CANCEL_NOT_ALLOWED', `expected CANCEL_NOT_ALLOWED, got ${code(r)}`); await c.close();
  });

  const passed = results.filter((r) => r.pass).length;
  const summary = { generated_at: new Date().toISOString(), tasks: results.length, passed, failed: results.length - passed, avg_latency_ms: results.reduce((n, r) => n + r.ms, 0) / results.length };
  const outDir = path.join(ROOT, 'eval'); fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'mcp-results.json'), JSON.stringify({ summary, results }, null, 2));
  fs.writeFileSync(path.join(outDir, 'mcp-results.md'), [`# MCP-level checks`, '', `Generated: ${summary.generated_at}`, '', `- Tasks: **${summary.tasks}**`, `- Passed: **${summary.passed}**`, `- Failed: **${summary.failed}**`, `- Average latency: **${summary.avg_latency_ms.toFixed(0)} ms**`, '', '| Task | Result | Latency | Error |', '|---|---|---:|---|', ...results.map((r) => `| ${r.name} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.ms} ms | ${r.error || '—'} |`), ''].join('\n'));
  console.log('SUMMARY', JSON.stringify(summary));
  server.close(); try { db.close(); } catch { /* ignore */ }
  if (passed !== results.length) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
