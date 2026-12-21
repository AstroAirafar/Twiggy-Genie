# Twiggy Genie

A six-city food guide built with React, Express and PostgreSQL. Choose a city to see the cuisine breakdown, or open the status dialog to check API and database connectivity.

## Setup

Use Node.js 26.13.0, npm 11 and a running PostgreSQL database. Run commands from the repository root. In PowerShell, `npm.cmd` also works when script execution is restricted.

1. Install all four workspaces with `npm ci`.
2. Set `DATABASE_URL` to a PostgreSQL connection string in the shell or hosting environment. The current build needs only permission to connect and run `SELECT 1`. No migrations or seed are required.
3. Run `npm run dev` and open [the development app](http://127.0.0.1:5173). The API listens on port 3000 by default. Stop with Ctrl+C.
4. For production, run `npm run build` followed by `npm start`. Express serves the [compiled app](http://127.0.0.1:3000) and API together.

See [.env.example](.env.example) for settings. Environment variables take precedence. An optional external `.env` can live in `Local/environment` under the directory specified by `TWIGGY_RESOURCES` (default `../Resources`). A standalone checkout works with shell variables alone. `HOST` defaults to `127.0.0.1`, `PORT` to 3000 and `MODEL_ID` to `gemini-3.5-flash-lite`. Keep credentials outside version control.

## Verification

| Command | Scope |
|---|---|
| `npm run typecheck` | Strict TypeScript checks |
| `npm test` | Configuration, HTTP responses, simulated database failure and real connectivity |
| `npm run data:verify` | All six source files, CSV parity, original IDs, menu relationships and city totals |
| `npm run check:mcp` | Local Streamable HTTP discovery and typed ping |
| `npm run check:gemini` | Offline tool declaration and simulated response stream |
| `npm run test:browser` | Production desktop and mobile flows after building. Set `TEST_MODE=dev` for development. |

For dataset verification, set `DATASET_PATH` to the [original v1 ZIP](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip). Otherwise the verifier looks under `Dataset` in the external resource directory. It checks 120 restaurants, 3,000 dishes and 40 sample intents without writing to PostgreSQL.

Browser tests use Edge on Windows and Chromium elsewhere. On Linux, run `npx playwright install --with-deps chromium` first. Keep ports 3100 and 5173 free during browser tests. CI supplies PostgreSQL, downloads the archive into temporary storage and runs the same checks.

## Feature status

The city preview, service status and database check are available. Accounts, ordering, authenticated MCP and chat are pending. There are no test logins, evaluation tokens or measured ordering results yet.

To inspect the standalone transport diagnostic, run `npm run check:mcp -- --serve`, connect MCP Inspector to the printed Streamable HTTP URL and call `ping`. The diagnostic has no commerce data. The application routes `POST /api/eval/token` and `/mcp` are reserved for later implementation. The offline Gemini check needs no key. The optional `--live` probe requires an authorized `GEMINI_API_KEY`.

## AI usage log

On 22 December 2026, Codex assisted with the TypeScript foundation, original SVG illustrations, dependency checks, automated tests, documentation and workspace reorganization. Verification covered a clean install, production build, local PostgreSQL, desktop and mobile flows and offline compatibility checks.

See [ARCHITECTURE.md](ARCHITECTURE.md) for component boundaries and data flow.
