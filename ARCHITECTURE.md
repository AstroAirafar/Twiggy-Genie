# Architecture

## Current system

```mermaid
flowchart LR
  Browser["React and TanStack Query"] -->|Development| Vite["Vite proxy"]
  Vite --> API["Express"]
  Browser -->|Production| API
  API -->|Static files| Web["Compiled React app"]
  API -->|Readiness| Pool["pg pool"]
  Pool -->|SELECT 1| DB[("PostgreSQL")]
  Contracts["Shared Zod schemas"] -.-> API
  Contracts -.-> Browser
  Archive["External dataset ZIP"] --> Verify["Read-only verifier"]
  Verify -->|Checks| Cities["City summary in web bundle"]
```

| Workspace | Responsibility |
|---|---|
| `apps/web` | City selection, static cuisine counts, service status and retry controls |
| `apps/server` | Configuration validation, HTTP endpoints, production assets and shutdown |
| `packages/contracts` | Runtime validation of the status responses on both sides |
| `packages/db` | Bounded PostgreSQL pool and connectivity probe |

Vite proxies same-origin requests during development. In production one Express process serves both the web bundle and the API. This simplifies routing and future session cookies, although both surfaces share one process and restart together.

`GET /healthz` returns 200 when Express can respond. `GET /readyz` queries PostgreSQL and returns 200 when connected or 503 on failure. The UI can retry without exposing a connection string. Unknown routes return a JSON 404.

## Configuration and verification

The application reads environment variables. `scripts/resources.ts` optionally loads a local environment file from an external directory. The browser receives only the status responses and static city totals. `scripts/verify-data.ts` compares the totals with the original dataset, validates CSV and JSON equivalence and checks sample intent shapes from `evals/`. The archive is unnecessary at application runtime.

The MCP and Gemini probes run separately from the main server. The MCP check exercises a real local SDK client and server. The default Gemini check exercises SDK serialization and stream decoding against a local fixture. Provider access and production ordering require separate verification.

## Data model and planned boundaries

Phase 1 creates no application tables. The static guide groups restaurant counts by city and cuisine. It uses the verified relationship of 25 dishes per restaurant.

The planned catalog preserves restaurant and dish IDs in a one-to-many relationship. Profiles, carts and orders will have explicit owners. A cart line will reference a dish ID, while a placed order will retain a priced snapshot. A preview will reference one owner and one basket version. PostgreSQL transactions will support single-use confirmation and durable order status changes.

The web agent and independent MCP clients will reach the same commerce functions through authenticated Streamable HTTP. This keeps pricing and ordering rules consistent across clients. The extra transport step makes end-to-end interoperability testable.
