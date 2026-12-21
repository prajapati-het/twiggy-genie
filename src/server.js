import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

export function startServer({ cfg = loadConfig(), dbPath = cfg.databasePath, seed = true } = {}) {
  const db = openDb(dbPath, { seed });
  const app = createApp({ db, cfg });
  const server = app.listen(cfg.port, '0.0.0.0');
  return { server, app, db, cfg };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { server, cfg, db } = startServer();
  const port = cfg.port;
  console.log(`Twiggy Genie listening on http://localhost:${port}`);
  console.log(`MCP endpoint: http://localhost:${port}/mcp`);
  console.log(`Agent mode: ${cfg.agent.llmApiKey && cfg.agent.llmModel ? 'LLM with planner fallback' : 'built-in planner (no LLM key)'}`);
  console.log(`SQLite: ${cfg.databasePath} · ${db.prepare('SELECT COUNT(*) AS n FROM restaurants').get().n} restaurants · ${db.prepare('SELECT COUNT(*) AS n FROM dishes').get().n} dishes`);
  const shutdown = () => {
    server.close(() => { try { db.close(); } catch { /* ignore */ } process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
