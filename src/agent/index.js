import crypto from 'node:crypto';
import { nowIso, parseJson } from '../db.js';
import { runTool, summariseToolResult, toolErrorBody } from '../tools.js';
import { cartView, getActiveCart } from '../commerce.js';
import { emptyState, runPlanner } from './planner.js';
import { runLlmAgent } from './llm.js';

export async function createConversation(db, userId, title = 'New chat') {
  const id = `conv_${crypto.randomBytes(9).toString('hex')}`;
  const now = nowIso();
  await db.run('INSERT INTO conversations (id,user_id,title,state,created_at,updated_at) VALUES (?,?,?,?,?,?)', [id, userId, title, JSON.stringify(emptyState()), now, now]);
  return await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
}

export async function getOrCreateConversation(db, userId, conversationId) {
  if (conversationId) {
    const c = await db.get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', [conversationId, userId]);
    if (c) return c;
  }
  return await createConversation(db, userId);
}

export async function listConversations(db, userId, limit = 20) {
  return await db.all(`
    SELECT c.id, c.title, c.created_at, c.updated_at,
      (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
    FROM conversations c WHERE c.user_id = ? ORDER BY c.updated_at DESC LIMIT ?
  `, [userId, limit]);
}

export async function conversationMessages(db, userId, conversationId) {
  const c = await db.get('SELECT * FROM conversations WHERE id = ? AND user_id = ?', [conversationId, userId]);
  if (!c) return null;
  const rows = await db.all('SELECT id, role, content, events, created_at FROM messages WHERE conversation_id = ? ORDER BY id', [conversationId]);
  return { conversation: { id: c.id, title: c.title, created_at: c.created_at, updated_at: c.updated_at }, messages: rows.map((m) => ({ ...m, events: parseJson(m.events, []) })) };
}

async function saveMessage(db, conversationId, role, content, events = []) {
  const info = await db.run('INSERT INTO messages (conversation_id,role,content,events,created_at) VALUES (?,?,?,?,?)', [conversationId, role, content, JSON.stringify(events), nowIso()]);
  await db.run('UPDATE conversations SET updated_at=? WHERE id=?', [nowIso(), conversationId]);
  return info.lastInsertRowid;
}

function chunksOf(text) {
  const words = String(text).match(/\S+\s*/g) || [String(text)];
  const chunks = [];
  for (let i = 0; i < words.length; i += 3) chunks.push(words.slice(i, i + 3).join(''));
  return chunks;
}

function safeArgs(args) {
  const out = {};
  for (const [k, v] of Object.entries(args || {})) {
    if (k === 'confirmation_id') out[k] = typeof v === 'string' ? `${v.slice(0, 10)}…` : v;
    else out[k] = v;
  }
  return out;
}

export function llmConfigured(cfg) {
  return cfg.agent.mode !== 'planner' && Boolean(cfg.agent.llmApiKey && cfg.agent.llmModel && cfg.agent.llmBaseUrl);
}

export async function runAgent({ db, cfg, user, conversationId, message, hour, emit = () => {} }) {
  let conv = await getOrCreateConversation(db, user.id, conversationId);
  const state = { ...emptyState(), ...parseJson(conv.state, {}) };
  if (!conv.title || conv.title === 'New chat') {
    const title = String(message || 'New chat').slice(0, 60);
    await db.run('UPDATE conversations SET title=?, updated_at=? WHERE id=?', [title, nowIso(), conv.id]);
    conv = { ...conv, title };
  }
  emit('meta', { conversation_id: conv.id, conversation_title: conv.title, mode: llmConfigured(cfg) ? 'llm' : 'planner' });
  await saveMessage(db, conv.id, 'user', String(message || ''), []);

  const toolEvents = [];
  let toolCalls = 0;
  const baseCtx = { db, cfg, user };
  const emitCart = async () => {
    try { emit('cart', { cart: await cartView(db, cfg, user, await getActiveCart(db, user.id)) }); } catch (e) { console.error('[agent] cart snapshot failed:', e.message); }
  };
  const tool = async (name, args = {}) => {
    toolCalls += 1;
    const started = Date.now();
    const startEvent = { type: 'tool_start', name, args: safeArgs(args), at: new Date().toISOString() };
    emit('tool_start', { name, args: safeArgs(args) });
    try {
      const result = await runTool(baseCtx, name, args);
      const summary = summariseToolResult(name, result);
      const ev = { ...startEvent, type: 'tool_end', ok: true, summary, duration_ms: Date.now() - started };
      toolEvents.push(ev);
      emit('tool_end', { name, ok: true, summary, duration_ms: ev.duration_ms });
      if (name === 'place_order' && result.order) emit('order', { order: result.order });
      if (name === 'cancel_order' && result.order) emit('order', { order: result.order });
      if (name === 'track_order' && result.order) emit('order', { order: result.order });
      if (['add_to_cart', 'update_cart', 'clear_cart', 'preview_order', 'place_order'].includes(name)) await emitCart();
      return result;
    } catch (e) {
      const body = toolErrorBody(e);
      const ev = { ...startEvent, type: 'tool_end', ok: false, error: body.error, duration_ms: Date.now() - started };
      toolEvents.push(ev);
      emit('tool_end', { name, ok: false, error: body.error, duration_ms: ev.duration_ms });
      throw e;
    }
  };

  let reply = '';
  let usage = null;
  let mode = 'planner';
  const blockedTool = (name, args, err) => {
    toolCalls += 1;
    const started = Date.now();
    const startEvent = { type: 'tool_start', name, args: safeArgs(args), at: new Date().toISOString() };
    emit('tool_start', { name, args: safeArgs(args) });
    const body = toolErrorBody(err);
    const ev = { ...startEvent, type: 'tool_end', ok: false, error: body.error, duration_ms: Date.now() - started };
    toolEvents.push(ev);
    emit('tool_end', { name, ok: false, error: body.error, duration_ms: ev.duration_ms });
  };
  const ctx = { db, cfg, user, state, message: String(message || ''), hour, tool, emit, conversationId: conv.id, blockedTool };

  if (llmConfigured(cfg)) {
    mode = 'llm';
    try {
      const result = await runLlmAgent(ctx);
      reply = result.reply;
      usage = result.usage || null;
    } catch (e) {
      console.error('[agent] LLM failed:', e.stack || e.message);
      emit('notice', { message: 'The configured LLM provider failed; using the built-in planner instead.' });
      if (toolCalls === 0) {
        mode = 'planner';
        const res = await runPlanner(ctx);
        reply = res.reply;
      } else {
        reply = `I hit an error with the AI provider after starting your request: ${e.message}. Please check the order/cart before trying again.`;
      }
    }
  } else {
    const res = await runPlanner(ctx);
    reply = res.reply;
  }

  await db.run('UPDATE conversations SET state=?, updated_at=? WHERE id=?', [JSON.stringify(state), nowIso(), conv.id]);
  await saveMessage(db, conv.id, 'assistant', reply, toolEvents);
  for (const chunk of chunksOf(reply)) emit('token', { text: chunk });
  await emitCart();
  emit('done', { conversation_id: conv.id, tool_calls: toolCalls, mode, usage });
  return { conversation_id: conv.id, reply, state, tool_calls: toolCalls, events: toolEvents, usage, mode };
}
