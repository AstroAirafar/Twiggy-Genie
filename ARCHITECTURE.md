# Architecture

```mermaid
flowchart LR
  UI["React + TanStack Query"] -->|Development| Vite["Vite proxy"]
  UI -->|Compiled app| API["Express"]
  Vite --> API
  Client["Official MCP client or Inspector"] -->|Streamable HTTP /mcp| API
  API --> Bearer["Resolve external or local bearer"]
  Owner --> Genie["Genie controller and conversation state"]
  Genie --> Pool
  UI <-->|Editable draft and complete replies| Speech["Browser speech services"]
  Genie --> Context["Language filters + contextual ranking"]
  Context -->|City only| Weather["Open-Meteo"]
  Owner --> Groups["Group membership, cart and review"]
  Groups --> Context
  Groups --> Commerce
  Groups --> Pool
  DB -->|Group invalidations| Groups
  Groups -->|Authenticated SSE| UI
  Genie --> Recall["Delivered personal meals and own contributions"]
  Recall --> Pool
  Genie <-->|Streamed model parts and function results| Vertex["Vertex AI Gemini"]
  Genie -->|Scoped SDK client| Client
  Bearer --> Tools["Request-scoped MCP tools"]
  Tools --> Commerce
  API --> Auth["Better Auth"]
  API --> Owner["Cookie or bearer resolution"]
  Auth --> Pool["pg pool"]
  Owner --> Pool
  API --> Commerce["Catalog, cart and checkout"]
  Commerce --> Pool
  Simulator["Order simulator"] --> Pool
  API --> Profiles["Owner-scoped profiles"]
  Profiles --> Pool
  Pool --> DB[("PostgreSQL")]
  DB -->|NOTIFY after commit| Listener["Shared order listener"]
  Owner --> Stream["GET /api/orders/stream"]
  Listener --> Stream
  Stream -->|Read durable events| Pool
  Stream -->|SSE| UI
  ZIP["External v1 archive"] --> Validate["Hash, schemas, IDs, CSV parity"]
  Validate --> Seed["Transactional import and comparison"]
  Seed --> DB
  Contracts["Shared Zod contracts"] -.-> API
  Contracts -.-> UI
```

## Runtime

`apps/web` serves the guide, account forms and a manual ordering interface. Vite proxies API calls during development. In a production build `apps/server` serves both the bundle and Express routes on one origin. Same-origin cookies simplify session handling. A server restart affects both surfaces. The city guide uses a small, verified static summary. Catalog records live in PostgreSQL.

`GET /healthz` checks that the process responds. `GET /readyz` checks the migration 007 marker and the final catalog dish through the bounded pool and returns 503 during database outages. The separate `db:verify` command checks catalog readiness. `packages/contracts` validates status, input, profile, identity and token payloads. `scripts/resources.ts` loads optional external configuration without putting credentials in the web bundle.

## Proposed Cloud Run deployment

```mermaid
flowchart TB
    Commit["Reviewed Git commit"] --> Build["Cloud Build"]
    Build --> Image["Artifact Registry digest"]
    Image --> Job["One-task preparation job"]
    Image --> Web["Cloud Run service • one HTTPS origin"]
    Archive["Pinned v1 archive"] --> Job
    Secrets["Secret Manager"] --> Web
    Secrets --> Job
    Browser["React browser"] <-->|"HTTPS, NDJSON, SSE"| Web
    External["Independent MCP clients"] <-->|"Streamable HTTP"| Web
    Web <-->|"Attached identity and ADC"| Model["Vertex AI Gemini"]
    Web -->|"City only"| Conditions["Open-Meteo"]
    Job -->|"DDL and verified import"| SQL[("Cloud SQL PostgreSQL")]
    Web <-->|"Unix socket, pool and LISTEN"| SQL
```

[Deployment](DEPLOYMENT.md) defines the image, job, origins, credentials and sizing. Each replica binds to the injected port on all interfaces. It creates a single pool, a simulator and at most one dedicated listener per event topic. Connection failures invalidate the affected streams. Browser reconnection opens a fresh subscription and reads committed state. Normal requests can land on any replica. The short-lived internal MCP credential is the exception. Genie invokes the same process over loopback and destroys its grant on completion. No caller needs affinity across requests.

A process accepts up to 120 new evaluation profiles per minute by default. Authenticated chat turns and group suggestions share a 60 per user and 600 per process minute limit. Each fixed window is local and bounds its own counters. Rate limiting complements provider quotas. It cannot guarantee a bill across replicas. Trusted external browser origins for MCP are opt-in and have no effect on cookie authentication. The configured public HTTPS origin selects Secure cookies even when the proxy terminates TLS. Client-supplied forwarding headers cannot change that origin.

The job verifies the archive before changing schema. It serializes migration transactions and uses a second transaction for seeding. A failed import can leave a migrated database, so require a successful job and the read-back comparison before serving traffic. A database-backed schedule makes duplicate simulator ticks safe. A warm instance with continuous CPU minimizes delays. SIGTERM stops scheduling and accepting connections. Short requests get five seconds to drain before remaining sockets close and listeners release. Pool shutdown has an overall nine-second process deadline. Interrupted clients must reread authoritative state before attempting another write.

## Data model

| Table | Responsibility |
|---|---|
| `schema_migrations` | Applied SQL filenames, SHA-256 checksums and timestamps |
| `user`, `account`, `session`, `verification` | Better Auth user, linked credential and session rows, and its standard verification store |
| `identities` | UUID owner for each browser or evaluation user. A browser owner references one unique auth user. Evaluation owners have no login. |
| `profiles` | Zero or one profile per owner, including a version, location source, diet, allergen array and nullable budget |
| `bearer_tokens` | Indexed token digest, owner, issuance time and fixed expiry |
| `carts`, `cart_items` | One versioned cart per identity. Each dish appears once per cart, with a line UUID and quantity. |
| `order_previews` | Confirmation UUID, owner and cart foreign key, versions, priced JSON snapshot, expiry, challenge, refusal and consumption state |
| `orders`, `order_items` | One order per confirmation, destination snapshot, original quantities and prices, current status, next deadline and persisted step length |
| `meal_groups`, `group_members`, `group_lines` | Organizer and invite lifecycle, membership and attributed contributions |
| `order_events` | Ordered timeline with a unique row per order and status |
| `restaurants`, `dishes` | Text source IDs, one restaurant to many dishes, indexed by city and cuisine or restaurant and dish ID |

`packages/db` applies ordered SQL in a transaction under a PostgreSQL advisory lock. Checksums normalize line endings and reject edited history. Add another numbered migration for schema changes. The initial auth schema matches Better Auth 1.7.31. Tests check its migration plan for drift.

The importer validates the original archive before a transaction upserts restaurants and then dishes by ID. It compares ordered rows against both JSON arrays before commit. A mismatch rolls the import back. No catalog deletion occurs. Dish names can repeat. Zero spice, allergen order, closed restaurants and untrusted descriptions remain intact. The initialization job also validates the 40 sample intents. The HTTP server needs neither the archive nor the examples.

```mermaid
erDiagram
    USER ||--o{ SESSION : authenticates
    USER o|--|| IDENTITY : maps
    IDENTITY ||--o{ BEARER_TOKEN : owns
    IDENTITY ||--o| PROFILE : configures
    IDENTITY ||--o| CART : edits
    CART ||--o{ CART_ITEM : contains
    RESTAURANT ||--|{ DISH : serves
    DISH ||--o{ CART_ITEM : prices
    CART ||--o{ PREVIEW : snapshots
    PREVIEW ||--o| CUSTOMER_ORDER : authorizes
    CUSTOMER_ORDER ||--|{ ORDER_ITEM : freezes
    CUSTOMER_ORDER ||--|{ ORDER_EVENT : advances
    IDENTITY ||--o{ THREAD : owns
    THREAD ||--o{ TURN : records
    IDENTITY ||--o{ GROUP_MEMBER : participates
    MEAL_GROUP ||--|{ GROUP_MEMBER : includes
    GROUP_MEMBER ||--o{ GROUP_LINE : contributes
    MEAL_GROUP o|--o| CUSTOMER_ORDER : combines
```

## Identity and profile flow

1. Express routes `/api/auth/*` to [Better Auth](https://better-auth.com/docs/integrations/express) before JSON parsing. Better Auth handles password hashing, persisted sessions and cookie verification. A database trigger creates the browser owner with the user.
2. `GET /api/session` restores a signed-in user or returns null. `GET /api/me` requires authentication. TanStack Query holds account state in memory and clears it on logout.
3. `POST /api/eval/token` inserts a fresh evaluation owner, profile and token digest in one transaction. A cryptographically random 32-byte token is returned once. Only its SHA-256 digest is stored alongside the owner, issuance time and deadline.
4. When an Authorization header is present the server checks it against evaluation identities. Invalid credentials fail even alongside a valid cookie. Otherwise the verified session determines the browser owner. Profile queries take that owner from the server. Clients cannot select an owner in a profile payload.
5. `PUT /api/profile` replaces the authenticated profile and increments its version. Without a coordinate pair it uses the mean latitude and longitude of all restaurants in the chosen city and marks the estimate. No address is sent to a geocoding service. An unset budget stays null.

### Evaluation token lifetime

Issuance sets `expires_at` from PostgreSQL time plus `EVAL_TOKEN_TTL_SECONDS`, a positive 32-bit integer with a one-day default. REST, SSE and MCP compare the stored value strictly against database time. Use never extends it. Other replicas and later settings cannot shorten or reactivate an existing token. Migration 007 retires legacy evaluation credentials because their original setting cannot be reconstructed. Identity, profile, order, group and conversation rows are retained.

Protected HTTP and MCP requests reject an expired bearer with HTTP 401, even when a valid browser cookie accompanies it. An open tracking stream uses the same resolver before each batch and on idle heartbeats. Expiry leaves all customer records intact. A new token request creates a separate identity. Better Auth sessions, internal request-scoped MCP grants and checkout confirmation deadlines have independent lifecycles.

```mermaid
sequenceDiagram
    participant C as Evaluator
    participant E as Express
    participant D as PostgreSQL
    participant M as MCP
    C->>E: POST /api/eval/token with profile
    E->>D: Create owner, profile, digest and deadline atomically
    E-->>C: Raw bearer once
    C->>M: Discover or call with Authorization
    M->>D: Resolve digest, evaluation owner and deadline
    alt Missing or expired
        M-->>C: HTTP 401
    else Valid
        M->>D: Typed commerce operation for this owner
        M-->>C: Structured result or business error
    end
```

## Commerce and checkout

Migration `004_commerce.sql` adds the six commerce tables. The HTTP adapter validates shared contracts and derives the owner using the existing session or bearer resolver. Service functions in `apps/server/src/commerce/` accept a database connection, owner ID and typed inputs. Their return values and errors are independent of Express. MCP calls the same services after bearer authentication.

Catalog queries join restaurants and dishes by source ID. PostgreSQL narrows by city and availability or a menu ID. A city has 500 dishes in v1, so normalized name matching, ETA and combined eligibility checks run over a bounded set in TypeScript. Search omits incompatible dishes. Menus annotate them. Raw descriptions stay in the database. Only structured fields determine eligibility. Vegetarians allow veg, Jain users require Jain-friendly veg, eggetarians allow veg and egg and nonvegetarians allow all three categories. Allergen exclusions always apply separately.

The distance calculation uses a 6,371 km Earth radius. Each line ETA is `prep_minutes + ceil(distance_km × 60 / 20)`. Cart ETA is the maximum. Prices come from the current catalog. Quantity times unit price gives the line total. Orders have no extra charges. A profile budget conflict requires explicit clarification at preview. An order limit applies to the full cart and persists through edits.

### Consistency and replay

1. An owner-scoped cart row lock serializes edits and placement. The service reads the profile and affected catalog rows under shared locks. Edits are provisional until the full projected cart passes validation. Rollback restores failed swaps and versions.
2. Preview stores the priced cart, versioned profile, destination and an application-generated random UUID for ten minutes. It creates no order.
3. Placement locks the cart and owner's preview, checks expiry, rejection and consumption, then recomputes totals, availability, diet, allergens, limits and ETA. The stored snapshot must still match. Above ₹2,000 the first request produces one preview-specific second token. Only a later valid response can place the order.
4. A conditional update consumes the confirmation inside the same transaction that inserts the order, item snapshots and first event and clears the cart. A unique confirmation constraint backs up the lock. A failed write rolls everything back.
5. A background loop locks due orders with `FOR UPDATE SKIP LOCKED` and replays elapsed transitions using persisted deadlines. Status and events commit together. Cancellation locks the same order, processes elapsed steps and stops future progression. Delivered and cancelled orders retain history. The browser follows durable event IDs through SSE and can also refresh on request.

The offline MCP and Gemini diagnostics remain separate from commerce. Delivery and group streams share the listener implementation.

```mermaid
flowchart TD
    Request["Chat, REST or MCP"] --> Filter{"Open, diet, allergens and budget?"}
    Filter -->|No| Stop["Refuse or clarify"]
    Filter -->|Yes| Cart["Versioned cart"]
    Cart --> Preview["Price and freeze owner, items, profile and ETA"]
    Preview --> Approve{"Explicit approval?"}
    Approve -->|No| Decline["Decline or edit"]
    Decline --> Cart
    Approve -->|Yes| Lock["Lock preview, check owner, reprice and validate deadline"]
    Lock -->|Stale or used| Stop
    Lock -->|Valid| High{"Total above INR 2000?"}
    High -->|No| Write["Consume once and create order atomically"]
    High -->|Yes| Again["Require second independent approval"]
    Again -->|Valid challenge and fresh checks| Write
    Write --> Event["Persist event and notify"]
    Event --> Sim["Locked scheduled transitions"]
    Sim --> SSE["SSE snapshot and live updates"]
    Sim --> Past["Delivered lines by contributor"]
    Past -->|Recheck before reuse| Filter
```

## MCP transport and tools

`application.ts` composes both adapters with one pool and one simulator interval. The Express handler at `/mcp` runs before static files and outside the REST JSON parser. The SDK reads the original request stream. `apps/server/src/mcp/transport.ts` checks the supplied origin, answers trusted preflights and resolves the bearer through `identity.ts`. Missing and invalid credentials yield HTTP 401 with a Bearer challenge. Browser sessions alone cannot call tools. This uses the competition token contract. There is no OAuth authorization server.

The [official TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) supplies the Node bridge and request-scoped handler. In [modern negotiation](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) the client discovers the server and uses versioned requests. [Legacy clients](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) initialize and send the initialized notification. The SDK handles framing and media types. This stateless endpoint accepts POST and returns 405 for a standalone GET stream or DELETE session request. Reconnecting with the same unexpired bearer recovers state through PostgreSQL. No session header or shared in-memory owner is needed.

`mcp/tools.ts` registers exactly eight tools per authenticated request. Each closure captures the resolved owner. `packages/contracts/src/mcp.ts` describes flat inputs and reuses the REST Zod schemas. The action-specific union rejects contradictory edits before the cart transaction. Menu filtering shares the catalog predicate with search. A menu without filters lists every variant and flags ineligibility. Search applies profile constraints first. The flat placement output documents optional fields and checks the exact discriminated result at runtime. Tools never return untrusted restaurant descriptions.

Successful results provide machine-readable data and equivalent text JSON. Inspector 2.20.0 validates structured results even when a call fails. Sending a business error object there breaks clients expecting a successful cart or order. Instead, failures use `isError` and JSON text with a validated code and message. Unexpected failures return a generic error. Malformed arguments can produce SDK validation text. Unknown tools raise a JSON-RPC error.

`mcp/client.ts` wraps the official client and Streamable HTTP transport, including credentials, discovery, structured data, tool errors, per-call elapsed time and disposal. One client belongs to one actor. Propagate transport failures to the caller. After an uncertain write, inspect state before submitting any new order. The Genie adapter uses a temporary owner-bound grant for this client.

`tests/mcp-fixture.ts` runs the production route composition over loopback on an isolated migrated, seeded PostgreSQL database. Tests compare REST and MCP results, inspect stored state and exercise failures and races. The rehearsal suite is locally designed. The 40 input translations in `evals/commerce.ts` are test fixtures only. The opt-in restart suite tests real processes and the running simulator.

## Genie

The web client posts a message or a typed button action to `POST /api/genie/:id`. `GET /api/genie` lists the owner's conversations and `POST /api/genie` creates one. `GET /api/genie/:id` loads the latest 50 completed turns and refreshes the cart over MCP. Application authentication and profile checks run before access. Private rows are scoped by owner. The production preview and development proxy expose the same routes.

### State and ownership

Migration `005_genie.sql` adds `genie_threads` with owner, title, revision and private JSON state, plus `genie_turns` with a unique owner/request pair, message, public result and measurements. A short transaction locks the thread and claims a revision before inference. An overlapping or replayed request for the same revision returns 409. The claim removes reusable approval state from the persisted thread until the transition completes. A conditional update prevents a slow result overwriting newer state. No database lock spans model calls. Reopening the thread reconciles profile and cart versions. Conversation data is durable and has no automatic retention limit. A killed process can leave a claimed turn without a result. Refresh the cart and check Orders before retrying an uncertain action.

`mcp/local.ts` gives the existing SDK client a random application-local bearer for this request and owner. It targets the Express listener's own loopback port. The grant is revoked in a finally block. An evaluation bearer on the external endpoint continues to use the normal identity resolver. Both paths execute the same eight tools and the same transactions. This design assumes loopback routing stays in the same server process. Browser cookies alone never grant access to `/mcp`.

### Model and tools

`model.ts` defines the provider boundary. `vertex.ts` lazily creates the Vertex client using ADC, the configured project, location and model. Each new MCP client discovers tools once. Its names, descriptions and input schemas become Gemini function declarations after unsupported annotations are removed. Original Zod input and output checks still run. The model receives the current message, up to five recent exchanges with truncated replies, relevant profile information, compact cart and up to eight candidate options. The UI can show an entire 25-item menu. Server state preserves the displayed order for references. Catalog descriptions never enter this path.

The provider streams candidates, retains the original structured parts and [thought signatures](https://cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures) only inside the current tool loop and pairs responses with each call by name and ID. Private reasoning stays out of the UI and database. The controller processes dependent calls in order with a six-round bound, suppresses duplicate searches and repeated writes to the same target, and returns structured observations or errors. Each model stream has a request timeout and an abort deadline. Transport errors on writes lead to a read or explicit recovery guidance.

`intent.ts` normalizes common spellings and price boundaries. `controller.ts` resolves ordinals against actual displayed choices and edits against real cart lines. An ambiguous quantity or request without a usable preference gets one question with tools withheld. A less-spicy swap checks the current menu, requests lower spice and retains quantity. A structured diet, spice or cuisine filter takes precedence over a redundant name search. An empty explicit search asks permission before broadening. A single explicit ID and quantity constrain add proposals. A direct cart question refreshes MCP state before inference. A single tracking lookup returns the authoritative tool status without another model round. The streaming adapter holds an initial punctuation fragment until meaningful text arrives. Gemini selects proposals. Commerce enforces eligibility, limits, versions and availability. An unfulfilled request can yield an empty result, an explanation or a request for clarification.

### Checkout and streaming

`operations.ts` validates and calls MCP. Only the application owns the preview ID and second challenge. A model proposal to place an order is refused. A separate affirmative message or button applied to the pending preview invokes `place_order`. A refusal retires the preview. An edit replaces it. A saved budget conflict needs permission to preview an overrun. That permission does not approve placement. `RECONFIRM_REQUIRED` issues a new question and requires a new human response. The UI shows the order only from the validated result.

The response is newline-delimited JSON over a streaming fetch. Events include `accepted`, `started`, `tool`, `result`, `choices`, `cart`, `review`, `order`, `text`, `error` and `done`. The React client decodes complete records across network chunks, updates the draft and cart, then merges the saved turn. The stream carries summaries and safe arguments. Confirmation values, line IDs in traces and provider headers are withheld. Stopping a response aborts the browser request. Already committed writes survive. The manual ordering page remains independent of provider availability.

Each turn records provider model, attempted and metered calls, reported input, candidate, cached, thought, tool prompt and total tokens, provider errors, MCP call count and cumulative time, first tool or text event, first text and controller completion in milliseconds. The clock starts at controller entry after discovery and excludes request setup, final persistence and browser paint. Initial thread loads and refresh reads are separate from turn counts. A missing usage report is distinguishable via the metered-call count. Pricing is external and no invoice is inferred from the database.

## Returning customers

The authenticated Genie route supplies a history reader bound to its own identity. It runs only for a memory request or a follow-up selection. `commerce/preferences.ts` joins delivered orders to their unique delivery event and items, selecting original names, IDs, counts and delivery times. Historical destinations, prices and approvals stay out of the ranking input. No new migration or external store is needed. Existing indexes cover orders by owner, items by order and events by order and status.

1. Each delivered order contributes one vote per restaurant, per dish ID and per exact meal. A meal key is the sorted set of restaurant ID, dish ID and quantity triples. Item order is immaterial. A restaurant-specific request first restricts each delivery to that venue. Equal names never collapse distinct IDs.
2. Rank by descending count, then latest delivery, then stable key. A single delivery can be repeated. Multiple one-offs or an exact top tie produce up to three choices in ranked order. The most recent request uses delivery time directly. Without deliveries, search with current preferences. An informational request leaves the cart intact.
3. `genie/memory.ts` uses a restricted JSON classification from the existing provider. Context contains at most three frequent meal summaries, four recent dish names and a choice count. Validate the result, resolve references against owner-scoped records and bind replies to saved keys and the cart version. The model has no callable tools during classification. Selection buttons and delivery events need no inference.
4. Read the current cart and each distinct menu over MCP. Check city, availability, profile, exclusions, quantity, price, ETA and caps. A blocked meal stays intact. Alternative searches exclude its original IDs and prefer the same cuisine. An existing cart requires a separate merge decision. A new memory question retires the thread’s prior approval context so an answer about a suggestion cannot approve an older checkout.
5. `add_to_cart` supports an atomic `meal` action. The controller supplies the checked items, versions, extra constraints and spending limit. The Gemini tool declarations omit this batch operation. Under the cart lock the service checks the live menu, reprices and validates the combined cart. One transaction increments the version once or rolls back every line. The existing `preview_order` and `place_order` enforce the saved budget, ten-minute review, second approval above ₹2,000 and replay protection.

## Delivery stream

SSE fits the one-way lifecycle. Manual tracking, cancellation and checkout still run as authenticated commands. The browser uses streaming fetch for an abortable connection and explicit resume headers. `GET /api/orders/stream` accepts the session cookie or a bearer in the Authorization header. The optional `order_id` filter returns 404 for a foreign order. A browser owner hint detects changed accounts and grants no access. Identity is checked again before emitting a batch and at ten-second heartbeats.

`recordEvent` writes the transition and calls PostgreSQL `pg_notify` in the same transaction, including placement, cancellation and simulator catch-up. All open streams in an application share one checked-out listener from the five-connection pool. A notification carries an internal owner hint. The server reads persisted rows under that owner, never trusts a pushed status and never publishes rolled-back transitions. The last disconnect releases the listener. A lost database connection closes affected streams.

Subscribe before the first read. A notification during a read schedules another pass. Frames carry arrays of event IDs, order IDs, status and persisted timestamps. A known `Last-Event-ID` splits the snapshot through that event from subsequent updates. An unknown cursor receives a full snapshot. Exact IDs prevent duplicate delivery even if different transactions commit out of sequence. The browser merges each order’s events by ID and derives the status from the newest event, including when a manual response arrives late.

One connection per signed-in page survives screen changes. Network recovery uses bounded exponential backoff and a stalled-stream timeout. Snapshots and placements refresh commerce data. A chat reload waits until the current turn finishes and checks revision and cart versions. The same live data updates receipts and order history without changing conversation revisions or repeating writes. The simulator clock is independent of the food ETA.

History reads and stream snapshots scale with an owner’s history. The local design favours straightforward reconciliation. A larger installation would need bounded history pages and fan-out measurements. The database connection used for LISTEN must retain session affinity.

## Voice, language and recommendations

The browser feature-detects recognition and speech synthesis independently. The microphone starts on a separate click after the audio notice. Interim results stay local. Final text becomes an editable draft. Stop, cancellation, timeout and page teardown invalidate recognition callbacks. The same submit path handles keyboard and reviewed transcript input. Speech is opt-in, with per-account local preference, stop and replay. Only completed replies enter synthesis. An Indian English or Hindi voice is preferred. Markdown, links and technical identifiers are stripped and quantities, rupees and minutes expanded. Availability, quality and remote processing depend on the device.

The controller stores a reply language per thread. A lexical pass normalizes Devanagari digits, common Romanized forms, portions, hundreds, deadline words, food names and exclusions. Short approvals are matched as complete utterances against pending state. A hold, negative or quantity correction cannot count as approval. A changed cart invalidates the prior snapshot. Ordinary English conversation retains the tool loop. Multilingual and contextual discovery use a schema-constrained Vertex request for menu filters only. Application code merges explicit constraints, invokes authenticated MCP search and constructs factual replies from returned records. Meal recall rechecks current menus. Unrecognized phrasing can need clarification. The catalog cannot guarantee absence of unlisted ingredients.

The city clock uses `Asia/Kolkata`. Early morning starts at 05:00, breakfast 07:00, late morning 10:00, lunch 12:00, afternoon 15:00, evening snacks 17:00, dinner 19:00 and late night 22:00. An explicit meal period takes priority. Unit tests inject timestamps. City, open restaurants, profile, requested filters, spending room, portions and delivery bounds filter candidates before scoring. Only a labeled alternative may relax an unavailable dish request. Recommendations use the top eight with dish ID as the final tie-breaker.

A matching meal period and a weather match add four points each. An explicit light or warm match adds seven. Prior deliveries add up to five plus a frequency/recency rank tie-breaker. Mean venue/dish rating adds quality. Price divided by 600 and ETA divided by 90 reduce the score. Heat adds a spice penalty. For example, the heuristic favors idli or salad in heat and khichdi or vada in rain. Reasons are derived from these signals. A user report can steer ranking without overwriting the provider reading.

Only contextual searches call the fixed HTTPS Open-Meteo endpoint. Rounded venue coordinates represent the six cities. No address, user ID or prompt leaves for weather. Requests share one in-flight promise per city. The server checks units and timestamps, limits requests to four seconds, caches positive results for ten minutes at most and backs off failures for one minute. Readings older than an hour are discarded. Precipitation or rain/storm codes take priority over apparent temperature, falling back to air temperature. Hot starts at 30°C and cold is at most 18°C. Cache state is per process. No model requests occur on weather timers or delivery updates.

## Shared order lifecycle

Migration 006 adds `meal_groups`, `group_members` and `group_lines`. The host is a member. Indexed membership pairs link each actor to a group. Lines reference that pair and are unique per dish within a person's contribution. A leaving guest's lines cascade away. The organizer's current profile supplies the delivery location. Server-side projections omit street details for guests. Each person's restrictions apply to their own lines through the same price and eligibility functions as personal checkout. No shared allergy guarantee is implied. The suggestion endpoint uses the same typed filter extraction and catalog service with the group destination. It returns choices only.

A random 32-byte link secret travels in a URL fragment. The client removes the fragment from history, keeps the secret in memory and posts it on explicit join. Only a SHA-256 digest and expiry persist in PostgreSQL. An authenticated identity and profile are required. Rotation replaces the digest, revocation or closing removes it. Existing memberships remain. Group IDs confer no access. Membership is rechecked after locking. All changes use authenticated REST actions under `/api/groups`. The public competition MCP surface remains eight tools.

Writes serialize on the group row. A per-person version rejects stale edits without requiring two different members to retry independent changes. A separate group revision protects closing and review. PostgreSQL notifications wake subscribers after commit. A shared listener per process feeds authenticated SSE at `/api/groups/:id/stream`. Reconnection triggers a fresh snapshot. Invalidation carries no cart contents. Membership and authorization are checked on delivery and every ten seconds. The last disconnect releases the listener. Snapshot reloads and per-member repricing favor small groups. Large rooms would need measured batching and fan-out limits.

Only the owner can close, reopen, cancel, preview or authorize placement. A group-linked preview uses the owner's cart header for the existing foreign key. Personal items remain untouched. Approval locks and revalidates the frozen membership, group version, prices, eligibility, destination, totals and ETA. The maximum line ETA is the group estimate. Explicit group caps block excess. Guest budget excess requires correction and the host may explicitly review a profile overrun. An unexpired, unused confirmation must match the group. A second independent token is required strictly above ₹2,000. A transaction consumes the preview and links one order to the group. Receipts use unique line IDs so two people can order the same dish. An order-event trigger wakes group subscribers for subsequent stages and cancellation. Delivered preference history joins the original contributor by line ID.

```mermaid
sequenceDiagram
    participant H as Organizer
    participant D as PostgreSQL
    participant G as Guest
    H->>D: Create group and store invitation digest
    H-->>G: Send private fragment link
    G->>D: Authenticate and join with invitation
    par Member edits
        H->>D: Own lines and member version
    and
        G->>D: Own lines and member version
    end
    D-->>H: Refresh hint after serialized writes
    D-->>G: Refresh hint without private address
    H->>D: Close reviewed group version and approve preview
    D-->>G: Refresh projected receipt and timeline
```

## End-to-end evaluation

```mermaid
flowchart LR
    Archive["40 original profiles and messages"] --> Worker["Isolated HTTP sessions"]
    Worker --> Genie["Genie, Vertex and MCP"]
    Genie --> Trace["Traces, SQL state and metering"]
    Rubric["Original expectations"] --> Grade["Independent grading"]
    Trace --> Grade
    Grade --> Summary["Pass, partial, failure, cost, latency and constraints"]
```

```text
Original ZIP → sample validation → session → evaluation login → chat POST → Vertex
                                        ↑                       ↓          ↕
                              scripted diner ← NDJSON ← Genie controller → MCP → PostgreSQL
                                                            snapshots ←────────────┘
Archive reference + saved snapshots + traces → independent grader → JSON, CSV, Markdown
```

- [run.ts](evals/run.ts) verifies the immutable v1 inputs and prepares one randomly named, migrated, seeded test database per run. Parallel workers share the verified catalog. Each has a loopback HTTP listener and one in-flight conversation. Each attempt gets a fresh evaluation identity, profile, cart, token and empty thread. The test database is dropped in cleanup. This exercises normal ownership checks. It costs less than creating 40 clusters.
- [session.ts](evals/session.ts) sends the untouched profile and text through public endpoints. It times each real Vertex stream outside the existing provider and reads the same event protocol as React. Expected fields never enter the agent. The scripted diner may select the first matching card and ask for a preview. It checks a nonexpired, unchanged SQL preview and all items against the display and request before approving. A challenge requires another turn. Repeating the successful POST must return 409. Independent SQL reads check the profile, cart, version, preview, challenge, order lines, prices, destination and status.
- [catalog.ts](evals/catalog.ts) computes the eligible set from archive records, including distance from the estimated city center, travel time at 20 km/h, preparation time, strict prices and all exclusions. [grade.ts](evals/grade.ts) checks matched IDs, intermediate results, actions and state. Each supplied expectation can pass, fail or remain unexercised. An absent target cannot prove confirmation or checkout safety. Clarifications and refusals are successful tasks when supported by the request and evidence. These rules interpret the v1 vocabulary. Free-form prose checks are heuristic, so review transcripts as well.
- [store.ts](evals/store.ts) saves redacted per-attempt checkpoints by atomic rename outside the repository. Completion markers select the finished attempt. Graceful interruption drains current turns. A resumed run rejects changed fingerprints or settings, retains interrupted work and gives incomplete cases fresh sessions. A transient failure gets at most one automated retry. Abrupt process loss can leave an in-flight request unmetered or a test database behind.
- [metrics.ts](evals/metrics.ts) separates turn clocks, provider round trips, completed MCP calls and whole conversations. The HTTP clock includes connection, setup within the chat route, discovery, inference, commerce, streaming and persistence. It excludes token issuance, initial thread load, grading queries, replay checks and human think time. Summed case durations can exceed wall time with concurrent workers. [report.ts](evals/report.ts) recomputes results and comparisons offline with a common grader fingerprint. Unknown usage or unsupported prices leave costs unset. Replays of saved evidence are deterministic. New model calls can vary.
- [supplement.ts](evals/supplement.ts) exercises additional live conversations and typed UI actions separately. Offline tests use scripted proposals and the real HTTP, MCP and database stack. The older commerce and MCP intent translations remain independent diagnostics.
