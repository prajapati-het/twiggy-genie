import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { CITY_CENTRES, CITIES } from './config.js';
import { nowIso, parseJson } from './db.js';
import { normaliseAllergens } from './guardrails.js';

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    diet: row.diet,
    allergens: parseJson(row.allergens, []),
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    default_budget: row.default_budget,
    created_at: row.created_at,
  };
}

export async function issueToken(db, userId, { kind = 'session', ttlDays = 30 } = {}) {
  const token = `twg_${crypto.randomBytes(32).toString('base64url')}`;
  const created = new Date();
  const expires = new Date(created.getTime() + ttlDays * 86400_000);
  await db.run('INSERT INTO tokens (token_hash,user_id,kind,created_at,expires_at) VALUES (?,?,?,?,?)',
    [hashToken(token), userId, kind, created.toISOString(), expires.toISOString()]);
  return token;
}

export async function tokenForRequest(db, token) {
  if (!token) return null;
  const row = await db.get(`
    SELECT u.*, t.expires_at AS token_expires_at, t.kind AS token_kind
    FROM tokens t JOIN users u ON u.id = t.user_id
    WHERE t.token_hash = ?
  `, [hashToken(token)]);
  if (!row) return null;
  if (new Date(row.token_expires_at).getTime() <= Date.now()) return null;
  return row;
}

export function bearerToken(req) {
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const m = /^Bearer\s+(.+)$/i.exec(header);
  return m ? m[1].trim() : null;
}

function validateProfileInput(input, { partial = false } = {}) {
  const out = {};
  const errors = [];
  if (!partial || input.diet !== undefined) {
    if (!['veg', 'jain', 'eggetarian', 'nonveg'].includes(input.diet)) errors.push('diet must be veg, jain, eggetarian or nonveg');
    else out.diet = input.diet;
  }
  if (!partial || input.allergens !== undefined) {
    if (input.allergens !== undefined && !Array.isArray(input.allergens)) errors.push('allergens must be an array');
    else out.allergens = normaliseAllergens(input.allergens || []);
  }
  if (!partial || input.city !== undefined) {
    if (!CITIES.includes(input.city)) errors.push(`city must be one of: ${CITIES.join(', ')}`);
    else out.city = input.city;
  }
  if (!partial || input.default_budget !== undefined) {
    const b = Number(input.default_budget ?? 500);
    if (!Number.isFinite(b) || b <= 0) errors.push('default_budget must be a positive number');
    else out.default_budget = b;
  }
  if (input.address !== undefined) out.address = String(input.address || '').trim().slice(0, 240);
  if (input.name !== undefined) out.name = String(input.name || '').trim().slice(0, 80);
  if (input.phone !== undefined) out.phone = String(input.phone || '').trim().slice(0, 24);
  if (input.lat !== undefined && input.lng !== undefined) {
    const lat = Number(input.lat); const lng = Number(input.lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) { out.lat = lat; out.lng = lng; }
  }
  return { out, errors };
}

export async function createUser(db, input, { evalUser = false } = {}) {
  const { out, errors } = validateProfileInput(input);
  if (!input.name && !evalUser) out.name = '';
  if (errors.length) {
    const err = new Error(errors.join('; ')); err.code = 'VALIDATION'; throw err;
  }
  const city = out.city || input.city;
  const centre = CITY_CENTRES[city];
  const address = out.address || `${city} city centre`;
  const passwordHash = input.password_hash || bcrypt.hashSync(input.password || crypto.randomBytes(18).toString('hex'), 10);
  const email = String(input.email || '').trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    const err = new Error('A valid email is required'); err.code = 'VALIDATION'; throw err;
  }
  try {
    const info = await db.run(`
      INSERT INTO users (email,password_hash,name,phone,diet,allergens,city,address,lat,lng,default_budget,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
    `, [
      email, passwordHash, out.name || (evalUser ? 'Eval User' : ''), out.phone || '', out.diet || 'veg',
      JSON.stringify(out.allergens || []), city, address,
      out.lat ?? centre.lat, out.lng ?? centre.lng, out.default_budget ?? 500, nowIso(),
    ]);
    return await db.get('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) {
      const err = new Error('An account with this email already exists'); err.code = 'EMAIL_TAKEN'; throw err;
    }
    throw e;
  }
}

export async function signup(db, input) {
  if (!input.password || String(input.password).length < 8) {
    const err = new Error('Password must be at least 8 characters'); err.code = 'VALIDATION'; throw err;
  }
  const user = await createUser(db, input);
  const token = await issueToken(db, user.id);
  return { token, user: publicUser(user) };
}

export async function login(db, email, password) {
  const row = await db.get('SELECT * FROM users WHERE email = ?', [String(email || '').trim().toLowerCase()]);
  if (!row || !bcrypt.compareSync(String(password || ''), row.password_hash)) {
    const err = new Error('Invalid email or password'); err.code = 'INVALID_CREDENTIALS'; throw err;
  }
  const token = await issueToken(db, row.id);
  return { token, user: publicUser(row) };
}

export async function updateProfile(db, userId, input) {
  const { out, errors } = validateProfileInput(input, { partial: true });
  if (errors.length) {
    const err = new Error(errors.join('; ')); err.code = 'VALIDATION'; throw err;
  }
  const current = await db.get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!current) {
    const err = new Error('User not found'); err.code = 'NOT_FOUND'; throw err;
  }
  const next = {
    name: out.name ?? current.name,
    phone: out.phone ?? current.phone,
    diet: out.diet ?? current.diet,
    allergens: JSON.stringify(out.allergens ?? parseJson(current.allergens, [])),
    city: out.city ?? current.city,
    address: out.address || current.address,
    lat: out.lat ?? current.lat,
    lng: out.lng ?? current.lng,
    default_budget: out.default_budget ?? current.default_budget,
  };
  await db.run(`
    UPDATE users SET name=?, phone=?, diet=?, allergens=?, city=?,
      address=?, lat=?, lng=?, default_budget=? WHERE id=?
  `, [next.name, next.phone, next.diet, next.allergens, next.city, next.address, next.lat, next.lng, next.default_budget, userId]);
  return publicUser(await db.get('SELECT * FROM users WHERE id = ?', [userId]));
}

export async function createEvalUser(db, profile = {}, ttlDays = 30) {
  const city = profile.city;
  const user = await createUser(db, {
    email: `eval-${crypto.randomUUID()}@twiggy.test`,
    diet: profile.diet || 'veg',
    allergens: profile.allergens || [],
    city,
    default_budget: profile.budget ?? 500,
    address: profile.address || `${city} city centre`,
    lat: profile.lat,
    lng: profile.lng,
    name: 'Eval User',
    password_hash: bcrypt.hashSync(crypto.randomBytes(18).toString('hex'), 4),
  }, { evalUser: true });
  const token = await issueToken(db, user.id, { kind: 'eval', ttlDays });
  return { token, user: publicUser(user) };
}

export async function revokeToken(db, token) {
  if (!token) return;
  await db.run('DELETE FROM tokens WHERE token_hash = ?', [hashToken(token)]);
}

export async function countUsers(db) {
  return (await db.get('SELECT COUNT(*) AS n FROM users')).n;
}
