# Deploying Twiggy Genie on Vercel

The same code runs locally with a SQLite file and on Vercel with Turso (hosted libSQL).

## 1. Create a Turso database

```bash
turso db create twiggy-genie
turso db show twiggy-genie --url
turso db tokens create twiggy-genie
```

Copy the `libsql://...` URL and the token.

## 2. Add Vercel environment variables

In Vercel → Project → Settings → Environment Variables, add for Production and Preview:

```text
TURSO_DATABASE_URL=libsql://<your-db>.turso.io
TURSO_AUTH_TOKEN=<your-token>
```

Optional:

```text
AGENT_MODE=auto
LLM_BASE_URL=https://openrouter.ai/api/v1
LLM_MODEL=<model>
LLM_API_KEY=<key>
```

## 3. Deploy

Connect the GitHub repo to Vercel, or from the repo root:

```bash
npx vercel --prod
```

The repository already contains:

- `api/index.js` — Vercel Function entry exporting the Express app
- `vercel.json` — sets `framework: null` (so Vercel does not auto-detect `src/app.js` as an Express entry), rewrites `/api/*` and `/mcp` to `api/index.js`, includes `data/**`, and sets `maxDuration` to 300 seconds
- `public/` — static Genie web app
- `src/db.js` — libSQL client: local `file:` URL on a PC, `libsql://` URL on Vercel

## 4. Seed the hosted database once

From your PC:

```bash
TURSO_DATABASE_URL=libsql://<your-db>.turso.io \
TURSO_AUTH_TOKEN=<your-token> \
npm run db:seed
```

PowerShell:

```powershell
$env:TURSO_DATABASE_URL="libsql://<your-db>.turso.io"
$env:TURSO_AUTH_TOKEN="<your-token>"
npm run db:seed
```

The first request can auto-seed if the database is empty, but the seed command is faster and easier to verify.

## 5. Verify

- Open `https://<project>.vercel.app` in an incognito window.
- `GET /api/health` should include `"database":"hosted-libsql"`, 120 restaurants and 3,000 dishes.
- `POST /api/eval/token` should return a token.
- Use that token against `https://<project>.vercel.app/mcp`.
- Test one chat order, preview and yes.

## Local PC

No database setup is required locally:

```bash
npm install
npm start
```

`src/db.js` uses `file:./data/twiggy.db` when `TURSO_DATABASE_URL` is empty. Delete `data/twiggy.db*` and restart for a clean local database.
