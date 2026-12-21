import express from 'express';
import path from 'node:path';
import { ROOT } from './config.js';
import { nowIso } from './db.js';
import { ToolError, searchRestaurants, getMenu } from './commerce.js';

export function createApp({ db, cfg, staticDir = path.join(ROOT, 'public') }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (req, res) => {
    res.json({
      ok: true, service: 'twiggy-genie', version: '0.2.0', time: nowIso(),
      restaurants: db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n,
      dishes: db.prepare('SELECT COUNT(*) AS n FROM dishes').get().n,
    });
  });

  app.get('/api/restaurants', (req, res) => {
    const q = req.query;
    res.json(searchRestaurants(db, cfg, null, {
      city: q.city || undefined, query: q.query || q.q || undefined, cuisine: q.cuisine || undefined,
      veg_only: ['1', 'true', 'yes'].includes(String(q.veg_only ?? q.veg ?? '').toLowerCase()),
      max_price: q.max_price !== undefined ? Number(q.max_price) : undefined,
      max_eta: q.max_eta !== undefined ? Number(q.max_eta) : undefined,
      max_budget: q.max_budget !== undefined ? Number(q.max_budget) : undefined,
      min_rating: q.min_rating !== undefined ? Number(q.min_rating) : undefined,
      limit: q.limit !== undefined ? Number(q.limit) : undefined,
    }));
  });
  app.get('/api/restaurants/:id/menu', (req, res) => {
    res.json(getMenu(db, cfg, null, req.params.id, {
      query: req.query.query || undefined,
      veg_only: ['1', 'true', 'yes'].includes(String(req.query.veg_only || '').toLowerCase()),
      max_price: req.query.max_price !== undefined ? Number(req.query.max_price) : undefined,
      max_eta: req.query.max_eta !== undefined ? Number(req.query.max_eta) : undefined,
    }));
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) { next(err); return; }
    const status = err instanceof ToolError ? err.status : 500;
    const code = err.code || 'INTERNAL_ERROR';
    if (!(err instanceof ToolError)) console.error('[api] unhandled:', err);
    res.status(status).json({ error: { code, message: err.message || 'Internal server error' } });
  });
  return app;
}
