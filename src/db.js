import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './config.js';

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  diet TEXT NOT NULL DEFAULT 'veg' CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens TEXT NOT NULL DEFAULT '[]',
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  default_budget REAL NOT NULL DEFAULT 500,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'session',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tokens_user ON tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  cuisine TEXT NOT NULL,
  description TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  rating REAL NOT NULL,
  open_hours TEXT NOT NULL,
  is_open INTEGER NOT NULL DEFAULT 1,
  price_band INTEGER NOT NULL DEFAULT 2
);

CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
  jain_friendly INTEGER NOT NULL DEFAULT 0,
  spice_level INTEGER NOT NULL DEFAULT 0,
  allergens TEXT NOT NULL DEFAULT '[]',
  price REAL NOT NULL,
  prep_minutes INTEGER NOT NULL,
  rating REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','converted','abandoned')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_cart ON carts(user_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS cart_items (
  cart_id INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL REFERENCES dishes(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  PRIMARY KEY (cart_id, dish_id)
);

CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_hash TEXT NOT NULL,
  restaurant_id TEXT NOT NULL,
  subtotal REAL NOT NULL,
  delivery_fee REAL NOT NULL,
  total REAL NOT NULL,
  over_2000 INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_confirmations_user ON confirmations(user_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id TEXT NOT NULL REFERENCES confirmations(id),
  status TEXT NOT NULL,
  subtotal REAL NOT NULL,
  delivery_fee REAL NOT NULL,
  total REAL NOT NULL,
  address TEXT NOT NULL,
  eta_minutes INTEGER NOT NULL,
  placed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status_history TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price REAL NOT NULL,
  veg_type TEXT NOT NULL,
  jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL,
  allergens TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'New chat',
  state TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id);
`;

function toUrl(databasePath) {
  const value = String(databasePath || '');
  if (value === ':memory:' || value === 'file::memory:') return 'file::memory:';
  if (/^(file:|libsql:|https?:)/.test(value)) return value;
  return `file:${path.resolve(value)}`;
}

class Executor {
  constructor(client) { this.client = client; }
  async execute(sql, args = []) {
    return this.client.execute({ sql, args });
  }
  async get(sql, args = []) {
    const rs = await this.execute(sql, args);
    return rs.rows[0] ? { ...rs.rows[0] } : undefined;
  }
  async all(sql, args = []) {
    const rs = await this.execute(sql, args);
    return rs.rows.map((row) => ({ ...row }));
  }
  async run(sql, args = []) {
    const rs = await this.execute(sql, args);
    return {
      changes: Number(rs.rowsAffected || 0),
      lastInsertRowid: rs.lastInsertRowid !== undefined && rs.lastInsertRowid !== null ? Number(rs.lastInsertRowid) : undefined,
    };
  }
  async exec(sql) { await this.client.executeMultiple(sql); }
  async batch(stmts) { return this.client.batch(stmts); }
}

export class Db extends Executor {
  async transaction(fn) {
    const tx = await this.client.transaction('write');
    try {
      const result = await fn(new Executor(tx));
      await tx.commit();
      return result;
    } catch (e) {
      try { await tx.rollback(); } catch { /* ignore rollback error */ }
      throw e;
    }
  }
  close() { this.client.close(); }
}

/**
 * Works with a local SQLite file on a PC (file:./data/twiggy.db) and with a hosted
 * libSQL/Turso database in a serverless environment (libsql://... + auth token).
 */
export async function openDb(databasePath = path.join(ROOT, 'data', 'twiggy.db'), { seed = true, authToken = '', dataDir = path.join(ROOT, 'data') } = {}) {
  const url = toUrl(databasePath);
  if (url.startsWith('file:') && url !== 'file::memory:') {
    const filePath = url.slice('file:'.length);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
  let client;
  if (url.startsWith('file:')) {
    // Local PC: Node client with the native SQLite binding.
    const { createClient } = await import('@libsql/client');
    client = createClient({ url });
  } else {
    // Vercel/Turso: web client over HTTP; avoids loading the native SQLite binding in a Function.
    const { createClient } = await import('@libsql/client/web');
    client = createClient({ url, ...(authToken ? { authToken } : {}) });
  }
  const db = new Db(client);
  await db.exec(SCHEMA);
  if (seed) await seedDatabase(db, dataDir);
  return db;
}

export async function seedDatabase(db, dataDir = path.join(ROOT, 'data')) {
  const existing = (await db.get('SELECT COUNT(*) AS n FROM restaurants')).n;
  if (existing > 0) return { seeded: false, restaurants: existing };
  const restaurants = JSON.parse(fs.readFileSync(path.join(dataDir, 'restaurants.json'), 'utf8'));
  const dishes = JSON.parse(fs.readFileSync(path.join(dataDir, 'dishes.json'), 'utf8'));
  const restaurantSql = `
    INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
  `;
  const dishSql = `
    INSERT INTO dishes (id,restaurant_id,name,veg_type,jain_friendly,spice_level,allergens,price,prep_minutes,rating)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `;
  const statements = [
    ...restaurants.map((r) => ({ sql: restaurantSql, args: [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band] })),
    ...dishes.map((d) => ({ sql: dishSql, args: [d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level, JSON.stringify(d.allergens || []), d.price, d.prep_minutes, d.rating] })),
  ];
  // Batch inside one transaction: fast locally and only a handful of round trips to Turso.
  await db.transaction(async (tx) => {
    for (let i = 0; i < statements.length; i += 500) await tx.batch(statements.slice(i, i + 500));
  });
  return { seeded: true, restaurants: restaurants.length, dishes: dishes.length };
}

export function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export const nowIso = () => new Date().toISOString();
