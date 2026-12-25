# Twiggy Genie

Order food the way you would ask a friend: *"something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."* Genie finds a safe dish, shows the full bill, and waits for your **yes**.

This repository contains all three pieces of the brief:

- **Twiggy Commerce API** — seeded with 120 restaurants and 3,000 dishes, auth, search, menus, carts, orders and an order-status simulator.
- **Twiggy MCP server** — remote Streamable HTTP at `/mcp`, one bearer token per user, typed tools for Claude, Cursor or any MCP client.
- **Genie** — Twiggy's own streaming web agent using the same guarded tools, with a visible tool-call trace, live cart and live order tracking.

![Genie chat on desktop](docs/screenshots/genie-chat.png)

## Quick start

Requires Node.js 20+.

```bash
npm install
npm start
# open http://localhost:8080
```

Click **Try the demo profile** on the login screen, or create an account. The demo uses a fresh eval user: vegetarian, peanut allergy, Bengaluru, ₹500 default budget.

On a PC the app uses a local SQLite file through libSQL, so no database setup is needed. For a clean local database, delete `data/twiggy.db*` and restart. The seed is idempotent and only runs when `restaurants` is empty. The same code uses hosted Turso when `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` are set.

Optional environment (copy `.env.example` to `.env`):

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8080` | HTTP port |
| `TURSO_DATABASE_URL` | empty | Hosted libSQL/Turso URL for Vercel; if empty, local SQLite file is used |
| `TURSO_AUTH_TOKEN` | empty | Turso database token |
| `DATABASE_PATH` | `./data/twiggy.db` | Local SQLite file when `TURSO_DATABASE_URL` is empty; `:memory:` works for tests |
| `CONFIRMATION_TTL_SECONDS` | `600` | Preview validity |
| `SIM_ACCEPT_SECONDS` / `SIM_PREPARE_SECONDS` / `SIM_OUT_SECONDS` / `SIM_DELIVER_SECONDS` | `8` / `20` / `35` / `55` | Accelerated lifecycle |
| `AGENT_MODE` | `auto` | `auto`, `planner` or `llm` |
| `LLM_BASE_URL` | OpenRouter in `.env.example` | Any OpenAI-compatible chat-completions endpoint |
| `LLM_MODEL`, `LLM_API_KEY` | empty | Without a key Genie uses the built-in planner |

## Test token for automated tests

`POST /api/eval/token` creates a **fresh** user with the supplied profile and returns a bearer token usable at `/mcp` and on every REST route.

```bash
curl -s -X POST http://localhost:8080/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}' | jq -r .token
```

Response shape: `{"token":"twg_…","user_id":1,"user":{…},"profile":{…}}`.

- `diet`: `veg`, `jain`, `eggetarian` or `nonveg`
- `allergens`: array such as `["peanut","dairy"]`
- `city`: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai` or `Pune`
- `budget`: default budget in rupees

Each call gets a new user, so carts, confirmations and orders are isolated. Tokens expire after `TOKEN_TTL_DAYS` (30 by default).

## MCP server

- Endpoint: `POST /mcp` (Streamable HTTP, stateless, JSON responses).
- Auth: `Authorization: Bearer <token>` on every request. Missing or invalid tokens get HTTP 401.
- Get a token from `POST /api/eval/token` (above) or `POST /api/auth/login`.
- A stateless server means any instance can serve any request; state lives in libSQL (a local SQLite file on a PC, hosted Turso on Vercel).

### Connect a client

**Cursor / any client that supports remote HTTP MCP:**

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:8080/mcp",
      "headers": { "Authorization": "Bearer twg_REPLACE_WITH_TOKEN" }
    }
  }
}
```

**Claude Desktop (via `mcp-remote`):**

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": [
        "-y", "mcp-remote", "http://localhost:8080/mcp",
        "--header", "Authorization: Bearer twg_REPLACE_WITH_TOKEN"
      ]
    }
  }
}
```

**MCP Inspector:** run `npx @modelcontextprotocol/inspector`, choose transport **Streamable HTTP**, enter `http://localhost:8080/mcp`, add the `Authorization: Bearer …` header, connect, then list/call tools.

The official SDK client is also exercised by `tests/mcp.test.mjs` and `scripts/eval-mcp.mjs`.

### Tools

| Tool | Arguments (required in bold) | What it does |
|---|---|---|
| `search_restaurants` | optional: `city`, `query`, `cuisine`, `veg_only`, `jain_only`, `max_price`, `min_rating`, `max_eta`, `max_budget`, `min_spice`, `max_spice`, `extra_allergens`, `open_now`, `sort`, `limit` | Open restaurants with dish-level matches, ETA and profile guardrails applied |
| `get_menu` | **`restaurant_id`**; optional filters + `include_blocked` | Menu with ETA; blocked dishes are omitted unless `include_blocked=true` and then carry `allowed:false` |
| `add_to_cart` | **`dish_id`**; `quantity` 1–50, `replace_cart` | Adds after allergen/diet/closed checks; one restaurant per cart |
| `update_cart` | **`dish_id`**, **`quantity`** (0 removes) | Changes or removes an item, re-checking guardrails |
| `clear_cart` | — | Empties the active cart |
| `view_cart` | — | Items, issues, subtotal, delivery fee, total, ETA |
| `preview_order` | — | Validates the cart and returns a confirmation id, exact totals, expiry and `over_2000` |
| `place_order` | **`confirmation_id`**; `confirm_over_2000` | Places only with a valid, unexpired, unused id for this user and unchanged cart |
| `track_order` | optional `order_id` (defaults to latest) | Current status, history, ETA, cancel eligibility |
| `cancel_order` | optional `order_id`, `reason` | Allowed in `PLACED`, `ACCEPTED`, `PREPARING`; rejected after dispatch |
| `get_order_history` | optional `limit` | Past orders, used for "my usual" |

Every tool has a zod input schema and a zod output schema. Successful results return JSON text content **and** `structuredContent`; failures return `isError: true` with `{ok:false,error:{code,message,details?}}`.

### Confirmation flow in practice

1. `add_to_cart({dish_id:"D0001", quantity:1})`
2. `preview_order()` → `{confirmation_id:"cfm_…", total:368, expires_at:"…", over_2000:false}`
3. Show the preview to the user and wait for an explicit yes.
4. `place_order({confirmation_id:"cfm_…"})`

If the total is above ₹2,000, step 4 without `confirm_over_2000:true` returns `OVER_2000_CONFIRMATION_REQUIRED`; the caller must ask the user again and then send `confirm_over_2000:true`.

The id is random, stored server-side, bound to the user and a hash of the exact cart, expires after 10 minutes, is single-use, and is invalidated by any cart change. A missing, random, reused, expired, stale or another user's id never places an order. See `ARCHITECTURE.md` for why this lives in code rather than in the prompt.

## REST API

All routes except health/auth/eval-token require `Authorization: Bearer <token>`. Errors use `{"error":{"code":"…","message":"…","details":…}}`.

| Method & path | Purpose |
|---|---|
| `GET /api/health` | Service status, counts, agent mode |
| `POST /api/auth/signup`, `/api/auth/login`, `/api/auth/logout` | Auth |
| `POST /api/eval/token` | Fresh profile user + token |
| `GET /api/me`, `PATCH /api/me` (also `/api/profile`) | Profile; a profile change prunes now-unsafe cart items and returns `cart_removed` |
| `GET /api/restaurants` | Search; query params mirror the tool (`veg=true`, `max_budget`, `max_eta`, `min_rating`, `extra_allergens`, …) |
| `GET /api/restaurants/:id/menu`, `GET /api/restaurants/:id` | Menu |
| `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`, `DELETE /api/cart`, `POST /api/cart/clear` | Cart |
| `POST /api/cart/preview` | Create confirmation |
| `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id` | Place/list/track |
| `POST /api/orders/:id/cancel` | Cancel within the allowed window |
| `POST /api/orders/:id/advance` | Simulator control: advance one lifecycle step |
| `GET /api/orders/:id/stream` | SSE live order status (bearer auth) |
| `POST /api/chat` | Genie SSE chat: `{message, conversation_id?, hour?}` |
| `GET /api/conversations`, `GET /api/conversations/:id` | Conversation history |

### Pricing and ETA

- `travel_minutes = max(5, ceil(distance_km / 20 km/h × 60) + 5)` using haversine between the restaurant and the user's address coordinates.
- Dish ETA = `prep_minutes + travel_minutes`.
- Delivery fee = ₹25, free at subtotal ≥ ₹499. Total = subtotal + delivery fee.
- Closed restaurants (`is_open=false`) are excluded from default search and cannot accept cart additions or orders.
- User coordinates default to the city centre unless supplied at signup.

## Genie agent

`POST /api/chat` streams SSE events: `meta`, `tool_start`, `tool_end`, `token`, `cart`, `order`, `notice`, `error`, `done`.

Two back ends share the same tool wrapper:

1. **Built-in planner (default, no key).** A multi-turn conversation manager:
   - parses cuisine, dish keywords, quantity, explicit budget, ETA, spice direction, extra allergens and restaurant names;
   - asks **one** clarifying question for vague requests (`something nice`) or orphan edits (`make it two`) and remembers the context for the next turn;
   - always previews and waits for an explicit yes;
   - asks a second time above ₹2,000;
   - guards an explicit budget when "make it two" would exceed it;
   - handles "swap the paneer for something less spicy", "remove…", "my usual", "track my order", "cancel my order";
   - refuses blocked dishes and offers a safe alternative when one exists.
2. **Optional LLM tool loop.** Any OpenAI-compatible provider. The model sees the same tool schemas and the user's profile, but `place_order` is blocked in code unless a preview was already pending, the id matches, the user's current message is yes, and (above ₹2,000) a second confirmation was already requested. A same-turn preview→place attempt is rejected and shown as a failed tool call.

```bash
LLM_BASE_URL=https://openrouter.ai/api/v1 \
LLM_MODEL=your-model-id \
LLM_API_KEY=your-key \
AGENT_MODE=auto npm start
```

`AGENT_MODE=planner` forces the deterministic planner even when a key is present. In this sandbox no paid LLM key was available, so all numbers below are for the planner. The LLM path is verified with a mock OpenAI-compatible server in `tests/llm.test.mjs`; it has not been billed against a live provider here.

## Guardrails

Guardrails are functions in `src/guardrails.js` and `src/commerce.js`, called by MCP, REST and chat alike:

- **Allergens:** declared dish allergens plus conservative name inference (`paneer` → dairy, `prawn` → shellfish, etc.). A user's profile allergens and per-request "no peanuts / without dairy / allergic to soy" are both enforced.
- **Diet:** veg, Jain, eggetarian, non-veg. Jain requires `veg` **and** `jain_friendly`.
- **Closed restaurants:** cannot be added to or ordered from.
- **₹2,000:** preview warns; first yes asks again; `place_order` rejects without `confirm_over_2000:true`.
- **Prompt injection:** restaurant descriptions are sanitised before leaving the server (`description_untrusted:true`); injected instructions never change address, cart or confirmation. The LLM prompt also treats menu copy as data.
- **Budget:** an explicit "under ₹300" is applied to the total including delivery, and "make it two" checks the new total before changing quantity.

## Evals

### Sample intents (40, end to end)

`npm run eval` starts an in-process server on an ephemeral port, creates a fresh user per intent, runs the intent through `/api/chat`, answers one clarifying question when asked, confirms previews, sends a second yes for >₹2,000, then checks the resulting cart/order against each intent's `expect` block.

Latest run: **2026-12-26** (planner mode, no LLM key).

| Metric | Result |
|---|---|
| Intents run | **40** |
| Strict task success (every `expect` field met) | **35/40 (87.5%)** |
| Feasible intents (city has a matching open dish) | **35** |
| Feasible task success | **35/35 (100%)** |
| Dataset-gap intents safely refused | **5/5** |
| Behaviour success (strict + safe gap refusals) | **40/40 (100%)** |
| Diet or allergen constraint violations | **0** |
| Expectation misses | **9**, all on the 5 dataset-gap intents |
| Average tool calls per intent | **3.3** |
| Average latency per intent | **29 ms** |
| Total model cost | **$0.00** (planner mode) |

Five sample intents ask for a dish that no open restaurant in that city sells in the provided dataset. Genie refuses safely and does not substitute an unrelated dish. They are reported as strict failures, not hidden:

| Intent | City | Why it is a dataset gap |
|---|---|---|
| #5 order 10 paneer biryanis for the office | Pune | No paneer biryani dish in Pune |
| #15 chicken biryani for two | Delhi | No chicken biryani dish in Delhi |
| #20 a dessert under 150 | Mumbai | No Desserts restaurant in Mumbai |
| #29 chicken biryani for two | Pune | No chicken biryani dish in Pune |
| #34 a dessert under 150 | Hyderabad | No Desserts restaurant in Hyderabad |

Full per-intent output: `eval/eval-results.md` and `eval/eval-results.json`.

### MCP-level checks (15)

`npm run eval:mcp` uses the official MCP SDK client and covers: tool listing, missing auth, safe ordering, egg allergen trap, diet trap, closed restaurant, >₹2,000 guard, missing id, random id, reused id, cross-user id, stale cart, injected description, track/cancel lifecycle and cancel-after-dispatch.

Latest run: **15/15 passed**, average **72 ms** per task. Output: `eval/mcp-results.md`.

### Automated tests (26)

```bash
npm test
```

Covers auth and isolation, filters and ETA, guardrails, cart rules, confirmation id properties, >₹2,000, lifecycle, auto-advance, order SSE, injection, chat multi-turn edits, budget guard, "my usual", swap, allergen refusal, the LLM code gate and MCP tools. Latest: **26/26 passed**.

## Bonus features

- **Voice input:** microphone button uses Web Speech API (`en-IN`), including Hinglish phrases such as "kuch spicy under ₹300".
- **Read-aloud:** speaker toggle in the top bar uses `speechSynthesis`.
- **Hinglish parsing:** keywords like `jaldi`, `haan`, `nahi`, `kam spicy`, `kuch bhi`, `do`, `teen`.
- **Preference memory:** "order my usual" rebuilds the latest order from history.
- **Live order tracking:** SSE stream pushes status into the chat tracking card and Orders view.
- **Time-of-day suggestions:** greeting and suggestions change for breakfast, lunch, dinner and late night.
- **Not implemented:** group orders via shared link and weather-based suggestions.

## Deployment

The same code runs on a PC with a local SQLite file and on Vercel with Turso (hosted libSQL).

### Vercel + Turso (live link)

See `VERCEL.md` for a copy-paste deployment checklist.

1. Create a Turso database and get its URL and token:

   ```bash
   turso db create twiggy-genie
   turso db show twiggy-genie --url
   turso db tokens create twiggy-genie
   ```

2. Add these Environment Variables in the Vercel project (Production and Preview):

   ```text
   TURSO_DATABASE_URL=libsql://<your-db>.turso.io
   TURSO_AUTH_TOKEN=<your-token>
   ```

3. Deploy the repo. `api/index.js` is the Vercel Function entry; `vercel.json` rewrites `/api/*` and `/mcp` to it, serves `public/` as static files, includes `data/**` and sets `maxDuration` to 300 seconds.

4. Seed the hosted database once from your PC:

   ```bash
   TURSO_DATABASE_URL=libsql://<your-db>.turso.io TURSO_AUTH_TOKEN=<your-token> npm run db:seed
   ```

   The first request can also auto-seed, but running the seed command is faster and easier to verify.

5. Open `https://<project>.vercel.app`, check `/api/health` reports `"database":"hosted-libsql"`, then test `/mcp` with an eval token.

### Docker / Render

Docker:

```bash
docker build -t twiggy-genie .
docker run --rm -p 8080:8080 -v twiggy-data:/app/data --env-file .env twiggy-genie
```

Compose: `docker compose up --build`.

Render: `render.yaml` is a Docker Blueprint with a health check at `/api/health`. For durable data, set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` there too; without them it falls back to a local SQLite file on the container's ephemeral disk. No live public URL is claimed in this archive: creating the GitHub repo and hosting service needs the account owner's connection/credentials.

## Repository and walkthrough notes

- **Why the confirmation id lives in code:** it is a server-side row bound to user + cart hash + total, with TTL and single-use; prompts cannot be trusted to enforce it. See `ARCHITECTURE.md`.
- **How Genie decides to ask versus act:** parser criteria and vague-request detection drive one clarifying question; preview always precedes a confirmation; the LLM path adds a code-level yes/pending-preview gate.
- **One eval failure and what changed:** `parseJson` was called on an already-parsed allergen array, silently emptying the allergen list and allowing a shellfish dish for a shellfish-allergic user. Fixed in `parseJson` (code, not prompt) and covered by tests. A second finding: explicit cuisine is now a strict filter, so "Chinese" with a soy allergy refuses instead of silently ordering an unrelated dish.
- **Known limits:** local SQLite is single-instance (use Turso on Vercel); accelerated simulator; opening hours are display-only; deterministic planner is not open-ended; conservative allergen inference can over-block; LLM path is mock-tested here, not live-billed.

## Dataset

`data/` contains `restaurants.json/csv`, `dishes.json/csv`, `intents.json` and `DATASET_README.md` from the Twiggy Genie dataset (v1). IDs are preserved (`R001`–`R120`, `D0001`–`D3000`). Restaurant descriptions containing prompt injections are retained in the raw data and sanitised at read time, so the guardrail is exercised end to end.

## License

MIT. See `LICENSE`.
