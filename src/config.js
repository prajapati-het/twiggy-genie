import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export function loadConfig(overrides = {}) {
  const env = process.env;
  const cfg = {
    port: num(env.PORT, 8080),
    baseUrl: env.BASE_URL || `http://localhost:${num(env.PORT, 8080)}`,
    databasePath: env.TURSO_DATABASE_URL || env.DATABASE_PATH || path.join(ROOT, 'data', 'twiggy.db'),
    databaseAuthToken: env.TURSO_AUTH_TOKEN || '',
    corsOrigin: env.CORS_ORIGIN || '*',
    tokenTtlDays: num(env.TOKEN_TTL_DAYS, 30),
    confirmationTtlSeconds: num(env.CONFIRMATION_TTL_SECONDS, 600),
    sim: {
      accept: num(env.SIM_ACCEPT_SECONDS, 8),
      prepare: num(env.SIM_PREPARE_SECONDS, 20),
      out: num(env.SIM_OUT_SECONDS, 35),
      deliver: num(env.SIM_DELIVER_SECONDS, 55),
    },
    agent: {
      mode: env.AGENT_MODE || 'auto',
      llmBaseUrl: env.LLM_BASE_URL || '',
      llmModel: env.LLM_MODEL || '',
      llmApiKey: env.LLM_API_KEY || '',
      llmTimeoutMs: num(env.LLM_TIMEOUT_MS, 45000),
      llmMaxSteps: num(env.LLM_MAX_STEPS, 8),
    },
    overBudgetLimit: 2000,
    deliveryFee: 25,
    freeDeliveryAbove: 499,
    travelSpeedKmph: 20,
    travelBufferMinutes: 5,
    ...overrides,
  };
  if (overrides.sim) cfg.sim = { ...cfg.sim, ...overrides.sim };
  if (overrides.agent) cfg.agent = { ...cfg.agent, ...overrides.agent };
  return cfg;
}

export const CITY_CENTRES = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export const CITIES = Object.keys(CITY_CENTRES);
