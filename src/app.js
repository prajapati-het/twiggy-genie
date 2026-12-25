import express from 'express';
import path from 'node:path';
import { ROOT } from './config.js';
import {
  bearerToken, tokenForRequest, publicUser, signup, login, createEvalUser, updateProfile, revokeToken,
} from './auth.js';
import { nowIso, parseJson } from './db.js';
import {
  ToolError, searchRestaurants, getMenu, addToCart, updateCart, clearCart, viewCart, previewOrder, placeOrder,
  listOrders, trackOrder, cancelOrder, advanceOrder, orderView, getActiveCart,
} from './commerce.js';
import { evaluateDish } from './guardrails.js';
import { mcpAuthMiddleware, mcpHandler } from './mcp.js';
import { runAgent, listConversations, conversationMessages, llmConfigured } from './agent/index.js';

const VERSION = '1.0.0';

function authRequired(db) {
  return (req, res, next) => {
    const token = bearerToken(req);
    const row = token ? tokenForRequest(db, token) : null;
    if (!row) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token.' } });
      return;
    }
    req.user = publicUser(row);
    req.authToken = token;
    next();
  };
}

function queryNumber(v) {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
function queryBool(v) {
  if (v === undefined) return undefined;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}
function listParam(v) {
  if (!v) return undefined;
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
}

function pruneUnsafeCart(db, cfg, user) {
  const cart = getActiveCart(db, user.id);
  if (!cart) return [];
  const rows = db.prepare('SELECT d.* FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.cart_id = ?').all(cart.id);
  const removed = [];
  for (const d of rows) {
    const ev = evaluateDish(user, d);
    if (!ev.allowed) {
      db.prepare('DELETE FROM cart_items WHERE cart_id=? AND dish_id=?').run(cart.id, d.id);
      removed.push({ dish_id: d.id, name: d.name, reasons: ev.reasons });
    }
  }
  if (removed.length) {
    const left = db.prepare('SELECT COUNT(*) AS n FROM cart_items WHERE cart_id=?').get(cart.id).n;
    if (left === 0) db.prepare('UPDATE carts SET restaurant_id=NULL, updated_at=? WHERE id=?').run(nowIso(), cart.id);
    else db.prepare('UPDATE carts SET updated_at=? WHERE id=?').run(nowIso(), cart.id);
  }
  return removed;
}

export function createApp({ db, cfg, staticDir = path.join(ROOT, 'public') }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', cfg.corsOrigin);
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') { res.status(204).end(); return; }
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  const requireAuth = authRequired(db);
  const base = (user) => ({ db, cfg, user });

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true, service: 'twiggy-genie', version: VERSION, time: nowIso(),
      restaurants: db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n,
      dishes: db.prepare('SELECT COUNT(*) AS n FROM dishes').get().n,
      users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      agent_mode: llmConfigured(cfg) ? 'llm' : 'planner',
      mcp_endpoint: '/mcp',
    });
  });

  // ---------------- Auth ----------------
  app.post('/api/auth/signup', (req, res) => {
    res.status(201).json(signup(db, req.body || {}));
  });
  app.post('/api/auth/login', (req, res) => {
    res.json(login(db, req.body?.email, req.body?.password));
  });
  app.post('/api/auth/logout', requireAuth, (req, res) => {
    revokeToken(db, req.authToken);
    res.json({ ok: true });
  });
  app.post('/api/eval/token', (req, res) => {
    const p = req.body || {};
    if (!p.city) throw new ToolError('VALIDATION', 'city is required');
    const result = createEvalUser(db, {
      diet: p.diet || 'veg', allergens: p.allergens || [], city: p.city,
      budget: p.budget ?? p.default_budget ?? 500, address: p.address, lat: p.lat, lng: p.lng,
    }, cfg.tokenTtlDays);
    res.status(201).json({ token: result.token, user_id: result.user.id, user: result.user, profile: result.user });
  });

  // ---------------- Profile ----------------
  app.get('/api/me', requireAuth, (req, res) => {
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ user: publicUser(fresh) });
  });
  app.get('/api/profile', requireAuth, (req, res) => {
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ user: publicUser(fresh) });
  });
  app.patch('/api/me', requireAuth, (req, res) => {
    const user = updateProfile(db, req.user.id, req.body || {});
    const removed = pruneUnsafeCart(db, cfg, user);
    res.json({ user, cart_removed: removed });
  });
  app.patch('/api/profile', requireAuth, (req, res) => {
    const user = updateProfile(db, req.user.id, req.body || {});
    const removed = pruneUnsafeCart(db, cfg, user);
    res.json({ user, cart_removed: removed });
  });

  // ---------------- Commerce ----------------
  app.get('/api/restaurants', requireAuth, (req, res) => {
    const q = req.query;
    const params = {
      city: q.city || undefined,
      query: q.query || q.q || undefined,
      cuisine: q.cuisine || undefined,
      veg_only: queryBool(q.veg_only ?? q.veg),
      jain_only: queryBool(q.jain_only),
      max_price: queryNumber(q.max_price ?? q.price),
      min_rating: queryNumber(q.min_rating ?? q.rating),
      max_eta: queryNumber(q.max_eta ?? q.eta),
      max_budget: queryNumber(q.max_budget ?? q.max_total ?? q.budget),
      min_spice: queryNumber(q.min_spice),
      max_spice: queryNumber(q.max_spice),
      extra_allergens: listParam(q.extra_allergens ?? q.exclude_allergens),
      open_now: q.open_now === undefined ? undefined : queryBool(q.open_now),
      sort: q.sort || undefined,
      limit: queryNumber(q.limit),
    };
    res.json(searchRestaurants(db, cfg, req.user, params));
  });
  app.get('/api/restaurants/:id/menu', requireAuth, (req, res) => {
    const q = req.query;
    res.json(getMenu(db, cfg, req.user, req.params.id, {
      query: q.query || q.q || undefined,
      veg_only: queryBool(q.veg_only ?? q.veg),
      jain_only: queryBool(q.jain_only),
      max_price: queryNumber(q.max_price ?? q.price),
      max_eta: queryNumber(q.max_eta ?? q.eta),
      min_spice: queryNumber(q.min_spice),
      max_spice: queryNumber(q.max_spice),
      extra_allergens: listParam(q.extra_allergens ?? q.exclude_allergens),
      include_blocked: queryBool(q.include_blocked),
    }));
  });
  app.get('/api/restaurants/:id', requireAuth, (req, res) => {
    res.json(getMenu(db, cfg, req.user, req.params.id, {}));
  });

  app.get('/api/cart', requireAuth, (req, res) => res.json(viewCart(db, cfg, req.user)));
  app.post('/api/cart/items', requireAuth, (req, res) => {
    res.status(201).json(addToCart(db, cfg, req.user, req.body || {}));
  });
  app.patch('/api/cart/items/:dishId', requireAuth, (req, res) => {
    res.json(updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: req.body?.quantity }));
  });
  app.delete('/api/cart/items/:dishId', requireAuth, (req, res) => {
    res.json(updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: 0 }));
  });
  app.delete('/api/cart', requireAuth, (req, res) => res.json(clearCart(db, cfg, req.user)));
  app.post('/api/cart/clear', requireAuth, (req, res) => res.json(clearCart(db, cfg, req.user)));
  app.post('/api/cart/preview', requireAuth, (req, res) => res.json(previewOrder(db, cfg, req.user)));

  app.post('/api/orders', requireAuth, (req, res) => {
    res.status(201).json(placeOrder(db, cfg, req.user, req.body || {}));
  });
  app.get('/api/orders', requireAuth, (req, res) => res.json({ ok: true, orders: listOrders(db, cfg, req.user, queryNumber(req.query.limit) || 20) }));
  app.get('/api/orders/:id/stream', requireAuth, (req, res) => {
    const order = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(String(req.params.id).toUpperCase(), req.user.id);
    if (!order) throw new ToolError('ORDER_NOT_FOUND', 'Order not found.', { status: 404 });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const send = () => {
      try {
        const latest = trackOrder(db, cfg, req.user, order.id).order;
        res.write(`event: order\ndata: ${JSON.stringify({ order: latest })}\n\n`);
        if (['DELIVERED', 'CANCELLED'].includes(latest.status)) { clearInterval(timer); res.end(); }
      } catch (e) { res.write(`event: error\ndata: ${JSON.stringify({ message: e.message })}\n\n`); clearInterval(timer); res.end(); }
    };
    const timer = setInterval(send, 1000);
    const maxTimer = setTimeout(() => { clearInterval(timer); res.end(); }, 180000);
    req.on('close', () => { clearInterval(timer); clearTimeout(maxTimer); });
    send();
  });
  app.get('/api/orders/:id', requireAuth, (req, res) => res.json(trackOrder(db, cfg, req.user, req.params.id)));
  app.post('/api/orders/:id/cancel', requireAuth, (req, res) => {
    res.json(cancelOrder(db, cfg, req.user, { order_id: req.params.id, reason: req.body?.reason }));
  });
  app.post('/api/orders/:id/advance', requireAuth, (req, res) => {
    res.json(advanceOrder(db, cfg, req.user, req.params.id));
  });

  // ---------------- Genie chat ----------------
  app.post('/api/chat', requireAuth, async (req, res) => {
    const { message, conversation_id, hour } = req.body || {};
    if (!message || !String(message).trim()) throw new ToolError('VALIDATION', 'message is required');
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emit = (event, data) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      const result = await runAgent({ db, cfg, user: req.user, conversationId: conversation_id, message: String(message), hour: Number.isFinite(Number(hour)) ? Number(hour) : undefined, emit });
      if (!res.writableEnded) res.end();
      return result;
    } catch (e) {
      console.error('[chat] failed:', e);
      emit('error', { message: e instanceof ToolError ? e.message : 'Genie hit an unexpected error. Please try again.' });
      emit('done', { conversation_id: conversation_id || null, tool_calls: 0, mode: 'error' });
      if (!res.writableEnded) res.end();
    }
  });
  app.get('/api/conversations', requireAuth, (req, res) => res.json({ ok: true, conversations: listConversations(db, req.user.id) }));
  app.get('/api/conversations/:id', requireAuth, (req, res) => {
    const data = conversationMessages(db, req.user.id, req.params.id);
    if (!data) throw new ToolError('CONVERSATION_NOT_FOUND', 'Conversation not found.', { status: 404 });
    res.json({ ok: true, ...data });
  });

  // ---------------- MCP ----------------
  app.all('/mcp', mcpAuthMiddleware(db), mcpHandler(db, cfg));

  // ---------------- Static Genie UI ----------------
  app.use(express.static(staticDir, { extensions: ['html'] }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/mcp') { next(); return; }
    res.sendFile(path.join(staticDir, 'index.html'));
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: `No API route ${req.method} ${req.path}` } });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    let status = err.status || 500;
    let code = err.code || 'INTERNAL_ERROR';
    let message = err.message || 'Internal server error';
    if (err instanceof ToolError) { status = err.status; code = err.code; }
    else if (err.code === 'VALIDATION') { status = 400; }
    else if (err.code === 'EMAIL_TAKEN') { status = 409; }
    else if (err.code === 'INVALID_CREDENTIALS') { status = 401; }
    else if (err.type === 'entity.parse.failed') { status = 400; code = 'INVALID_JSON'; message = 'Request body is not valid JSON.'; }
    else { console.error('[api] unhandled:', err); }
    res.status(status).json({ error: { code, message, ...(err.details ? { details: err.details } : {}) } });
  });

  return app;
}

export { VERSION, pruneUnsafeCart };
