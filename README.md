# Twiggy Genie

A six-city food guide with a PostgreSQL catalog, email and password accounts, personal delivery and food preferences, and independent evaluation identities. Ordering, the application MCP endpoint and Genie conversations are planned.

## Run locally

Use Node.js 26.13.0, npm 11 and PostgreSQL 18. Run commands from the repository root. PowerShell users can substitute `npm.cmd` for `npm`.

1. Run `npm ci`. Use a database where the application can create tables, types, indexes, a function and a trigger.
2. Set `DATABASE_URL` and a private `BETTER_AUTH_SECRET` of at least 32 characters. See [.env.example](.env.example) for a generation command. Keep the same secret across restarts.
3. Set `DATASET_PATH` to the [original v1 ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). The default is `Dataset/1797832421911-twiggy_genie_v1.zip` under the external resources directory.
4. Run `npm run db:migrate`, `npm run db:seed` and `npm run db:verify`. Repeating these commands preserves user data.
5. Start `npm run dev` and open [the development app](http://127.0.0.1:5173). For a compiled build, stop development, run `npm run build` and then `npm start`. Express serves the [web app and API](http://127.0.0.1:3000) together.

Shell variables take precedence. An optional external file can live at `Local/environment/.env` under `TWIGGY_RESOURCES` (default `../Resources`). The app runs with shell variables alone. `HOST` and `PORT` default to `127.0.0.1` and `3000`. For an HTTPS host set `BETTER_AUTH_URL` to the public origin. The archive is only needed for seeding, verification and tests.

## Try an account

Choose **Sign up** with a disposable email and a password of at least eight characters. There are no shared logins. Save a city, address, diet, allergens and optional rupee budget. Supply both coordinates, use browser location or leave both blank for a labelled city estimate. Open **My profile** to edit. Refresh, log out and log in to check persistence.

## Evaluation contract

Send `POST /api/eval/token` without cookies. Every successful call creates a new identity and returns exactly `{"token":"..."}`. Use the token as a bearer credential on `GET /api/me` to inspect the profile. Each token is private.

```powershell
$base = 'http://127.0.0.1:3000'
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$result = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body $body
Invoke-RestMethod -Uri "$base/api/me" -Headers @{Authorization = "Bearer $($result.token)"}
```

Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`. Supply one of the six catalog cities and an allergen array, which may be empty. Omitted budgets remain unset. `GET /api/profile` and `PUT /api/profile` read and replace only the authenticated profile. The bearer resolver is ready to reuse when `/mcp` is implemented.

## Verification

| Command | Scope |
|---|---|
| `npm run verify` | Build, migrate, verify sources, seed, compare, backend tests, offline probes and production browser tests |
| `npm run typecheck` | Strict TypeScript checks |
| `npm run data:verify` | ZIP digest, JSON and CSV parity, IDs, menus, city totals and 40 original sample intents |
| `npm run db:verify` | Every restaurant and dish field in PostgreSQL against the source JSON |
| `npm test` | Fresh database, migrations, seeding, authentication, ownership, profiles, evaluation and health checks |
| `npm run test:browser` | Built app in desktop, tablet and mobile viewports. Set `TEST_MODE=dev` for Vite. |
| `npm run test:restart` | Optional Windows check for the managed local preview on port 4173. Briefly restarts the sibling local PostgreSQL installation. |
| `npm run check:mcp` | Separate local Streamable HTTP discovery and typed ping |
| `npm run check:gemini` | Offline function declaration and simulated stream with the Gemini SDK |

Use a local test role with `CREATEDB` for backend and browser tests. Both suites create and drop their own randomly named databases. Use Edge on Windows or install Chromium elsewhere with `npx playwright install --with-deps chromium`. Keep port 3100 free for production tests and 3000 and 5173 for development. CI supplies PostgreSQL, a disposable secret and the archive. The optional MCP Inspector diagnostic is `npm run check:mcp -- --serve`. The optional live Gemini probe needs an authorized `GEMINI_API_KEY`.

## AI usage log

- 22 December 2026, Phase 1. Codex assisted with workspace setup, illustrations, dependency checks, tests, documentation and resource separation.
- 22 December 2026, Phase 2. Codex assisted with migrations, catalog comparison, Better Auth, user profiles, token resolution, UI and local verification. The Gemini check used an offline fixture. Ordering evaluations remain pending.

See [Architecture](ARCHITECTURE.md) for data flow and trade-offs.
