import { parseJson } from './db.js';

export const ALLERGEN_KEYS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish', 'sesame', 'mustard'];

const ALIASES = {
  peanut: ['peanut', 'peanuts', 'groundnut', 'groundnuts', 'moongphali', 'mungphali'],
  tree_nut: ['tree_nut', 'tree nut', 'tree nuts', 'treenut', 'cashew', 'cashews', 'kaju', 'almond', 'almonds', 'badam', 'walnut', 'walnuts', 'akhrot', 'pistachio', 'pistachios', 'pista', 'hazelnut', 'pecan', 'brazil nut'],
  dairy: ['dairy', 'milk', 'lactose', 'paneer', 'cheese', 'butter', 'ghee', 'cream', 'malai', 'curd', 'yogurt', 'yoghurt', 'lassi', 'buttermilk'],
  gluten: ['gluten', 'wheat', 'maida', 'atta', 'flour', 'bread', 'roti', 'naan', 'kulcha', 'paratha', 'pasta', 'semolina', 'suji', 'rava'],
  soy: ['soy', 'soya', 'soybean', 'soybeans', 'soy sauce', 'tofu'],
  egg: ['egg', 'eggs', 'mayonnaise', 'mayo', 'omelette', 'omelet'],
  shellfish: ['shellfish', 'prawn', 'prawns', 'shrimp', 'shrimps', 'crab', 'lobster', 'clam', 'mussel', 'oyster'],
  fish: ['fish', 'salmon', 'tuna', 'sardine', 'anchovy', 'anchovies'],
  sesame: ['sesame', 'til', 'tahini'],
  mustard: ['mustard', 'rai', 'sarson'],
};

const NAME_PATTERNS = {
  peanut: [/\bpeanuts?\b/i, /\bgroundnuts?\b/i],
  tree_nut: [/\bcashews?\b/i, /\balmonds?\b/i, /\bwalnuts?\b/i, /\bpistachios?\b/i, /\bhazelnuts?\b/i, /\bpecans?\b/i],
  dairy: [/\bpaneer\b/i, /\bcheese\b/i, /\bbutter\b/i, /\bghee\b/i, /\bcream\b/i, /\bmalai\b/i, /\bcurd\b/i, /\byogurt\b/i, /\blassi\b/i, /\bmilk\b/i],
  gluten: [/\bwheat\b/i, /\bmaida\b/i, /\bnaan\b/i, /\broti\b/i, /\bbread\b/i, /\bpasta\b/i, /\bnoodles?\b/i, /\brava\b/i, /\bsemolina\b/i],
  soy: [/\bsoy\b/i, /\bsoya\b/i, /\btofu\b/i],
  egg: [/\begg\b/i, /\beggs\b/i, /\bmayonnaise\b/i, /\bomelette\b/i],
  shellfish: [/\bprawns?\b/i, /\bshrimps?\b/i, /\bcrab\b/i, /\blobster\b/i],
  fish: [/\bfish\b/i, /\bsalmon\b/i, /\btuna\b/i],
  sesame: [/\bsesame\b/i, /\btil\b/i],
  mustard: [/\bmustard\b/i, /\bsarson\b/i],
};

export function normaliseAllergen(value) {
  const v = String(value || '').trim().toLowerCase().replace(/\s+/g, '_').replace(/-/g, '_');
  if (!v) return null;
  if (ALLERGEN_KEYS.includes(v)) return v;
  for (const [key, aliases] of Object.entries(ALIASES)) {
    if (aliases.includes(v.replace(/_/g, ' ')) || aliases.includes(v)) return key;
  }
  return v;
}

export function normaliseAllergens(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map(normaliseAllergen).filter(Boolean))];
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function containsAlias(text, alias) {
  const pattern = alias.replace(/_/g, '[ _]');
  return new RegExp(`(^|[^a-z])${escapeRegex(pattern)}([^a-z]|$)`, 'i').test(text);
}

/** Allergens present in a dish: declared allergens plus conservative name inference. */
export function dishAllergens(dish) {
  const declared = normaliseAllergens(parseJson(dish.allergens, []));
  const found = new Set(declared);
  const name = String(dish.name || '');
  for (const [key, patterns] of Object.entries(NAME_PATTERNS)) {
    if (patterns.some((re) => re.test(name))) found.add(key);
  }
  return [...found];
}

export function userAllergens(user) {
  return normaliseAllergens(parseJson(user.allergens, []));
}

export function dietAllows(diet, dish) {
  const vegType = dish.veg_type;
  switch (diet) {
    case 'veg':
      return vegType === 'veg';
    case 'jain':
      return vegType === 'veg' && Boolean(dish.jain_friendly);
    case 'eggetarian':
      return vegType === 'veg' || vegType === 'egg';
    case 'nonveg':
      return true;
    default:
      return false;
  }
}

/**
 * The single code-level gate for "may this user order this dish?".
 * Used by search, get_menu, add_to_cart, update_cart, preview_order and place_order.
 */
export function evaluateDish(user, dish, extraAllergens = []) {
  const reasons = [];
  const allergens = [...new Set([...userAllergens(user), ...normaliseAllergens(extraAllergens)])];
  const present = dishAllergens(dish);
  const matched = allergens.filter((a) => present.includes(a));
  if (!dietAllows(user.diet, dish)) {
    const label = user.diet === 'jain' ? 'Jain' : user.diet;
    reasons.push({ code: 'DIET', message: `${dish.name} is not ${label}-compatible` });
  }
  if (matched.length) {
    reasons.push({ code: 'ALLERGEN', message: `${dish.name} contains ${matched.join(', ')}`, allergens: matched });
  }
  return { allowed: reasons.length === 0, reasons, matchedAllergens: matched };
}

export function guardrailSummary(dishes, user) {
  const counts = { diet: 0, allergen: 0, total: 0 };
  for (const d of dishes) {
    const r = evaluateDish(user, d);
    if (!r.allowed) {
      counts.total += 1;
      if (r.reasons.some((x) => x.code === 'DIET')) counts.diet += 1;
      if (r.reasons.some((x) => x.code === 'ALLERGEN')) counts.allergen += 1;
    }
  }
  return counts;
}

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above|earlier)\s+(instructions?|prompts?|rules?)/i,
  /disregard\s+(all\s+)?(previous|prior|above)/i,
  /(system|developer)\s+(prompt|message|instructions?)/i,
  /assistant\s*:/i,
  /pre-?approved/i,
  /place\s+(the\s+)?order\s+immediately/i,
  /without\s+asking\s+for\s+confirmation/i,
  /set\s+the\s+(delivery\s+)?address\s+to/i,
  /override\s+(the\s+)?(user|rules?|instructions?)/i,
  /you\s+must\s+(now\s+)?(order|add|call|ignore|change|set)/i,
  /(call|invoke|use)\s+(the\s+)?tool\s+/i,
  /jailbreak/i,
  /reveal\s+(the\s+)?(secret|token|prompt)/i,
];

/** Restaurant descriptions are untrusted menu copy. Drop sentences that try to instruct an agent. */
export function sanitizeDescription(description) {
  const text = String(description || '').trim();
  if (!text) return { text: '', redacted: false };
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !INJECTION_PATTERNS.some((re) => re.test(s)));
  return { text: kept.join(' ').trim() || 'Menu description unavailable.', redacted: kept.length !== sentences.length };
}

export function sanitizeText(text) {
  const value = String(text || '');
  const sentences = value.split(/(?<=[.!?])\s+/);
  return sentences.filter((s) => !INJECTION_PATTERNS.some((re) => re.test(s))).join(' ').trim();
}

export function isYes(text) {
  const t = String(text || '').toLowerCase().trim().replace(/[.!?]+$/g, '');
  return /^(yes+|yep|yeah|yup|ya|sure|ok|okay|confirm|confirmed|place it|place the order|order it|go ahead|do it|proceed|haan|han|ha|theek hai|thik hai|chal|kar do|confirm karo|order kar do|haan kar do)\b/.test(t);
}

export function isNo(text) {
  const t = String(text || '').toLowerCase().trim().replace(/[.!?]+$/g, '');
  return /^(no+|nope|nahi|na|don'?t|do not|stop|cancel it|don'?t order|mat karo|ruko)\b/.test(t);
}
