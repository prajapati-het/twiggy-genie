import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';

let appBase, appServer, db, closeApp;
let mockServer, mockBase, lastPreviewId = null, mockPhase = 'preview';

before(async () => {
  mockServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    const messages = body.messages || [];
    const toolMessages = messages.filter((m) => m.role === 'tool');
    const hasPreview = toolMessages.some((m) => { try { return JSON.parse(m.content).confirmation_id; } catch { return false; } });
    let message;
    if (mockPhase === 'preview') {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call_preview', type: 'function', function: { name: 'preview_order', arguments: '{}' } }] };
      mockPhase = 'same_turn_place';
    } else if (mockPhase === 'same_turn_place') {
      // An LLM that tries to preview and place in the same turn must be stopped by code.
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call_place', type: 'function', function: { name: 'place_order', arguments: JSON.stringify({ confirmation_id: lastPreviewId }) } }] };
      mockPhase = 'after_same_turn';
    } else if (mockPhase === 'after_same_turn') {
      message = { role: 'assistant', content: 'Here is your preview. Please reply yes if you want me to place it.' };
      mockPhase = 'await_yes';
    } else if (mockPhase === 'yes_place') {
      message = { role: 'assistant', content: null, tool_calls: [{ id: 'call_place_yes', type: 'function', function: { name: 'place_order', arguments: JSON.stringify({ confirmation_id: lastPreviewId }) } }] };
      mockPhase = 'after_yes';
    } else if (mockPhase === 'after_yes') {
      message = { role: 'assistant', content: 'Order placed (mock).' };
      mockPhase = 'done';
    } else {
      message = { role: 'assistant', content: 'Mock fallback.' };
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
  });
  mockServer.listen(0, '127.0.0.1');
  await once(mockServer, 'listening');
  mockBase = `http://127.0.0.1:${mockServer.address().port}/v1`;

  const cfg = loadConfig({
    port: 0, databasePath: ':memory:', sim: { accept: 30, prepare: 60, out: 90, deliver: 120 },
    agent: { mode: 'llm', llmBaseUrl: mockBase, llmModel: 'mock-model', llmApiKey: 'mock-key', llmTimeoutMs: 5000, llmMaxSteps: 6 },
  });
  ({ server: appServer, db } = await startServer({ cfg, dbPath: ':memory:' }));
  if (!appServer.listening) await once(appServer, 'listening');
  appBase = `http://127.0.0.1:${appServer.address().port}`;
  closeApp = () => { appServer.close(); mockServer.close(); try { db.close(); } catch { /* ignore */ } };
});
after(() => closeApp && closeApp());

async function evalUser(profile) {
  const res = await fetch(appBase + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  return (await res.json()).token;
}
async function chat(token, message, conversationId) {
  const res = await fetch(appBase + '/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ message, conversation_id: conversationId }) });
  const raw = await res.text();
  let ev = null; let text = ''; const tools = []; let meta = null; let order = null;
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('event:')) ev = line.slice(6).trim();
    else if (line.startsWith('data:')) {
      let d; try { d = JSON.parse(line.slice(5).trim()); } catch { continue; }
      if (ev === 'token') text += d.text || '';
      else if (ev === 'tool_end') tools.push(d);
      else if (ev === 'meta') meta = d;
      else if (ev === 'order') order = d.order;
    }
  }
  return { text: text.trim(), tools, meta, order, conversationId: meta?.conversation_id || conversationId };
}

test('LLM tool loop cannot place an order in the same turn as preview_order (code gate)', async () => {
  const token = await evalUser({ diet: 'veg', allergens: [], city: 'Bengaluru' });
  const add = await fetch(appBase + '/api/cart/items', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ dish_id: 'D0001', quantity: 1 }) });
  assert.equal(add.status, 201);
  const r1 = await chat(token, 'order D0001');
  assert.equal(r1.meta.mode, 'llm');
  assert.match(r1.text, /preview|reply yes/i);
  const place = r1.tools.find((t) => t.name === 'place_order');
  assert.ok(place, 'the mock LLM did try place_order in the same turn');
  assert.equal(place.ok, false);
  assert.equal(place.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await (await fetch(appBase + '/api/orders', { headers: { authorization: `Bearer ${token}` } })).json()).orders.length, 0, 'code must block the LLM order');
  const preview = r1.tools.find((t) => t.name === 'preview_order' && t.ok);
  assert.ok(preview);

  // Read the pending confirmation id from the database to emulate the next user turn.
  const pending = await db.get('SELECT state FROM conversations WHERE id = ?', [r1.conversationId]);
  lastPreviewId = JSON.parse(pending.state).pending.confirmation_id;
  mockPhase = 'yes_place';
  const r2 = await chat(token, 'yes', r1.conversationId);
  assert.match(r2.text, /Order placed/);
  const orders = (await (await fetch(appBase + '/api/orders', { headers: { authorization: `Bearer ${token}` } })).json()).orders;
  assert.equal(orders.length, 1);
  assert.equal(orders[0].status, 'PLACED');
});
