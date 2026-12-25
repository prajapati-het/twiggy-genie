import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

export async function startServer({ cfg = loadConfig(), dbPath = cfg.databasePath, seed = true, authToken = cfg.databaseAuthToken } = {}) {
  const db = await openDb(dbPath, { seed, authToken });
  const app = createApp({ db, cfg });
  const server = app.listen(cfg.port, '0.0.0.0');
  return { server, app, db, cfg };
}

// pathToFileURL handles Windows drive letters, backslashes and spaces in the repo path.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, cfg, db } = await startServer();
  const port = cfg.port;
  console.log(`Twiggy Genie listening on http://localhost:${port}`);
  console.log(`MCP endpoint: http://localhost:${port}/mcp`);
  console.log(`Agent mode: ${cfg.agent.llmApiKey && cfg.agent.llmModel ? 'LLM with planner fallback' : 'built-in planner (no LLM key)'}`);
  console.log(`Database: ${String(cfg.databasePath).startsWith('libsql:') ? 'hosted libSQL/Turso' : cfg.databasePath}`);
  console.log(`Seed: ${(await db.get('SELECT COUNT(*) AS n FROM restaurants')).n} restaurants · ${(await db.get('SELECT COUNT(*) AS n FROM dishes')).n} dishes`);
  const shutdown = () => {
    server.close(() => { try { db.close(); } catch { /* ignore */ } process.exit(0); });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
