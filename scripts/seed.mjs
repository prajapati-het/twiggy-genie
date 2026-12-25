#!/usr/bin/env node
/**
 * Seed the configured database.
 * Local:  npm run db:seed
 * Turso:  TURSO_DATABASE_URL=libsql://... TURSO_AUTH_TOKEN=... npm run db:seed
 */
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';

const cfg = loadConfig();
const db = await openDb(cfg.databasePath, { seed: true, authToken: cfg.databaseAuthToken });
const restaurants = (await db.get('SELECT COUNT(*) AS n FROM restaurants')).n;
const dishes = (await db.get('SELECT COUNT(*) AS n FROM dishes')).n;
console.log(`Seeded database: ${restaurants} restaurants, ${dishes} dishes (${String(cfg.databasePath).startsWith('libsql:') ? 'hosted libSQL/Turso' : cfg.databasePath})`);
db.close();
