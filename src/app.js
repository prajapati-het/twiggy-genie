import express from 'express';
import path from 'node:path';
import { ROOT } from './config.js';
import {
  bearerToken, tokenForRequest, publicUser, signup, login, createEvalUser, updateProfile, revokeToken,
} from './auth.js';
import { nowIso } from './db.js';
import {
  ToolError, searchRestaurants, getMenu, addToCart, updateCart, clearCart, viewCart, previewOrder, placeOrder,
  listOrders, trackOrder, cancelOrder, advanceOrder, getActiveCart,
} from './commerce.js';
import { evaluateDish } from './guardrails.js';
import { mcpAuthMiddleware, mcpHandler } from './mcp.js';
import { runAgent, listConversations, conversationMessages, llmConfigured } from './agent/index.js';

const VERSION = '1.0.0';

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function authRequired(db) {
  return (req, res, next) => {
    Promise.resolve().then(async () => {
      const token = bearerToken(req);
      const row = token ? await tokenForRequest(db, token) : null;
      if (!row) {
        res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token.' } });
        return;
      }
      req.user = publicUser(row);
      req.authToken = token;
      next();
    }).catch(next);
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

async function pruneUnsafeCart(db, cfg, user) {
  const cart = await getActiveCart(db, user.id);
  if (!cart) return [];
  const rows = await db.all('SELECT d.* FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.cart_id = ?', [cart.id]);
  const removed = [];
  for (const d of rows) {
    const ev = evaluateDish(user, d);
    if (!ev.allowed) {
      await db.run('DELETE FROM cart_items WHERE cart_id=? AND dish_id=?', [cart.id, d.id]);
      removed.push({ dish_id: d.id, name: d.name, reasons: ev.reasons });
    }
  }
  if (removed.length) {
    const left = (await db.get('SELECT COUNT(*) AS n FROM cart_items WHERE cart_id=?', [cart.id])).n;
    if (left === 0) await db.run('UPDATE carts SET restaurant_id=NULL, updated_at=? WHERE id=?', [nowIso(), cart.id]);
    else await db.run('UPDATE carts SET updated_at=? WHERE id=?', [nowIso(), cart.id]);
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

  app.get('/api/health', asyncRoute(async (req, res) => {
    res.json({
      ok: true, service: 'twiggy-genie', version: VERSION, time: nowIso(),
      restaurants: (await db.get('SELECT COUNT(*) AS n FROM restaurants')).n,
      dishes: (await db.get('SELECT COUNT(*) AS n FROM dishes')).n,
      users: (await db.get('SELECT COUNT(*) AS n FROM users')).n,
      agent_mode: llmConfigured(cfg) ? 'llm' : 'planner',
      mcp_endpoint: '/mcp',
      database: String(cfg.databasePath).startsWith('libsql:') || String(cfg.databasePath).startsWith('http') ? 'hosted-libsql' : 'local-sqlite',
    });
  }));

  // ---------------- Auth ----------------
  app.post('/api/auth/signup', asyncRoute(async (req, res) => {
    res.status(201).json(await signup(db, req.body || {}));
  }));
  app.post('/api/auth/login', asyncRoute(async (req, res) => {
    res.json(await login(db, req.body?.email, req.body?.password));
  }));
  app.post('/api/auth/logout', requireAuth, asyncRoute(async (req, res) => {
    await revokeToken(db, req.authToken);
    res.json({ ok: true });
  }));
  app.post('/api/eval/token', asyncRoute(async (req, res) => {
    const p = req.body || {};
    if (!p.city) throw new ToolError('VALIDATION', 'city is required');
    const result = await createEvalUser(db, {
      diet: p.diet || 'veg', allergens: p.allergens || [], city: p.city,
      budget: p.budget ?? p.default_budget ?? 500, address: p.address, lat: p.lat, lng: p.lng,
    }, cfg.tokenTtlDays);
    res.status(201).json({ token: result.token, user_id: result.user.id, user: result.user, profile: result.user });
  }));

  // ---------------- Profile ----------------
  app.get('/api/me', requireAuth, asyncRoute(async (req, res) => {
    res.json({ user: publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])) });
  }));
  app.get('/api/profile', requireAuth, asyncRoute(async (req, res) => {
    res.json({ user: publicUser(await db.get('SELECT * FROM users WHERE id = ?', [req.user.id])) });
  }));
  app.patch('/api/me', requireAuth, asyncRoute(async (req, res) => {
    const user = await updateProfile(db, req.user.id, req.body || {});
    res.json({ user, cart_removed: await pruneUnsafeCart(db, cfg, user) });
  }));
  app.patch('/api/profile', requireAuth, asyncRoute(async (req, res) => {
    const user = await updateProfile(db, req.user.id, req.body || {});
    res.json({ user, cart_removed: await pruneUnsafeCart(db, cfg, user) });
  }));

  // ---------------- Commerce ----------------
  app.get('/api/restaurants', requireAuth, asyncRoute(async (req, res) => {
    const q = req.query;
    res.json(await searchRestaurants(db, cfg, req.user, {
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
    }));
  }));
  app.get('/api/restaurants/:id/menu', requireAuth, asyncRoute(async (req, res) => {
    const q = req.query;
    res.json(await getMenu(db, cfg, req.user, req.params.id, {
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
  }));
  app.get('/api/restaurants/:id', requireAuth, asyncRoute(async (req, res) => {
    res.json(await getMenu(db, cfg, req.user, req.params.id, {}));
  }));

  app.get('/api/cart', requireAuth, asyncRoute(async (req, res) => res.json(await viewCart(db, cfg, req.user))));
  app.post('/api/cart/items', requireAuth, asyncRoute(async (req, res) => {
    res.status(201).json(await addToCart(db, cfg, req.user, req.body || {}));
  }));
  app.patch('/api/cart/items/:dishId', requireAuth, asyncRoute(async (req, res) => {
    res.json(await updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: req.body?.quantity }));
  }));
  app.delete('/api/cart/items/:dishId', requireAuth, asyncRoute(async (req, res) => {
    res.json(await updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: 0 }));
  }));
  app.delete('/api/cart', requireAuth, asyncRoute(async (req, res) => res.json(await clearCart(db, cfg, req.user))));
  app.post('/api/cart/clear', requireAuth, asyncRoute(async (req, res) => res.json(await clearCart(db, cfg, req.user))));
  app.post('/api/cart/preview', requireAuth, asyncRoute(async (req, res) => res.json(await previewOrder(db, cfg, req.user))));

  app.post('/api/orders', requireAuth, asyncRoute(async (req, res) => {
    res.status(201).json(await placeOrder(db, cfg, req.user, req.body || {}));
  }));
  app.get('/api/orders', requireAuth, asyncRoute(async (req, res) => {
    res.json({ ok: true, orders: await listOrders(db, cfg, req.user, queryNumber(req.query.limit) || 20) });
  }));
  app.get('/api/orders/:id/stream', requireAuth, asyncRoute(async (req, res) => {
    const order = await db.get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [String(req.params.id).toUpperCase(), req.user.id]);
    if (!order) throw new ToolError('ORDER_NOT_FOUND', 'Order not found.', { status: 404 });
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let closed = false;
    let busy = false;
    const send = async () => {
      if (closed || busy) return;
      busy = true;
      try {
        const latest = (await trackOrder(db, cfg, req.user, order.id)).order;
        if (!closed) res.write(`event: order\ndata: ${JSON.stringify({ order: latest })}\n\n`);
        if (['DELIVERED', 'CANCELLED'].includes(latest.status)) { clearInterval(timer); clearTimeout(maxTimer); if (!closed) res.end(); }
      } catch (e) {
        if (!closed) { res.write(`event: error\ndata: ${JSON.stringify({ message: e.message })}\n\n`); res.end(); }
        clearInterval(timer); clearTimeout(maxTimer);
      } finally { busy = false; }
    };
    const timer = setInterval(send, 1000);
    const maxTimer = setTimeout(() => { clearInterval(timer); if (!closed) res.end(); }, 180000);
    req.on('close', () => { closed = true; clearInterval(timer); clearTimeout(maxTimer); });
    await send();
  }));
  app.get('/api/orders/:id', requireAuth, asyncRoute(async (req, res) => res.json(await trackOrder(db, cfg, req.user, req.params.id))));
  app.post('/api/orders/:id/cancel', requireAuth, asyncRoute(async (req, res) => {
    res.json(await cancelOrder(db, cfg, req.user, { order_id: req.params.id, reason: req.body?.reason }));
  }));
  app.post('/api/orders/:id/advance', requireAuth, asyncRoute(async (req, res) => {
    res.json(await advanceOrder(db, cfg, req.user, req.params.id));
  }));

  // ---------------- Genie chat ----------------
  app.post('/api/chat', requireAuth, async (req, res) => {
    const { message, conversation_id, hour } = req.body || {};
    if (!message || !String(message).trim()) {
      res.status(400).json({ error: { code: 'VALIDATION', message: 'message is required' } });
      return;
    }
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    const emit = (event, data) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    try {
      await runAgent({ db, cfg, user: req.user, conversationId: conversation_id, message: String(message), hour: Number.isFinite(Number(hour)) ? Number(hour) : undefined, emit });
      if (!res.writableEnded) res.end();
    } catch (e) {
      console.error('[chat] failed:', e);
      emit('error', { message: e instanceof ToolError ? e.message : 'Genie hit an unexpected error. Please try again.' });
      emit('done', { conversation_id: conversation_id || null, tool_calls: 0, mode: 'error' });
      if (!res.writableEnded) res.end();
    }
  });
  app.get('/api/conversations', requireAuth, asyncRoute(async (req, res) => {
    res.json({ ok: true, conversations: await listConversations(db, req.user.id) });
  }));
  app.get('/api/conversations/:id', requireAuth, asyncRoute(async (req, res) => {
    const data = await conversationMessages(db, req.user.id, req.params.id);
    if (!data) throw new ToolError('CONVERSATION_NOT_FOUND', 'Conversation not found.', { status: 404 });
    res.json({ ok: true, ...data });
  }));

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
