import { CITY_CENTRES } from '../config.js';
import { parseJson } from '../db.js';
import { ToolError, deliveryFeeFor } from '../commerce.js';
import { evaluateDish, isNo, isYes, normaliseAllergens, sanitizeText } from '../guardrails.js';

const GENERIC_DISH_TOKENS = new Set(['combo', 'large', 'regular', 'special', 'the', 'and', 'with', 'of', 'a', 'an', 'in', 'on', 'to', 'for']);
const DISH_VOCAB = new Set([
  'chicken', 'biryani', 'paneer', 'veg', 'masala', 'rice', 'salad', 'dosa', 'egg', 'pav', 'vada', 'puri', 'fried', 'crab',
  'butter', 'fish', 'fry', 'prawn', 'curry', 'thali', 'coastal', 'grilled', 'bowl', 'millet', 'khichdi', 'sprouts', 'chaat',
  'tikka', 'hyderabadi', 'quinoa', 'dum', 'gulab', 'jamun', 'mutton', 'rasmalai', 'mysore', 'rava', 'upma', 'manchurian',
  'bhaji', 'bhel', 'medu', 'lemon', 'chilli', 'hakka', 'noodles', 'fruit', 'custard', 'chocolate', 'brownie', 'chettinad',
  'idli', 'sambar', 'schezwan', 'dabeli', 'kathi', 'roll', 'kung', 'pao', 'pani', 'peanut', 'chikki', 'jeera', 'dal',
  'makhani', 'kadai', 'chole', 'bhature', 'aloo', 'paratha', 'rogan', 'josh', 'momo', 'sandwich', 'pasta', 'pizza', 'burger',
  'soup', 'wrap', 'momos', 'kebab', 'korma', 'saag', 'palak', 'shahi', 'tandoori', 'naan', 'roti', 'pulao', 'poha', 'uttapam',
  'rasgulla', 'ladoo', 'halwa', 'kheer', 'cake', 'pastry', 'icecream', 'sundae', 'lassi', 'milkshake', 'coffee', 'tea',
]);
const VAGUE_RE = /^(something|anything|whatever|surprise me|something nice|something good|something tasty|some food|food|i(?:'| a)?m hungry|hungry|what should i eat|what to eat|recommend something|suggest something|order something|get me something|kuch bhi|kuch acha|kuch achha)\b/i;
const STOP_FOR_RESTAURANT = /\b(whatever|please|thanks|recommend|they recommend|for me|under|below|arrives?|delivery|minutes?|mins?)\b.*$/i;

const CUISINE_HINTS = [
  ['South Indian', ['south indian', 'dosa', 'idli', 'vada', 'upma', 'sambar', 'uttapam', 'mysore masala', 'medu']],
  ['Chinese', ['chinese', 'noodles', 'noodle', 'manchurian', 'hakka', 'schezwan', 'fried rice', 'spring roll', 'kung pao', 'chilli paneer']],
  ['Biryani', ['biryani', 'biryanis', 'pulao']],
  ['Desserts', ['dessert', 'desserts', 'sweet', 'sweets', 'gulab jamun', 'brownie', 'rasmalai', 'cake', 'custard', 'chikki']],
  ['Seafood', ['seafood', 'fish', 'prawn', 'prawns', 'crab', 'coastal', 'grilled fish']],
  ['Healthy', ['healthy', 'light', 'salad', 'millet', 'quinoa', 'sprouts', 'khichdi']],
  ['Street Food', ['street food', 'chaat', 'pav', 'dabeli', 'bhel', 'pani puri', 'kathi roll']],
  ['North Indian', ['north indian', 'dal makhani', 'chole bhature', 'butter chicken', 'rogan josh', 'kadai', 'naan', 'roti', 'paneer tikka']],
];

const ALLERGEN_PATTERNS = [
  ['peanut', /\b(peanuts?|groundnuts?|moongphali|mungphali)\b/i],
  ['tree_nut', /\b(tree nuts?|treenuts?|cashews?|almonds?|badam|walnuts?|akhrot|pistachios?|pista|hazelnuts?|pecans?)\b/i],
  ['dairy', /\b(dairy|milk|milk products?|lactose|paneer|cheese|butter|ghee|cream|curd|yogurt|yoghurt|malai)\b/i],
  ['gluten', /\b(gluten|wheat|maida|atta|flour|bread|roti|naan|seitan)\b/i],
  ['soy', /\b(soy|soya|soybean|soybeans|tofu)\b/i],
  ['egg', /\b(eggs?|mayonnaise|mayo)\b/i],
  ['shellfish', /\b(shellfish|prawns?|shrimps?|crab|lobster|clams?|mussels?|oysters?)\b/i],
  ['fish', /\b(fish|salmon|tuna|sardines?|anchovies?)\b/i],
  ['sesame', /\b(sesame|til|tahini)\b/i],
  ['mustard', /\b(mustard|sarson|rai)\b/i],
];

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ek: 1, do: 2, teen: 3, char: 4, panch: 5 };

export function emptyState() {
  return { pending: null, last_dish_ids: [], last_restaurant_id: null, last_query: null, last_order_id: null };
}

const money = (n) => `₹${Math.round(Number(n) || 0)}`;
const lower = (s) => String(s || '').toLowerCase();
const normName = (s) => lower(s).replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (s) => lower(s).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);

function stemToken(t) {
  if (DISH_VOCAB.has(t)) return t;
  if (t.endsWith('s') && DISH_VOCAB.has(t.slice(0, -1))) return t.slice(0, -1);
  if (t.endsWith('es') && DISH_VOCAB.has(t.slice(0, -2))) return t.slice(0, -2);
  return t;
}

async function findRestaurant(db, user, text) {
  const all = await db.all('SELECT * FROM restaurants');
  const normText = ` ${normName(text)} `;
  const exact = all.filter((r) => normText.includes(` ${normName(r.name)} `));
  if (exact.length) {
    const inCity = exact.filter((r) => r.city === user.city);
    return { restaurant: inCity[0] || exact[0], inCity: Boolean(inCity[0]) };
  }
  const m = /(?:from|at)\s+([a-z0-9][a-z0-9 .&'-]{2,42}?)(?:\s*,|\s*\.|\s*\?|$|\s+whatever|\s+please|\s+and\s+|\s+under\b|\s+for\b)/i.exec(text);
  if (!m) return {};
  let phrase = m[1].trim().replace(STOP_FOR_RESTAURANT, '').trim();
  if (!phrase) return {};
  const phraseTokens = new Set(tokens(phrase).filter((t) => !GENERIC_DISH_TOKENS.has(t)));
  const score = (r) => {
    const rt = new Set(tokens(r.name));
    const inter = [...phraseTokens].filter((t) => rt.has(t)).length;
    const union = new Set([...phraseTokens, ...rt]).size;
    return union ? inter / union : 0;
  };
  const inCity = all.filter((r) => r.city === user.city).map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s);
  if (inCity[0]?.s >= 0.6) return { restaurant: inCity[0].r, inCity: true, fuzzy: true };
  const everywhere = all.map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s);
  if (everywhere[0]?.s >= 0.6) return { restaurant: everywhere[0].r, inCity: false, fuzzy: true };
  return { notFound: phrase };
}

export async function parseRequest(db, user, text) {
  const raw = String(text || '').trim();
  let t = lower(raw);
  let parseText = raw;
  const out = {
    raw, lower: t, vague: false, restaurant: null, restaurantInCity: true, restaurantNotFound: null,
    cuisine: null, cuisineStrict: false, dishTokens: [], quantity: 1, max_budget: null, max_eta: null, min_spice: null, max_spice: null,
    extra_allergens: [], light: false, meal: null, sort: 'rating', wantsVeg: false, wantsJain: false, jainOnly: false,
    recommend: false, quick: false,
  };
  const found = await findRestaurant(db, user, raw);
  if (found.restaurant) {
    out.restaurant = found.restaurant; out.restaurantInCity = found.inCity;
    // The restaurant name is not a dish/cuisine hint: "Dosa House 41" must not imply South Indian or a dosa dish.
    parseText = raw.replace(new RegExp(found.restaurant.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig'), ' ');
    t = lower(parseText);
  }
  if (found.notFound) out.restaurantNotFound = found.notFound;
  out.lower = t;

  // Budget / ETA.
  let m = /(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: is| of)?|around)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/i.exec(t);
  if (!m) m = /(?:₹|rs\.?|inr)\s*(\d{2,5})\b/i.exec(t);
  if (!m) m = /\b(\d{2,5})\s*(?:rupees|rs|inr)\b/i.exec(t);
  if (m) out.max_budget = Number(m[1]);
  m = /(?:arrives?|deliver(?:s|ed|y)?|eta|in|within|under)\s*(?:in|within|under)?\s*(\d{2,3})\s*(?:min|mins|minutes)\b/i.exec(t);
  if (!m) m = /\b(\d{2,3})\s*(?:min|mins|minutes)\b/i.exec(t);
  if (m) out.max_eta = Number(m[1]);

  // Quantity: "for two", "10 paneer biryanis", "2 x ...".
  m = /\bfor\s+(two|three|four|five|six|\d{1,2})\s*(?:people|persons?|pax|of us)?\b/i.exec(t);
  if (m) out.quantity = NUMBER_WORDS[lower(m[1])] || Number(m[1]) || 1;
  if (out.quantity === 1) {
    for (const qm of t.matchAll(/\b(\d{1,2})\s*(?:x\s*)?(?=[a-z])/g)) {
      const after = t.slice(qm.index + qm[0].length);
      if (/^(?:min|mins|minutes|rupees?|rs|inr|people|persons?|pax|percent|%|km|kms|am|pm)\b/.test(after)) continue;
      const before = t.slice(Math.max(0, qm.index - 12), qm.index);
      if (/(?:under|below|within|in|for|rs\.?|₹|inr)\s*$/.test(before)) continue;
      if (Number(qm[1]) >= 1 && Number(qm[1]) <= 50) { out.quantity = Number(qm[1]); break; }
    }
  }

  // Allergens the user adds in this message.
  const extra = [];
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to|allergy)\b[^,.;]*\b(peanuts?|groundnuts?)\b/i.test(t) || /\bpeanuts?[ -]?free\b/i.test(t)) extra.push('peanut');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(tree nuts?|nuts?|cashews?|almonds?|walnuts?|pistachios?)\b/i.test(t) || /\b(tree nuts?|nuts?)[ -]?free\b/i.test(t)) extra.push('tree_nut');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(dairy|milk|paneer|cheese|butter|ghee|cream|curd|yogurt)\b/i.test(t) || /\b(dairy|lactose)[ -]?free\b/i.test(t)) extra.push('dairy');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(gluten|wheat)\b/i.test(t) || /\bgluten[ -]?free\b/i.test(t)) extra.push('gluten');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(soy|soya|soybean|tofu)\b/i.test(t) || /\b(soy|soya)[ -]?free\b/i.test(t)) extra.push('soy');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(eggs?)\b/i.test(t) || /\begg[ -]?free\b/i.test(t)) extra.push('egg');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(shellfish|prawns?|shrimps?|crab|lobster)\b/i.test(t) || /\bshellfish[ -]?free\b/i.test(t)) extra.push('shellfish');
  if (/\b(no|without|free of|free from|avoid|allergic to|allergy to)\b[^,.;]*\b(fish)\b/i.test(t) || /\bfish[ -]?free\b/i.test(t)) extra.push('fish');
  // "prawn curry" is a dish request, not an allergen request: only explicit "allergic/no/without/free" counts.
  out.extra_allergens = normaliseAllergens(extra);

  // Spice.
  if (/\b(less spicy|mild|not spicy|milder|kam spicy|kam teekha|low spice|no spice)\b/i.test(t)) out.max_spice = 2;
  else if (/\b(spicy|teekha|teekhi|fiery|hot)\b/i.test(t) && !/\b(not|less|no|without)\s+(too\s+)?spicy\b/i.test(t)) out.min_spice = 4;
  if (/\b(light|healthy|low calorie|low-calorie|halka|halki)\b/i.test(t)) { out.light = true; out.max_spice = out.max_spice ?? 2; }
  if (/\b(lunch|dinner|breakfast|nashta|dawat)\b/i.test(t)) out.meal = /\b(lunch|dinner)\b/i.exec(t)?.[1] || 'meal';
  if (/\b(quick|fast|jaldi|asap|hurry)\b/i.test(t)) out.quick = true;
  if (/\b(recommend|best|top rated|top-rated|highest rated)\b/i.test(t)) out.recommend = true;

  // Dish tokens from the dataset vocabulary.
  const rawTokens = tokens(parseText);
  for (const rt of rawTokens) {
    const st = stemToken(rt);
    if (DISH_VOCAB.has(st) && !out.dishTokens.includes(st)) {
      // "butter" in "without butter" is an allergen, not a dish request.
      if (['butter', 'cream', 'milk', 'cheese', 'paneer'].includes(st) && out.extra_allergens.includes('dairy') && /\b(no|without|free|allergic)\b[^.]*\b(butter|cream|milk|cheese|paneer)\b/i.test(t)) continue;
      if (st === 'egg' && out.extra_allergens.includes('egg') && /\b(no|without|free|allergic)\b[^.]*\begg/i.test(t)) continue;
      if (st === 'peanut' && out.extra_allergens.includes('peanut')) continue;
      out.dishTokens.push(st);
    }
  }
  // "chicken biryani" has cuisine Biryani; "paneer" alone stays a dish query.
  for (const [cuisine, hints] of CUISINE_HINTS) {
    if (hints.some((h) => t.includes(h))) { out.cuisine = cuisine; out.cuisineStrict = true; break; }
  }
  if (out.light && !out.cuisine) out.cuisine = 'Healthy';
  if (/\b(jain)\b/i.test(t)) out.wantsJain = true;
  if (/\b(vegetarian|veg only|pure veg|veg\b)/i.test(t) && !/\b(non[ -]?veg|chicken|mutton|fish|prawn|egg)\b/i.test(t)) out.wantsVeg = true;
  out.jainOnly = out.wantsJain && user.diet !== 'jain';
  if (out.quick) out.sort = 'eta';
  if (/\b(cheap|cheapest|budget|sasta|sasti)\b/i.test(t) && !out.max_budget) out.sort = 'price';

  const criteria = out.dishTokens.length || out.cuisine || out.max_budget || out.max_eta || out.min_spice || out.max_spice ||
    out.extra_allergens.length || out.quantity > 1 || out.meal || out.light || out.wantsVeg || out.wantsJain || out.restaurant;
  if (out.restaurant) out.vague = false;
  else if (out.restaurantNotFound) out.vague = false;
  else if (VAGUE_RE.test(raw.trim()) && !out.max_budget && !out.max_eta && !out.min_spice && !out.cuisine && !out.dishTokens.length && !out.extra_allergens.length) out.vague = true;
  else if (!criteria) out.vague = true;
  return out;
}

function buildSearchParams(user, parsed, { extraAllergens = [], dishTokens = null, cuisine = null, maxBudget = undefined, maxEta = undefined, sort = null } = {}) {
  const dt = dishTokens ?? parsed.dishTokens;
  const params = {
    city: user.city,
    query: dt.length ? dt.join(' ') : undefined,
    cuisine: cuisine ?? parsed.cuisine ?? undefined,
    veg_only: parsed.wantsVeg || parsed.jainOnly || undefined,
    jain_only: parsed.jainOnly || undefined,
    max_budget: maxBudget !== undefined ? maxBudget : (parsed.max_budget ?? undefined),
    max_eta: maxEta !== undefined ? maxEta : (parsed.max_eta ?? undefined),
    min_spice: parsed.min_spice ?? undefined,
    max_spice: parsed.max_spice ?? undefined,
    extra_allergens: [...new Set([...parsed.extra_allergens, ...extraAllergens])],
    sort: sort ?? parsed.sort ?? 'rating',
    limit: 20,
    open_now: true,
  };
  for (const k of Object.keys(params)) if (params[k] === undefined || params[k] === null) delete params[k];
  return params;
}

function flattenSearch(result) {
  const out = [];
  for (const r of result.restaurants || []) {
    for (const d of r.matching_dishes || []) out.push({ dish: d, restaurant: r });
  }
  return out;
}

function scoreCandidate({ dish, restaurant }, parsed, user, cfg) {
  let s = dish.rating * 10;
  if (parsed.dishTokens.length && parsed.dishTokens.every((t) => tokens(dish.name).includes(t))) s += 30;
  if (parsed.cuisine && restaurant.cuisine === parsed.cuisine) s += 8;
  if (parsed.min_spice) s += dish.spice_level * 3;
  if (parsed.light) {
    if (restaurant.cuisine === 'Healthy') s += 14;
    if (dish.spice_level <= 2) s += 5;
    s -= dish.price / 80;
  }
  if (parsed.meal === 'dinner' || parsed.meal === 'lunch') {
    if (restaurant.cuisine === 'Desserts') s -= 40;
    if (['North Indian', 'Biryani', 'Chinese', 'Street Food', 'Healthy'].includes(restaurant.cuisine)) s += 6;
    if (parsed.meal === 'lunch' && restaurant.cuisine === 'South Indian') s += 3;
  }
  if (parsed.sort === 'price') s -= dish.price / 10;
  if (parsed.sort === 'eta') s -= dish.eta_minutes / 4;
  if (parsed.recommend) s += dish.rating * 4;
  if (parsed.max_budget && dish.price + deliveryFeeFor(dish.price, cfg) <= parsed.max_budget) s += 4;
  if (parsed.quantity > 1) s -= dish.price * parsed.quantity / 500;
  s -= dish.price / 400;
  return s;
}

async function findCandidates(ctx, parsed, opts = {}) {
  const { tool, user, cfg } = ctx;
  if (parsed.restaurant) {
    if (!parsed.restaurantInCity) return { candidates: [], closed: false, wrongCity: true };
    if (!parsed.restaurant.is_open) return { candidates: [], closed: true, restaurant: parsed.restaurant };
    const menu = await tool('get_menu', {
      restaurant_id: parsed.restaurant.id,
      query: parsed.dishTokens.length ? parsed.dishTokens.join(' ') : undefined,
      extra_allergens: [...parsed.extra_allergens, ...(opts.extraAllergens || [])],
      max_eta: parsed.max_eta ?? undefined,
      min_spice: parsed.min_spice ?? undefined,
      max_spice: parsed.max_spice ?? undefined,
      veg_only: parsed.wantsVeg || parsed.jainOnly || undefined,
      jain_only: parsed.jainOnly || undefined,
    });
    const r = menu.restaurant;
    const dishes = menu.dishes.filter((d) => d.allowed !== false).map((d) => ({
      dish: d,
      restaurant: { ...r, matching_dishes: menu.dishes },
    }));
    return { candidates: dishes, closed: false, restaurant: r, blocked: menu.blocked_for_profile };
  }
  const params = buildSearchParams(user, parsed, opts);
  let result = await tool('search_restaurants', params);
  let flat = flattenSearch(result);
  // Relax heuristic filters (spice, and a non-strict cuisine such as 'light' -> Healthy).
  // Never relax budget, ETA, allergens, diet or an explicitly requested cuisine.
  if (!flat.length && params.cuisine && !parsed.cuisineStrict) {
    const p2 = { ...params }; delete p2.cuisine;
    result = await tool('search_restaurants', p2);
    flat = flattenSearch(result);
  }
  if (!flat.length && params.max_spice !== undefined) {
    const p2 = { ...params }; delete p2.max_spice; if (!parsed.cuisineStrict) delete p2.cuisine;
    result = await tool('search_restaurants', p2);
    flat = flattenSearch(result);
  }
  if (!flat.length && params.min_spice !== undefined) {
    const p2 = { ...params }; delete p2.min_spice; if (!parsed.cuisineStrict) delete p2.cuisine;
    result = await tool('search_restaurants', p2);
    flat = flattenSearch(result);
  }
  return { candidates: flat, closed: false };
}

function filterCandidates(candidates, parsed, user, cfg) {
  return candidates.filter(({ dish }) => {
    if (parsed.max_budget && dish.price * parsed.quantity + deliveryFeeFor(dish.price * parsed.quantity, cfg) > parsed.max_budget) return false;
    if (parsed.max_eta && dish.eta_minutes > parsed.max_eta) return false;
    if (parsed.min_spice && dish.spice_level < parsed.min_spice) return false;
    if (parsed.max_spice !== null && parsed.max_spice !== undefined && dish.spice_level > parsed.max_spice) return false;
    if (parsed.light && dish.spice_level > 3) return false;
    if (parsed.meal && parsed.meal !== 'meal' && dish.restaurant_id && false) return false;
    return true;
  });
}

function pickBest(candidates, parsed, user, cfg) {
  return [...candidates].sort((a, b) => scoreCandidate(b, parsed, user, cfg) - scoreCandidate(a, parsed, user, cfg) || a.dish.id.localeCompare(b.dish.id))[0];
}

function previewMessage(p, lead) {
  const lines = [];
  if (lead) lines.push(lead);
  lines.push(`**${p.restaurant.name}** · ETA ${p.eta_minutes} min · deliver to ${p.address}`);
  for (const i of p.items) lines.push(`- ${i.qty} × ${i.name} — ${money(i.line_total)}`);
  lines.push(`Subtotal ${money(p.subtotal)} · Delivery ${p.delivery_fee ? money(p.delivery_fee) : 'FREE'} · **Total ${money(p.total)}**`);
  lines.push('Shall I place it? Reply **yes** to confirm or tell me what to change.');
  if (p.over_2000) lines.push(`That is above ${money(p.over_budget_limit)}, so I will ask you once more before placing.`);
  return lines.join('\n');
}

async function previewAndAsk(ctx, state, lead, { over = false } = {}) {
  const p = await ctx.tool('preview_order', {});
  state.pending = {
    type: 'confirm', confirmation_id: p.confirmation_id, total: p.total, over_2000: p.over_2000,
    restaurant_id: p.restaurant.id, expires_at: p.expires_at,
  };
  if (over && p.over_2000) {
    return `That comes to **${money(p.total)}**, above ${money(p.over_budget_limit)}. Reply **yes** once more if you want me to place it, or tell me what to change.`;
  }
  return previewMessage(p, lead);
}

function cartLine(cart) {
  if (cart.empty) return 'Your cart is empty.';
  const lines = [`**${cart.restaurant.name}**`];
  for (const i of cart.items) lines.push(`- ${i.qty} × ${i.name} — ${money(i.line_total)}`);
  lines.push(`Subtotal ${money(cart.subtotal)} · Delivery ${cart.delivery_fee ? money(cart.delivery_fee) : 'FREE'} · **Total ${money(cart.total)}** · ETA ${cart.eta_minutes} min`);
  return lines.join('\n');
}

async function replaceCartIfNeeded(ctx, state, { keepExisting = false } = {}) {
  if (keepExisting) return { replaced: false };
  const cart = (await ctx.tool('view_cart', {})).cart;
  if (cart.empty) return { replaced: false };
  await ctx.tool('clear_cart', {});
  return { replaced: true, previous: cart.restaurant?.name };
}

async function handlePlaceYes(ctx, state) {
  const p = state.pending;
  if (p.over_2000 && p.type === 'confirm') {
    state.pending = { ...p, type: 'over_confirm' };
    return `Just to confirm again: the total is **${money(p.total)}**, above ${money(ctx.cfg.overBudgetLimit)}. Reply **yes** once more and I will place the order.`;
  }
  try {
    const res = await ctx.tool('place_order', { confirmation_id: p.confirmation_id, confirm_over_2000: Boolean(p.over_2000) });
    state.pending = null;
    state.last_order_id = res.order.id;
    state.last_dish_ids = [];
    return `Order placed! **${res.order.id}** from ${res.order.restaurant.name} — status **${res.order.status}**, ETA ${res.order.eta_minutes} min. Live tracking is on.`;
  } catch (e) {
    if (e.code === 'OVER_2000_CONFIRMATION_REQUIRED') {
      state.pending = { ...p, type: 'over_confirm' };
      return `Just to confirm again: the total is **${money(p.total)}**, above ${money(ctx.cfg.overBudgetLimit)}. Reply **yes** once more and I will place the order.`;
    }
    if (['CONFIRMATION_EXPIRED', 'CONFIRMATION_STALE', 'CONFIRMATION_USED', 'CONFIRMATION_INVALID'].includes(e.code)) {
      try { return await previewAndAsk(ctx, state, 'That confirmation is no longer valid, so here is a fresh preview.'); }
      catch (e2) { state.pending = null; return `I could not refresh the preview: ${e2.message}`; }
    }
    state.pending = null;
    return `I could not place the order: ${e.message}`;
  }
}

async function findAlternatives(ctx, parsed, blockedInfo) {
  const dt = parsed.dishTokens.filter((t) => !blockedInfo.allergens.some((a) => allergenTokenMatches(t, a)));
  const extra = [...parsed.extra_allergens, ...blockedInfo.allergens];
  let res = await findCandidates(ctx, { ...parsed, restaurant: null, restaurantNotFound: null, dishTokens: dt }, { extraAllergens: extra });
  let list = filterCandidates(res.candidates, parsed, ctx.user, ctx.cfg);
  if (!list.length) {
    const noQuery = await findCandidates(ctx, { ...parsed, restaurant: null, restaurantNotFound: null, dishTokens: [] }, { extraAllergens: extra });
    list = filterCandidates(noQuery.candidates, parsed, ctx.user, ctx.cfg);
  }
  if (!list.length) return null;
  return pickBest(list, parsed, ctx.user, ctx.cfg);
}

function allergenTokenMatches(token, allergen) {
  const map = { peanut: ['peanut', 'peanuts', 'groundnut'], dairy: ['paneer', 'cheese', 'butter', 'cream', 'milk', 'curd'], egg: ['egg', 'eggs'], shellfish: ['prawn', 'prawns', 'crab', 'shrimp', 'lobster'], fish: ['fish'], gluten: ['wheat', 'naan', 'roti', 'bread'], soy: ['soy', 'soya', 'tofu'], tree_nut: ['cashew', 'almond', 'walnut', 'pistachio'] };
  return (map[allergen] || [allergen]).includes(token);
}

async function findBlockedExamples(ctx, parsed) {
  const { db } = ctx;
  if (!parsed.dishTokens.length) return [];
  const all = await ctx.db.all('SELECT d.*, r.name AS restaurant_name, r.cuisine AS restaurant_cuisine, r.is_open, r.lat, r.lng, r.id AS r_id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = ?', [ctx.user.city]);
  const out = [];
  for (const d of all) {
    if (!parsed.dishTokens.every((t) => tokens(d.name).includes(t))) continue;
    if (!d.is_open) continue;
    const ev = evaluateDish(ctx.user, { ...d, allergens: d.allergens, jain_friendly: d.jain_friendly }, parsed.extra_allergens);
    if (!ev.allowed) out.push({ dish: d, reasons: ev.reasons });
  }
  return out;
}

function refusalText(blocked, parsed) {
  const first = blocked[0];
  const allergen = first.reasons.find((r) => r.code === 'ALLERGEN');
  const diet = first.reasons.find((r) => r.code === 'DIET');
  const name = first.dish.name;
  if (allergen) return `I can't add **${name}** — it contains ${allergen.allergens.join(', ')}, which is on your allergen list.`;
  if (diet) return `I can't add **${name}** — it doesn't fit your ${parsed.wantsJain ? 'Jain' : ctxDietLabel(parsed, first)} diet.`;
  return `I can't add **${name}** — it conflicts with your dietary profile.`;
}

function ctxDietLabel(parsed, first) {
  return first.reasons.find((r) => r.code === 'DIET')?.message?.match(/not (.+)-compatible/)?.[1] || 'diet';
}

async function searchAddPreview(ctx, parsed, state, { keepExisting = false } = {}) {
  const { user, cfg } = ctx;
  const found = await findCandidates(ctx, parsed);
  if (found.wrongCity) {
    return `**${parsed.restaurant.name}** is in ${parsed.restaurant.city}, and I can only deliver within ${user.city}. Want me to find something similar in ${user.city}?`;
  }
  if (found.closed) {
    const alt = await ctx.tool('search_restaurants', { city: user.city, cuisine: parsed.restaurant.cuisine, limit: 3, open_now: true });
    const names = alt.restaurants.map((r) => `**${r.name}**`).join(', ');
    return `**${parsed.restaurant.name}** is closed right now, so it cannot take orders.${names ? ` Open ${parsed.restaurant.cuisine} options: ${names}.` : ''} Want me to order from one of those instead?`;
  }
  let candidates = filterCandidates(found.candidates, parsed, user, cfg);
  if (!candidates.length) {
    const blocked = await findBlockedExamples(ctx, parsed);
    if (blocked.length) {
      const alt = await findAlternatives(ctx, parsed, { allergens: blocked.flatMap((b) => b.reasons.flatMap((r) => r.allergens || [])) });
      const base = refusalText(blocked, parsed);
      if (alt) {
        state.pending = { type: 'refuse_alt', alternative: alt.dish, alternative_restaurant: alt.restaurant, quantity: parsed.quantity };
        return `${base}\n\nA safe alternative is **${alt.dish.name}** at **${alt.restaurant.name}** — ${money(alt.dish.price)}, spice ${alt.dish.spice_level}/5, ETA ${alt.dish.eta_minutes} min. Want me to add that instead?`;
      }
      return `${base} I couldn't find a safe alternative with those filters. Want to try a different cuisine or budget?`;
    }
    const limits = [];
    if (parsed.max_budget) limits.push(`budget ${money(parsed.max_budget)}`);
    if (parsed.max_eta) limits.push(`ETA ${parsed.max_eta} min`);
    if (parsed.min_spice) limits.push('spicy');
    if (parsed.max_spice !== null && parsed.max_spice !== undefined) limits.push('mild');
    return `I couldn't find a safe match${limits.length ? ` with ${limits.join(', ')}` : ''} in ${user.city}${parsed.cuisine && parsed.cuisineStrict ? ` for ${parsed.cuisine}` : ''}. I won't add anything that breaks your diet or allergens.${parsed.restaurantNotFound ? ` I also couldn't find a restaurant called "${parsed.restaurantNotFound}".` : ''} Want me to loosen the budget or ETA, or try another cuisine?`;
  }
  const best = pickBest(candidates, parsed, user, cfg);
  const { dish, restaurant } = best;
  const previous = await replaceCartIfNeeded(ctx, state, { keepExisting });
  try {
    await ctx.tool('add_to_cart', { dish_id: dish.id, quantity: parsed.quantity, replace_cart: true });
  } catch (e) {
    return `I couldn't add that: ${e.message}`;
  }
  state.last_dish_ids = [dish.id];
  state.last_restaurant_id = dish.restaurant_id;
  state.last_query = parsed.raw;
  state.last_max_budget = parsed.max_budget ?? null;
  const leadParts = [`I picked **${dish.name}** at **${restaurant.name}** — ${money(dish.price)} each, spice ${dish.spice_level}/5, rating ${dish.rating}/5, ETA ${dish.eta_minutes} min.`];
  if (previous.replaced) leadParts.push(`I replaced your previous cart from ${previous.previous}.`);
  if (found.blocked) leadParts.push(`I left out ${found.blocked} dish${found.blocked === 1 ? '' : 'es'} that don't fit your diet or allergens.`);
  if (parsed.quantity > 1) leadParts.push(`Added ${parsed.quantity} to the cart.`);
  else leadParts.push('Added 1 to the cart.');
  return previewAndAsk(ctx, state, leadParts.join(' '));
}

async function handleSwap(ctx, parsed, state, text) {
  const cart = (await ctx.tool('view_cart', {})).cart;
  if (cart.empty) return 'Your cart is empty, so there is nothing to swap. Tell me what you would like to order.';
  let target = null;
  const words = tokens(text).filter((t) => !['swap', 'replace', 'change', 'the', 'for', 'something', 'less', 'spicy', 'mild', 'milder', 'it', 'this', 'to', 'with', 'make', 'please', 'instead', 'of'].includes(t));
  for (const item of cart.items) {
    const nameTokens = tokens(item.name);
    if (words.some((w) => nameTokens.includes(stemToken(w)))) { target = item; break; }
  }
  if (!target && cart.items.length === 1) target = cart.items[0];
  if (!target) {
    state.pending = { type: 'clarify', original_text: text, question: 'swap' };
    return `Which dish should I swap? Your cart has ${cart.items.map((i) => `**${i.name}**`).join(', ')}.`;
  }
  const menu = await ctx.tool('get_menu', { restaurant_id: cart.restaurant.id });
  const targetTokens = tokens(target.name).filter((t) => !GENERIC_DISH_TOKENS.has(t));
  const keyTokens = targetTokens.filter((t) => !['biryani', 'rice', 'curry', 'masala', 'fried', 'salad', 'bowl', 'thali', 'roll'].includes(t));
  const allowed = menu.dishes.filter((d) => d.allowed !== false && d.id !== target.dish_id);
  const lowerSpice = allowed.filter((d) => d.spice_level < target.spice_level);
  const sameKey = lowerSpice.filter((d) => keyTokens.length && keyTokens.every((t) => tokens(d.name).includes(t)));
  const sameCategory = lowerSpice.filter((d) => targetTokens.some((t) => tokens(d.name).includes(t)));
  let alt = (sameKey.length ? sameKey : sameCategory.length ? sameCategory : lowerSpice).sort((a, b) => {
    const costDelta = Math.abs(a.price - target.unit_price) - Math.abs(b.price - target.unit_price);
    return a.spice_level - b.spice_level || costDelta || b.rating - a.rating;
  })[0];
  if (!alt) return `I couldn't find a less spicy alternative at **${cart.restaurant.name}**. You could remove **${target.name}** or try another restaurant.`;
  try {
    await ctx.tool('update_cart', { dish_id: target.dish_id, quantity: 0 });
    await ctx.tool('add_to_cart', { dish_id: alt.id, quantity: target.qty });
  } catch (e) {
    try { await ctx.tool('add_to_cart', { dish_id: target.dish_id, quantity: target.qty, replace_cart: true }); } catch { /* best effort rollback */ }
    return `I couldn't complete the swap: ${e.message}`;
  }
  state.last_dish_ids = [alt.id];
  return previewAndAsk(ctx, state, `Swapped **${target.name}** (spice ${target.spice_level}/5) for **${alt.name}** (spice ${alt.spice_level}/5), ${money(alt.price)} each.`);
}

async function handleMakeIt(ctx, parsed, state, text, qty) {
  const cart = (await ctx.tool('view_cart', {})).cart;
  if (cart.empty) {
    if (state.last_dish_ids?.length) {
      try {
        const dishId = state.last_dish_ids[0];
        await ctx.tool('add_to_cart', { dish_id: dishId, quantity: qty, replace_cart: true });
        const menuDish = cart.items[0];
        return previewAndAsk(ctx, state, `Set your previous pick to ${qty}.`);
      } catch { /* fall through to question */ }
    }
    state.pending = { type: 'clarify', original_text: text, question: 'which two' };
    return 'What would you like two of? Tell me a dish or a cuisine.';
  }
  let target = cart.items.find((i) => state.last_dish_ids?.includes(i.dish_id)) || cart.items[0];
  const delta = (qty - target.qty) * target.unit_price;
  const newSubtotal = cart.subtotal + delta;
  const newTotal = newSubtotal + deliveryFeeFor(newSubtotal, ctx.cfg);
  if (state.last_max_budget && newTotal > state.last_max_budget) {
    state.pending = { type: 'budget_confirm', dish_id: target.dish_id, quantity: qty, total: newTotal, limit: state.last_max_budget, original_text: text };
    return `That would be **${money(newTotal)}**, above the **${money(state.last_max_budget)}** budget you gave me. Should I go ahead at the higher total, or keep the current quantity?`;
  }
  try {
    await ctx.tool('update_cart', { dish_id: target.dish_id, quantity: qty });
  } catch (e) { return `I couldn't change the quantity: ${e.message}`; }
  return previewAndAsk(ctx, state, `Updated **${target.name}** to ${qty}.`);
}

async function handleUsual(ctx, state) {
  const history = await ctx.tool('get_order_history', { limit: 1 });
  if (!history.count) {
    state.pending = { type: 'clarify', original_text: 'order my usual', question: 'no usual' };
    return "You haven't ordered from Twiggy yet, so I don't have a usual for you. What are you in the mood for — something spicy, a light meal, or a dessert?";
  }
  const last = history.orders[0];
  if (!last.restaurant) return 'I could not read your last order. What would you like instead?';
  await ctx.tool('clear_cart', {});
  const added = [];
  const skipped = [];
  for (const item of last.items) {
    try {
      await ctx.tool('add_to_cart', { dish_id: item.dish_id, quantity: item.qty, replace_cart: true });
      added.push(`${item.qty} × ${item.name}`);
    } catch (e) {
      skipped.push(`${item.name} (${e.code || 'unavailable'})`);
    }
  }
  if (!added.length) return `Your usual from **${last.restaurant.name}** can't be ordered right now: ${skipped.join('; ')}. Want me to find something similar?`;
  state.last_dish_ids = last.items.map((i) => i.dish_id);
  state.last_max_budget = null;
  return previewAndAsk(ctx, state, `Your usual from **${last.restaurant.name}**: ${added.join(', ')}.${skipped.length ? ` I skipped ${skipped.join('; ')}.` : ''}`);
}

function timeGreeting(hour) {
  if (hour < 11) return 'Good morning';
  if (hour < 16) return 'Good afternoon';
  if (hour < 21) return 'Good evening';
  return 'Hello';
}

function suggestionForHour(hour) {
  if (hour < 11) return 'Breakfast time — a dosa or idli sounds right.';
  if (hour < 16) return 'Lunch time — want a light meal or a biryani?';
  if (hour < 21) return 'Dinner time — want something spicy, a light meal, or a dessert?';
  return 'Late-night craving — a dessert or a quick snack?';
}

export async function runPlanner(ctx) {
  const { db, user, cfg, state, message, tool } = ctx;
  const text = String(message || '').trim();
  const t = lower(text);
  if (!text) return { reply: 'Tell me what you would like to order.', state };
  const hour = Number.isFinite(ctx.hour) ? ctx.hour : Number(new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date()));

  try {
    // ---- Tracking and order cancellation ----
    const wantsTrack = /\b(track|order status|status of|where is my|where'?s my|kahan hai|kab aayega|kab tak)\b/i.test(t) && (/\border\b/i.test(t) || /^track\b/i.test(t));
    if (wantsTrack) {
      const res = await tool('track_order', {});
      const o = res.order;
      const hist = o.status_history.map((h) => `${h.status}`).join(' → ');
      return { reply: `**${o.id}** is **${o.status}** at ${o.restaurant.name}. ETA ${o.eta_minutes} min. ${o.can_cancel ? 'You can still cancel it.' : o.status === 'DELIVERED' ? 'Delivered — enjoy!' : 'It can no longer be cancelled.'}\n\n${hist}`, state };
    }
    const wantsCancelOrder = /\bcancel\b/i.test(t) && /\border\b/i.test(t);
    if (wantsCancelOrder) {
      if (state.pending?.type === 'confirm' || state.pending?.type === 'over_confirm') {
        state.pending = null;
        return { reply: "Okay, I won't place that order. The items are still in your cart if you want to change them.", state };
      }
      const res = await tool('cancel_order', {});
      return { reply: `Cancelled **${res.order.id}**. Status is now **CANCELLED**.`, state };
    }

    // ---- Pending confirmation ----
    if (state.pending?.type === 'confirm' || state.pending?.type === 'over_confirm') {
      if (isNo(text)) {
        state.pending = null;
        return { reply: "No problem — I haven't placed the order. You can change the cart or tell me what else you'd like.", state };
      }
      if (isYes(text)) {
        return { reply: await handlePlaceYes(ctx, state), state };
      }
      // Any other message is a new edit/request; the preview is discarded.
      state.pending = null;
    }

    // ---- Pending over-budget quantity confirmation ----
    if (state.pending?.type === 'budget_confirm') {
      const p = state.pending;
      if (isYes(text)) {
        state.pending = null;
        try { await tool('update_cart', { dish_id: p.dish_id, quantity: p.quantity }); } catch (e) { return { reply: `I couldn't change the quantity: ${e.message}`, state }; }
        return { reply: await previewAndAsk(ctx, state, `Updated the quantity to ${p.quantity} at the higher total of ${money(p.total)}.`), state };
      }
      if (isNo(text)) {
        state.pending = null;
        return { reply: 'Okay, I kept the quantity as it was.', state };
      }
      state.pending = null;
    }

    // ---- Pending safe alternative ----
    if (state.pending?.type === 'refuse_alt') {
      if (isYes(text)) {
        const p = state.pending;
        state.pending = null;
        await tool('clear_cart', {});
        try {
          await tool('add_to_cart', { dish_id: p.alternative.id, quantity: p.quantity || 1, replace_cart: true });
        } catch (e) { return { reply: `I couldn't add that alternative: ${e.message}`, state }; }
        state.last_dish_ids = [p.alternative.id];
        return { reply: await previewAndAsk(ctx, state, `Added the safe alternative **${p.alternative.name}**.`), state };
      }
      if (isNo(text)) {
        state.pending = null;
        return { reply: "Okay, I won't add it. Tell me if you'd like a different cuisine or budget.", state };
      }
      state.pending = null;
    }

    // ---- Pending clarifying question ----
    if (state.pending?.type === 'clarify') {
      if (isNo(text)) {
        state.pending = null;
        return { reply: "Okay. Tell me whenever you're ready to order.", state };
      }
      const original = state.pending.original_text || '';
      state.pending = null;
      if (isYes(text)) {
        const fallback = { ...(await parseRequest(db, user, original)), vague: false, max_budget: user.default_budget };
        return { reply: await searchAddPreview(ctx, fallback, state), state };
      }
      const combined = original ? `${original} ${text}` : text;
      const parsedCombined = await parseRequest(db, user, combined);
      if (!parsedCombined.vague) {
        const reply = await searchAddPreview(ctx, parsedCombined, state);
        return { reply, state };
      }
      // Still vague: use a safe popular default under the profile budget.
      const fallback = await parseRequest(db, user, original || text);
      fallback.vague = false;
      fallback.max_budget = user.default_budget;
      return { reply: await searchAddPreview(ctx, fallback, state), state };
    }

    // ---- Swap for a less spicy dish ----
    if (/\b(swap|replace|less spicy|milder|mild|kam spicy|kam teekha|instead of)\b/i.test(t)) {
      const parsedSwap = await parseRequest(db, user, text);
      return { reply: await handleSwap(ctx, parsedSwap, state, text), state };
    }

    // ---- "make it two" ----
    const makeIt = /\b(?:make|set|change|put)\s+(?:it|them|that|those)\s+(?:to\s+)?(two|three|four|five|six|\d|do|teen|char|ek)\b/i.exec(t) ||
      /\b(?:i(?:'ll| will)?\s*(?:take|have|want)|give me|make)\s+(two|three|four|five|\d)\s+(?:of\s+)?(?:those|them|that|it|of these)\b/i.exec(t) ||
      /^(two|three|four|five|\d)\s+of\s+(?:those|them|that|it)\b/i.exec(t);
    if (makeIt) {
      const qty = NUMBER_WORDS[lower(makeIt[1])] || Number(makeIt[1]);
      if (qty >= 1 && qty <= 50) return { reply: await handleMakeIt(ctx, await parseRequest(db, user, text), state, text, qty), state };
    }

    // ---- Usual / repeat ----
    if (/\b(my usual|the usual|usual order|order (?:my|the) usual|order again|repeat (?:my|the)? ?(?:last|usual)?|same as last time|last order)\b/i.test(t)) {
      return { reply: await handleUsual(ctx, state), state };
    }

    // ---- Cart / profile / greeting ----
    if (/\b(show|view|see|what(?:'s| is) in)\b.*\bcart\b/i.test(t) || /\bcart\b/i.test(t) && /\b(what|show|view|total|summary)\b/i.test(t)) {
      const res = await tool('view_cart', {});
      return { reply: cartLine(res.cart), state };
    }
    if (/\b(clear|empty|remove everything|delete)\b.*\bcart\b/i.test(t)) {
      const res = await tool('clear_cart', {});
      return { reply: 'Cart cleared. What would you like instead?', state };
    }
    if (/\b(my profile|my details|my allergens|my allergies|my diet|what are my details|profile)\b/i.test(t)) {
      return { reply: `Your profile: **${user.name || 'Twiggy user'}**, ${user.city} · diet **${user.diet}** · allergens **${(parseJson(user.allergens, []).join(', ') || 'none')}** · default budget ${money(user.default_budget)} · address ${user.address}.`, state };
    }
    if (/^(hi|hello|hey|namaste|hola|good (morning|afternoon|evening))\b/i.test(t) && t.length < 60) {
      const history = await tool('get_order_history', { limit: 1 });
      const usual = history.count ? ` Your usual is from **${history.orders[0].restaurant?.name}**.` : '';
      return { reply: `${timeGreeting(hour)}! ${suggestionForHour(hour)}${usual} What are you in the mood for?`, state };
    }
    if (/^(thanks|thank you|great|awesome|perfect|cool)\b/i.test(t) && t.length < 40) {
      return { reply: "Anytime! Want me to track your order or add anything else?", state };
    }

    // ---- Search and order ----
    const parsed = await parseRequest(db, user, text);
    if (parsed.restaurantNotFound && !parsed.vague) {
      const options = await db.all('SELECT name,cuisine FROM restaurants WHERE city=? AND is_open=1 ORDER BY rating DESC LIMIT 3', [user.city]);
      return { reply: `I couldn't find a restaurant called "${parsed.restaurantNotFound}" in ${user.city}. Open options include ${options.map((o) => `**${o.name}** (${o.cuisine})`).join(', ')}. Which one would you like, or should I search by cuisine?`, state };
    }
    if (parsed.vague) {
      state.pending = { type: 'clarify', original_text: text };
      return { reply: `Sure — ${suggestionForHour(hour)} What are you in the mood for: something spicy, a light meal, or a dessert?`, state };
    }
    const keepExisting = /\b(also add|add another|add one more|plus|as well|extra)\b/i.test(t);
    const reply = await searchAddPreview(ctx, parsed, state, { keepExisting });
    return { reply, state };
  } catch (e) {
    if (e instanceof ToolError) {
      return { reply: `I hit a snag: ${e.message}`, state };
    }
    throw e;
  }
}
