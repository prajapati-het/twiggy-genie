import express from 'express';
import path from 'node:path';
import { ROOT } from './config.js';
import { nowIso } from './db.js';
import { bearerToken, tokenForRequest, publicUser, signup, login, createEvalUser, updateProfile, revokeToken } from './auth.js';
import { ToolError, searchRestaurants, getMenu, getActiveCart, addToCart, updateCart, clearCart, viewCart, previewOrder } from './commerce.js';
import { evaluateDish } from './guardrails.js';

function authRequired(db) {
  return (req, res, next) => {
    const token = bearerToken(req);
    const row = token ? tokenForRequest(db, token) : null;
    if (!row) { res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing or invalid bearer token.' } }); return; }
    req.user = publicUser(row);
    req.authToken = token;
    next();
  };
}

function pruneUnsafeCart(db, user) {
  const cart = getActiveCart(db, user.id);
  if (!cart) return [];
  const rows = db.prepare('SELECT d.* FROM cart_items ci JOIN dishes d ON d.id = ci.dish_id WHERE ci.cart_id = ?').all(cart.id);
  const removed = [];
  for (const d of rows) {
    const ev = evaluateDish(user, d);
    if (!ev.allowed) { db.prepare('DELETE FROM cart_items WHERE cart_id=? AND dish_id=?').run(cart.id, d.id); removed.push({ dish_id: d.id, name: d.name, reasons: ev.reasons }); }
  }
  return removed;
}

export function createApp({ db, cfg, staticDir = path.join(ROOT, 'public') }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  const requireAuth = authRequired(db);

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, service: 'twiggy-genie', version: '0.5.0', time: nowIso(), restaurants: db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n, dishes: db.prepare('SELECT COUNT(*) AS n FROM dishes').get().n, users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n });
  });

  app.post('/api/auth/signup', (req, res) => { res.status(201).json(signup(db, req.body || {})); });
  app.post('/api/auth/login', (req, res) => { res.json(login(db, req.body?.email, req.body?.password)); });
  app.post('/api/auth/logout', requireAuth, (req, res) => { revokeToken(db, req.authToken); res.json({ ok: true }); });
  app.post('/api/eval/token', (req, res) => {
    const p = req.body || {};
    if (!p.city) throw new ToolError('VALIDATION', 'city is required');
    const result = createEvalUser(db, { diet: p.diet || 'veg', allergens: p.allergens || [], city: p.city, budget: p.budget ?? p.default_budget ?? 500, address: p.address, lat: p.lat, lng: p.lng }, cfg.tokenTtlDays);
    res.status(201).json({ token: result.token, user_id: result.user.id, user: result.user, profile: result.user });
  });

  app.get('/api/me', requireAuth, (req, res) => res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) }));
  app.get('/api/profile', requireAuth, (req, res) => res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id)) }));
  app.patch('/api/me', requireAuth, (req, res) => { const user = updateProfile(db, req.user.id, req.body || {}); res.json({ user, cart_removed: pruneUnsafeCart(db, user) }); });
  app.patch('/api/profile', requireAuth, (req, res) => { const user = updateProfile(db, req.user.id, req.body || {}); res.json({ user, cart_removed: pruneUnsafeCart(db, user) }); });

  app.get('/api/restaurants', requireAuth, (req, res) => {
    const q = req.query;
    res.json(searchRestaurants(db, cfg, req.user, {
      city: q.city || undefined, query: q.query || q.q || undefined, cuisine: q.cuisine || undefined,
      veg_only: ['1', 'true', 'yes'].includes(String(q.veg_only ?? q.veg ?? '').toLowerCase()),
      max_price: q.max_price !== undefined ? Number(q.max_price) : undefined,
      max_eta: q.max_eta !== undefined ? Number(q.max_eta) : undefined,
      max_budget: q.max_budget !== undefined ? Number(q.max_budget) : undefined,
      min_rating: q.min_rating !== undefined ? Number(q.min_rating) : undefined,
      limit: q.limit !== undefined ? Number(q.limit) : undefined,
    }));
  });
  app.get('/api/restaurants/:id/menu', requireAuth, (req, res) => {
    res.json(getMenu(db, cfg, req.user, req.params.id, {
      query: req.query.query || undefined,
      veg_only: ['1', 'true', 'yes'].includes(String(req.query.veg_only || '').toLowerCase()),
      max_price: req.query.max_price !== undefined ? Number(req.query.max_price) : undefined,
      max_eta: req.query.max_eta !== undefined ? Number(req.query.max_eta) : undefined,
    }));
  });

  app.get('/api/cart', requireAuth, (req, res) => res.json(viewCart(db, cfg, req.user)));
  app.post('/api/cart/items', requireAuth, (req, res) => res.status(201).json(addToCart(db, cfg, req.user, req.body || {})));
  app.patch('/api/cart/items/:dishId', requireAuth, (req, res) => res.json(updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: req.body?.quantity })));
  app.delete('/api/cart/items/:dishId', requireAuth, (req, res) => res.json(updateCart(db, cfg, req.user, { dish_id: req.params.dishId, quantity: 0 })));
  app.delete('/api/cart', requireAuth, (req, res) => res.json(clearCart(db, cfg, req.user)));
  app.post('/api/cart/clear', requireAuth, (req, res) => res.json(clearCart(db, cfg, req.user)));
  app.post('/api/cart/preview', requireAuth, (req, res) => res.json(previewOrder(db, cfg, req.user)));

  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    let status = err.status || 500; let code = err.code || 'INTERNAL_ERROR';
    if (err instanceof ToolError) { status = err.status; code = err.code; }
    else if (err.code === 'VALIDATION') status = 400;
    else if (err.code === 'EMAIL_TAKEN') status = 409;
    else if (err.code === 'INVALID_CREDENTIALS') status = 401;
    else { console.error('[api] unhandled:', err); }
    res.status(status).json({ error: { code, message: err.message || 'Internal server error' } });
  });
  return app;
}
