import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';

// One app + one libSQL client per warm Vercel Function instance.
let appPromise = null;

async function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const cfg = loadConfig();
      if (!process.env.TURSO_DATABASE_URL) {
        const err = new Error('TURSO_DATABASE_URL is not set. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Vercel Project Settings -> Environment Variables, then redeploy.');
        err.code = 'DATABASE_NOT_CONFIGURED';
        throw err;
      }
      const db = await openDb(cfg.databasePath, { authToken: cfg.databaseAuthToken });
      return createApp({ db, cfg });
    })();
  }
  return appPromise;
}

export default async function handler(req, res) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (e) {
    console.error('[vercel] handler failed:', e);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ error: { code: e.code || 'INTERNAL_ERROR', message: e.message || 'Server error' } }));
  }
}
