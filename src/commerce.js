import { CITY_CENTRES } from './config.js';
import { parseJson } from './db.js';

export class ToolError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function haversineKm(a, b) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat); const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(user, restaurant, cfg) {
  const km = haversineKm({ lat: user.lat, lng: user.lng }, { lat: restaurant.lat, lng: restaurant.lng });
  return Math.max(cfg.travelBufferMinutes, Math.ceil((km / cfg.travelSpeedKmph) * 60) + cfg.travelBufferMinutes);
}

export function deliveryFeeFor(subtotal, cfg) {
  return subtotal >= cfg.freeDeliveryAbove ? 0 : cfg.deliveryFee;
}

function round2(n) { return Math.round(n * 100) / 100; }

function normaliseDishRow(d) {
  return { ...d, allergens: parseJson(d.allergens, []), jain_friendly: Boolean(d.jain_friendly) };
}

function publicDish(d, user, restaurant, cfg) {
  return {
    id: d.id, restaurant_id: d.restaurant_id, name: d.name, veg_type: d.veg_type,
    jain_friendly: Boolean(d.jain_friendly), spice_level: d.spice_level, allergens: d.allergens,
    price: d.price, prep_minutes: d.prep_minutes, rating: d.rating,
    eta_minutes: d.prep_minutes + travelMinutes(user, restaurant, cfg),
  };
}

function tokensOf(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
}

function matchesQuery(text, queryTokens) {
  if (!queryTokens.length) return true;
  const hay = new Set(tokensOf(text));
  return queryTokens.every((t) => hay.has(t));
}

export function searchRestaurants(db, cfg, user, params = {}) {
  const city = params.city || user?.city || 'Bengaluru';
  const centre = CITY_CENTRES[city];
  if (!centre) throw new ToolError('VALIDATION', `Unknown city: ${city}`);
  const loc = user || { city, ...centre };
  const queryTokens = tokensOf(params.query);
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 30);
  const maxPrice = params.max_price !== undefined ? Number(params.max_price) : Infinity;
  const maxEta = params.max_eta !== undefined ? Number(params.max_eta) : Infinity;
  const maxBudget = params.max_budget !== undefined ? Number(params.max_budget) : Infinity;
  const cuisine = params.cuisine ? String(params.cuisine).toLowerCase() : null;

  let restaurants = db.prepare('SELECT * FROM restaurants WHERE city = ?').all(city);
  if (params.open_now !== false) restaurants = restaurants.filter((r) => r.is_open);
  if (cuisine) restaurants = restaurants.filter((r) => r.cuisine.toLowerCase().includes(cuisine));
  if (params.min_rating !== undefined) restaurants = restaurants.filter((r) => r.rating >= Number(params.min_rating));

  const dishes = db.prepare('SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = ?').all(city).map(normaliseDishRow);
  const results = [];
  for (const r of restaurants) {
    const travel = travelMinutes(loc, r, cfg);
    const matching = [];
    for (const d of dishes.filter((x) => x.restaurant_id === r.id)) {
      if (params.veg_only && d.veg_type !== 'veg') continue;
      if (d.price > maxPrice) continue;
      const eta = d.prep_minutes + travel;
      if (eta > maxEta) continue;
      if (d.price + deliveryFeeFor(d.price, cfg) > maxBudget) continue;
      if (!matchesQuery(`${r.name} ${r.cuisine}`, queryTokens) && !matchesQuery(d.name, queryTokens)) continue;
      matching.push(publicDish(d, loc, r, cfg));
    }
    if (!matching.length) continue;
    matching.sort((a, b) => b.rating - a.rating || a.price - b.price);
    results.push({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      rating: r.rating, open_hours: r.open_hours, is_open: Boolean(r.is_open), price_band: r.price_band,
      eta_minutes: Math.min(...matching.map((d) => d.eta_minutes)),
      delivery_fee: deliveryFeeFor(matching[0].price, cfg),
      matching_dishes: matching.slice(0, 6),
    });
  }
  results.sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes);
  return { ok: true, city, count: results.length, returned: Math.min(results.length, limit), restaurants: results.slice(0, limit) };
}

export function getMenu(db, cfg, user, restaurantId, params = {}) {
  const r = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(String(restaurantId || '').toUpperCase());
  if (!r) throw new ToolError('RESTAURANT_NOT_FOUND', `No restaurant with id ${restaurantId}`, { status: 404 });
  const loc = user || { city: r.city, ...CITY_CENTRES[r.city] };
  const dishes = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY id').all(r.id).map(normaliseDishRow);
  const travel = travelMinutes(loc, r, cfg);
  const maxPrice = params.max_price !== undefined ? Number(params.max_price) : Infinity;
  const maxEta = params.max_eta !== undefined ? Number(params.max_eta) : Infinity;
  const queryTokens = tokensOf(params.query);
  const list = dishes.filter((d) => {
    if (params.veg_only && d.veg_type !== 'veg') return false;
    if (d.price > maxPrice) return false;
    if (d.prep_minutes + travel > maxEta) return false;
    return matchesQuery(d.name, queryTokens);
  }).map((d) => publicDish(d, loc, r, cfg));
  return {
    ok: true,
    restaurant: { id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description, rating: r.rating, open_hours: r.open_hours, is_open: Boolean(r.is_open), price_band: r.price_band, travel_minutes: travel },
    count: list.length, dishes: list,
  };
}

export function roundMoney(n) { return round2(n); }
