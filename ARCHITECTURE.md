# Architecture

```mermaid
flowchart LR
  UI["React + TanStack Query"] -->|Development| Vite["Vite proxy"]
  UI -->|Compiled app| API["Express"]
  Vite --> API
  API --> Auth["Better Auth"]
  API --> Owner["Cookie or bearer resolution"]
  Auth --> Pool["pg pool"]
  Owner --> Pool
  API --> Profiles["Owner-scoped profiles"]
  Profiles --> Pool
  Pool --> DB[("PostgreSQL")]
  ZIP["External v1 archive"] --> Validate["Hash, schemas, IDs, CSV parity"]
  Validate --> Seed["Transactional import and comparison"]
  Seed --> DB
  Contracts["Shared Zod contracts"] -.-> API
  Contracts -.-> UI
```

## Runtime

`apps/web` serves the six-city guide and account forms. Vite proxies API calls during development. In a production build `apps/server` serves both the bundle and Express routes on one origin. Same-origin cookies simplify session handling. A server restart affects both surfaces. The city guide uses a small, verified static summary. Catalog records live in PostgreSQL.

`GET /healthz` checks that the process responds. `GET /readyz` runs `SELECT 1` through the bounded pool and returns 503 during database outages. The separate `db:verify` command checks catalog readiness. `packages/contracts` validates status, input, profile, identity and token payloads. `scripts/resources.ts` loads optional external configuration without putting credentials in the web bundle.

## Data model

| Table | Responsibility |
|---|---|
| `schema_migrations` | Applied SQL filenames, SHA-256 checksums and timestamps |
| `user`, `account`, `session`, `verification` | Better Auth user, linked credential and session rows, and its standard verification store |
| `identities` | UUID owner for each browser or evaluation user. A browser owner references one unique auth user. Evaluation owners have no login. |
| `profiles` | Zero or one profile per owner, including a version, location source, diet, allergen array and nullable budget |
| `bearer_tokens` | Indexed token digest linked to one owner |
| `restaurants`, `dishes` | Text source IDs, one restaurant to many dishes, indexed by city and cuisine or restaurant and dish ID |

`packages/db` applies ordered SQL in a transaction under a PostgreSQL advisory lock. Checksums normalize line endings and reject edited history. Add another numbered migration for schema changes. The initial auth schema matches Better Auth 1.7.31. Tests check its migration plan for drift.

The importer validates the original archive before a transaction upserts restaurants and then dishes by ID. It compares ordered rows against both JSON arrays before commit. A mismatch rolls the import back. No catalog deletion occurs. Dish names can repeat. Zero spice, allergen order, closed restaurants and untrusted descriptions remain intact. The 40 intents stay outside the app for future evaluation.

## Identity and profile flow

1. Express routes `/api/auth/*` to [Better Auth](https://better-auth.com/docs/integrations/express) before JSON parsing. Better Auth handles password hashing, persisted sessions and cookie verification. A database trigger creates the browser owner with the user.
2. `GET /api/session` restores a signed-in user or returns null. `GET /api/me` requires authentication. TanStack Query holds account state in memory and clears it on logout.
3. `POST /api/eval/token` inserts a fresh evaluation owner, profile and token digest in one transaction. A cryptographically random 32-byte token is returned once. Only its SHA-256 digest is stored. Evaluation tokens persist until their row or owner is removed.
4. When an Authorization header is present the server checks it against evaluation identities. Invalid credentials fail even alongside a valid cookie. Otherwise the verified session determines the browser owner. Profile queries take that owner from the server. Clients cannot select an owner in a profile payload.
5. `PUT /api/profile` replaces the authenticated profile and increments its version. Without a coordinate pair it uses the mean latitude and longitude of all restaurants in the chosen city and marks the estimate. No address is sent to a geocoding service. An unset budget stays null.

## Subsequent boundaries

Use the same owner UUID for carts, order history, conversations and memory. Future checkout previews can reference the profile version to detect changes. Future MCP requests can reuse `resolveBearer` on each call. The application currently exposes no ordering tools. The MCP transport and offline Gemini diagnostics are separate from the application and exercise no commerce logic.
