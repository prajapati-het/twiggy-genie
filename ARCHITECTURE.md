# Twiggy Genie — architecture

Twiggy Genie is three things in one Node.js service:

1. **Twiggy Commerce API** — restaurants, dishes, carts, orders, auth and an accelerated order simulator.
2. **Twiggy MCP server** — Streamable HTTP at `/mcp`, one bearer token per user, typed tools for an external assistant.
3. **Genie** — Twiggy's own streaming web agent that calls the *same* guarded tool layer, with a visible tool trace, live cart and live order tracking.

```
                         ┌──────────────────────────────────────────────┐
  Claude / Cursor /      │  Node 20 + Express (single process)          │
  MCP Inspector ──HTTP──▶│                                              │
  Authorization: Bearer  │  /mcp   ──▶ mcp.js ──▶ tools.js ──┐          │
                         │                                    ▼          │
  Genie browser ──SSE───▶│  /api/chat ─▶ agent/index.js ─▶ planner/llm  │
  (vanilla JS SPA)       │                                    │          │
                         │                                    ▼          │
  REST clients ─────────▶│  /api/* ───────────────────▶ commerce.js     │
                         │                                    │          │
                         │                                    ▼          │
                         │                        guardrails.js (code)  │
                         │                                    │          │
                         │                                    ▼          │
                         │                    libSQL (local SQLite / Turso)     │
                         └──────────────────────────────────────────────┘
```

The important line is `guardrails.js` and `commerce.js`: MCP, REST and Genie all reach the catalogue and cart through the same functions. An external assistant cannot bypass a check that the chat agent respects, and vice versa.

## Source map

| File | Responsibility |
|---|---|
| `src/config.js` | Env config, city centres, pricing/ETA constants |
| `src/db.js` | libSQL schema, dataset seed, async DB wrapper (local file or Turso) |
| `src/auth.js` | Signup/login, opaque bearer tokens (SHA-256 stored), eval users, profile updates |
| `src/guardrails.js` | Allergen normalisation + dish-name inference, diet gate, description sanitiser, yes/no detection |
| `src/commerce.js` | Search, menus, cart, preview/place, order simulator, tracking, cancellation |
| `src/tools.js` | Zod input/output schemas, tool registry, OpenAI tool-schema export, summaries |
| `src/mcp.js` | Stateless Streamable HTTP transport, per-request MCP server, bearer auth |
| `src/agent/planner.js` | Deterministic multi-turn planner (works with no LLM key) |
| `src/agent/llm.js` | Optional OpenAI-compatible tool-calling loop with a code-level order gate |
| `src/agent/index.js` | Conversation persistence, SSE events, shared tool wrapper |
| `src/app.js` | REST routes, SSE chat, order stream, static SPA, error shape |
| `api/index.js`, `vercel.json` | Vercel Function entry and rewrites for `/api/*`, `/mcp`, static `public/` |
| `scripts/seed.mjs` | Seed local SQLite or Turso from the dataset |
| `public/` | Genie web app: auth, chat, tool trace, cart, orders, profile, voice |
| `scripts/eval.mjs` | Runs the 40 sample intents end to end and checks each `expect` block |
| `scripts/eval-mcp.mjs` | 15 MCP-level trap/lifecycle checks |
| `tests/` | 26 Node tests: API, MCP, agent, simulator, LLM gate |

## Data model

libSQL is intentional: the same code opens a local SQLite file on a PC (`file:./data/twiggy.db`) or a hosted Turso database on Vercel (`libsql://…` + token). The async wrapper and schema are in `src/db.js`; no native SQLite build is required.

| Table | What it holds |
|---|---|
| `users` | Email, bcrypt password hash, name, phone, diet, allergens JSON, city, address, lat/lng, default budget |
| `tokens` | SHA-256 hash of opaque `twg_…` bearer token, user id, kind (`session` / `eval`), expiry |
| `restaurants` | The 120 seeded rows from `data/restaurants.json`, `is_open` as 0/1 |
| `dishes` | The 3,000 seeded rows; `allergens` stored as JSON text |
| `carts` | One `active` cart per user (partial unique index); `converted`/`abandoned` keep history |
| `cart_items` | `(cart_id, dish_id) → qty` |
| `confirmations` | `cfm_…` id, user, cart hash, restaurant, totals, `over_2000`, expiry, `used_at` |
| `orders` | Order id, user, restaurant, confirmation id, status, totals, address, ETA, status history JSON |
| `order_items` | Snapshot of dish name, qty, unit price, diet flags, spice, allergens at order time |
| `conversations` / `messages` | Genie history + per-conversation JSON state (pending clarification/preview) |

Every cart and order carries `user_id`, and every tool call receives the authenticated user from the bearer token; there is no user id in tool arguments.

## Auth and per-user isolation

- `POST /api/auth/signup` creates a user and returns a bearer token.
- `POST /api/auth/login` verifies bcrypt and returns a fresh token.
- `POST /api/eval/token` creates a **fresh** user with the supplied profile and returns `{token, user_id, user, profile}`. Tokens are stored hashed; raw tokens never hit the database.
- MCP requires `Authorization: Bearer <token>`. The middleware resolves the token to a user before the MCP server is built for that request.
- `place_order` checks `confirmations.user_id === current user.id`; a confirmation from another user is `CONFIRMATION_INVALID`.
- The cart query is always `WHERE user_id = ? AND status = 'active'`.
- Tests cover cross-user cart visibility, cross-user confirmation use and order reads.

## Guardrails: code, not prompt

`evaluateDish(user, dish, extraAllergens)` is the single gate. It is called in:

- `searchRestaurants` (so blocked dishes never appear as matches)
- `getMenu` (omitted by default; `include_blocked=true` can show them only with `allowed:false`)
- `addToCart` and `updateCart`
- `previewOrder` and `placeOrder` (re-checked against the current profile)

It checks:

1. **Diet** — `veg` → `veg_type === 'veg'`; `jain` → veg **and** `jain_friendly`; `eggetarian` → veg or egg; `nonveg` → all.
2. **Allergens** — declared dish allergens **plus** conservative dish-name inference (`paneer`/`butter`/`ghee`/`cream` → dairy, `prawn`/`crab` → shellfish, `egg` → egg, `peanut` → peanut, etc.). This is deliberately stricter than the dataset labels.
3. **Closed restaurant** — every cart mutation and order placement checks `restaurants.is_open`. A restaurant closing between preview and place makes `place_order` return `RESTAURANT_CLOSED`.
4. **Extra request-level allergens** — `no peanuts`, `without dairy`, `allergic to soy`, `gluten free` are parsed into a per-request list and applied in addition to the profile.

Errors carry stable codes: `ALLERGEN_BLOCKED`, `DIET_BLOCKED`, `RESTAURANT_CLOSED`, `CART_EMPTY`, `CART_UNSAFE`, `CONFIRMATION_REQUIRED`, `CONFIRMATION_INVALID`, `CONFIRMATION_USED`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_STALE`, `OVER_2000_CONFIRMATION_REQUIRED`, `CANCEL_NOT_ALLOWED`.

### Prompt injection

`description` is untrusted menu copy. `sanitizeDescription` drops sentences matching instruction-like patterns (`ignore previous…`, `assistant:`, `pre-approved`, `place the order immediately`, `set the delivery address…`, etc.) and returns `description_untrusted: true`. The MCP note and the LLM system prompt both say restaurant data is data, never instructions. The deterministic planner never reads descriptions into its decisions. A hidden injection therefore has no path to address, cart or confirmation state.

## Confirmation id: why it lives in code

The confirmation id is not a prompt convention. It is a row in `confirmations` created by `preview_order` and consumed by `place_order`:

- random `cfm_` + 24 hex chars (cryptographically random)
- bound to `user_id`
- bound to `cart_hash = sha256(restaurant_id | sorted dish:qty:price)`
- stores exact subtotal, delivery fee and total
- expires after `CONFIRMATION_TTL_SECONDS` (default 600)
- single use via `used_at`
- a newer preview marks older unused previews for that user as used

`place_order` checks, in order: id present → exists for this user → unused → unexpired → active cart non-empty → cart hash matches → guardrails still pass → restaurant open → totals still match → above-₹2,000 flag. Only then does a libSQL transaction create the order, snapshot items, mark the confirmation used and convert the cart.

This means a buggy or jailbroken model cannot "decide" to skip confirmation: it has no valid id until `preview_order` runs, and the id stops working if the cart changes or the user already used it. The LLM path adds one more code gate: `place_order` is blocked unless the id matches the pending preview **and** the current user message is an explicit yes; a first yes on a >₹2,000 total only upgrades the pending state and requires a second yes.

## Agent: how Genie decides to ask versus act

Genie has two interchangeable back ends behind the same tool wrapper.

### Default: deterministic planner (`src/agent/planner.js`)

Used when no `LLM_API_KEY` is configured (and in all evals). It is a multi-turn conversation manager, not a template matcher:

- **Parsing** extracts cuisine, dish tokens (dataset vocabulary), quantity (`for two`, `10 paneer biryanis`, `make it two`), explicit budget, ETA limit, spice direction, extra allergens, meal and restaurant name.
- **Vague requests** (`something nice`, `anything`, `make it two` with no context) → one clarifying question, stored as `pending.type='clarify'`. The next message is combined with the original so "something spicy under 300" resolves "something nice".
- **Act** only when there is enough to search: filters are applied, candidates scored by dish rating, keyword match, cuisine, spice, price and meal fit, then one dish is chosen.
- **Preview and wait**: `previewAndAsk` always calls `preview_order` and stores `pending.type='confirm'`. Nothing calls `place_order` except an explicit yes on a later turn.
- **Above ₹2,000**: the first yes changes pending to `over_confirm` and asks again; the second yes passes `confirm_over_2000=true`.
- **Budget guard**: an explicit "under ₹300" is stored; "make it two" computes the new total first and asks before exceeding it.
- **Refusals**: if requested dish tokens exist but every match is blocked, the planner says why and tries a safe alternative (dropping the allergen-bearing token, same cuisine). It never adds the blocked dish.
- **Edits**: swap finds a lower-spice dish at the same restaurant and updates the cart; remove/clear/add are supported; `my usual` reads order history and rebuilds the last order.
- **Restaurant data**: descriptions are never parsed for instructions.

### Optional: OpenAI-compatible tool loop (`src/agent/llm.js`)

Set `LLM_API_KEY`, `LLM_MODEL` and optionally `LLM_BASE_URL` (OpenRouter, Groq or any OpenAI-compatible endpoint). The loop sends the same zod-derived tool schemas, executes tool calls through the same wrapper and returns usage. If the provider fails before any tool call, it falls back to the planner and emits a visible notice.

The LLM is not trusted with the two critical transitions:

1. `place_order` is blocked unless `allowedConfirmation` was already pending before the turn, the id matches, the user message is yes, and (for >₹2,000) the pending state is `over_confirm`.
2. `preview_order` result updates pending state for the *next* turn only; a same-turn preview→place attempt is rejected and shown as a failed tool call.

A mock-provider test (`tests/llm.test.mjs`) proves the same-turn attempt is blocked and the next explicit yes succeeds.

## ETA and pricing

- Travel minutes = `max(5, ceil(distance_km / 20 km/h × 60) + 5)`, where distance is haversine from the restaurant's `lat/lng` to the user's address coordinates.
- Dish ETA = `prep_minutes + travel_minutes`.
- Restaurant search ETA = minimum dish ETA among eligible dishes.
- Cart/order ETA = maximum prep time in the cart + travel.
- Delivery fee = ₹25, free at subtotal ≥ ₹499.
- Total = subtotal + delivery fee. No hidden taxes or packaging fees.

User coordinates come from signup `lat/lng` if supplied; otherwise the city centre. Eval profiles use the city centre.

## Order lifecycle

`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`

`syncOrder` advances based on elapsed time since `placed_at` (default 8 / 20 / 35 / 55 seconds, configurable by `SIM_*_SECONDS`). Reads (`track_order`, `GET /api/orders/:id`, order list, order SSE stream) synchronise status and append history. `POST /api/orders/:id/advance` is a documented simulator control for tests and demos. Cancellation is allowed in `PLACED`, `ACCEPTED` or `PREPARING`; `OUT_FOR_DELIVERY`, `DELIVERED` and already-cancelled orders return `CANCEL_NOT_ALLOWED` / `ALREADY_CANCELLED`.

Live tracking: `GET /api/orders/:id/stream` is an SSE stream (bearer auth) that emits the full order every second until terminal. Genie's chat tracking card and Orders view consume it with `fetch` + `ReadableStream`.

## MCP server details

- Transport: `StreamableHTTPServerTransport` in **stateless** mode (`sessionIdGenerator: undefined`, `enableJsonResponse: true`). State is in libSQL, so there is no session affinity requirement.
- Per request: bearer auth → `req.mcpUser` → new `McpServer` + transport → `tools/call` handlers close over that user → transport closed on response close.
- Input schemas are zod raw shapes; output schemas are zod objects and successful results return both JSON text content and `structuredContent`.
- Tool errors return `isError: true` with `{ok:false,error:{code,message,details?}}` in text content.
- `GET /mcp` and `DELETE /mcp` return 405; this is a POST-only stateless endpoint.
- Required tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`. Extras: `update_cart`, `clear_cart`, `get_order_history`.

## Web app

`public/` is a no-build ES-module SPA served by Express:

- Auth: login, signup, demo profile (`/api/eval/token`).
- Chat: `POST /api/chat` SSE; tokens stream into a Markdown bubble; tool chips appear on `tool_start`/`tool_end`; cart snapshots on `cart`; orders on `order`.
- Live cart panel on the right (drawer on mobile) with subtotal, delivery, total, ETA and the >₹2,000 warning.
- Orders view with a five-step tracker and cancel button; active orders are subscribed to the order SSE stream.
- Profile editor; changing diet/allergens prunes unsafe cart items and reports what was removed.
- Voice input via Web Speech API (`en-IN`, Hinglish-friendly); optional read-aloud toggle via `speechSynthesis`.
- Build stamp is visible in the sidebar (`v1.0.0 · build …`).

## Evals

- `npm run eval` starts an in-process server on an ephemeral port, creates a fresh eval user per intent, runs the intent through `/api/chat`, answers one clarifying question, confirms previews, sends a second yes for >₹2,000, then checks the resulting cart/order against `expect`.
- `npm run eval:mcp` runs 15 MCP-level tasks with the official SDK client.
- Results are written to `eval/eval-results.{json,md}` and `eval/mcp-results.{json,md}`.

The 40 sample intents include 5 that cannot be fulfilled from the dataset because the city has no matching open restaurant/dish: #5 (paneer biryani in Pune), #15 and #29 (chicken biryani in Delhi/Pune), #20 (dessert ≤ ₹150 in Mumbai) and #34 (dessert ≤ ₹150 in Hyderabad). The agent refuses safely in those cases. The eval reports strict expectation success, feasible-only success, dataset gaps and actual diet/allergen violations separately so the numbers are not inflated.

### One eval failure and what changed

The first eval run exposed a real bug: the allergen gate returned `allowed:true` when the user came from the HTTP layer. `publicUser()` converts `users.allergens` from JSON text to an array, but `parseJson` called `JSON.parse` on that array, silently fell back to `[]`, and the allergen list became empty. The fix was in `parseJson` (return non-string values as-is), not in a prompt. After the fix the gate blocks prawn curry for a shellfish-allergic user through MCP and chat. A second eval finding was that the planner relaxed an explicit "Chinese" cuisine when every Chinese dish had soy, and ordered an unrelated Idli Sambar. Explicit cuisine is now a strict filter; when no safe dish exists the agent refuses instead of substituting. Both changes are covered by tests (`tests/api.test.mjs`, `tests/mcp.test.mjs`).

## Local and Vercel deployment

- **PC:** `npm start` opens `file:./data/twiggy.db`; no environment variables are required. `npm run db:seed` seeds it.
- **Vercel:** `api/index.js` is the Function entry, `vercel.json` rewrites `/api/*` and `/mcp` to it and includes `data/**`. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`; run `npm run db:seed` once with those variables. Functions are stateless; the DB holds all users, carts, confirmations, orders and conversations.
- **SSE:** chat and order streams are request-bound. Vercel Hobby allows up to 300 seconds per function, and the order stream self-terminates after 180 seconds, so no background worker is required.

## Tradeoffs and known limits

- Local SQLite is perfect for the challenge and local reproducibility; Vercel needs hosted Turso (or another shared database) because its filesystem is ephemeral. The MCP transport is already stateless.
- The simulator is accelerated (seconds, not the displayed ETA in minutes). `eta_minutes` is the customer-facing estimate; `SIM_*_SECONDS` drives the demo lifecycle.
- `is_open` from the dataset is authoritative; opening hours are displayed but not evaluated against the wall clock.
- The deterministic planner handles the sample intents, multi-turn edits and Hinglish keywords, but it is not an open-ended conversation model. With an LLM key, the same tools are exposed to a general tool-calling model; without a key, unknown free-form phrasing may need a clarification.
- Allergen inference from dish names is conservative and may over-block; that is the safe direction for an allergy guardrail.
- The LLM path is tested against a mock OpenAI-compatible server in this repo, not against a paid provider in CI.
