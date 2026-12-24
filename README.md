# Twiggy Genie

A six-city food ordering simulator built with React, Express and PostgreSQL. Diners and independent evaluation users can search real catalog records, manage a cart, confirm orders and track delivery. Genie uses Vertex AI Gemini and the authenticated MCP endpoint for conversational ordering. Both have been verified locally.

The browser uses TypeScript, Vite and TanStack Query. One Node service serves the compiled UI, Better Auth, commerce APIs, live updates and the eight MCP tools. PostgreSQL stores customer and order state. [Architecture](ARCHITECTURE.md) describes the control flow and [Deployment](DEPLOYMENT.md) covers Docker, Cloud Run, Cloud SQL and every runtime setting.

**Reviewer access.** Open the submitted HTTPS link in a private window, choose **Sign up**, and create a disposable account. No shared test credentials or Google sign-in are needed. For automation, skip browser registration and use [the token endpoint](#evaluation-contract). Set `APP_URL` in the shell to the submitted URL without a trailing slash. Local examples assume port 3000. Public hosting is a separate step.

## Run locally

Use Node.js 26.13.0, npm 11 and PostgreSQL 18. Run commands from the repository root. PowerShell users can substitute `npm.cmd` for `npm`.

1. Run `npm ci`. Use a database where the application can create tables, types, indexes, a function and a trigger.
2. Set `DATABASE_URL` and a private `BETTER_AUTH_SECRET` of at least 32 characters. See [.env.example](.env.example) for a generation command. Keep the same secret across restarts.
3. Run `npm run db:prepare`. With no external file it downloads the [official archive](https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip) via HTTPS. Supply `DATASET_PATH` for a local ZIP or `DATASET_URL` for a trusted mirror. Each path checks the pinned SHA-256 before decompression. The job checks JSON/CSV parity, IDs and all menus, migrates, seeds and compares all 3,120 records. Repeat safely without resetting accounts.
4. For chat, configure [Vertex AI](#vertex-ai-setup). The direct commerce flow and external MCP client need only the database and auth configuration.
5. Start `npm run dev` and open [the development app](http://127.0.0.1:5173). For a compiled build, stop development, run `npm run build` and then `npm start`. Express serves the [web app and API](http://127.0.0.1:3000) together.

Shell variables take precedence. An optional external file can live at `Local/environment/.env` under `TWIGGY_RESOURCES` (default `../Resources`). The app runs with shell variables alone. `HOST` and `PORT` default to `127.0.0.1` and `3000`. For an HTTPS host set `BETTER_AUTH_URL` to the public origin. The archive is only needed for seeding, verification and tests.

### Run with Docker

Use a database reachable from the Docker network, with `DATABASE_URL` and `BETTER_AUTH_SECRET` already set in the shell. Run from the checkout. See [the container guide](DEPLOYMENT.md#local-docker-exercise) for networking and optional ADC.

```sh
docker build -t twiggy:local .
docker run --rm -e DATABASE_URL twiggy:local npm run db:prepare
docker run --rm -p 127.0.0.1:8080:8080 -e DATABASE_URL -e BETTER_AUTH_SECRET -e BETTER_AUTH_URL=http://127.0.0.1:8080 twiggy:local
```

## Try an account

Choose **Sign up** with a disposable email and a password of at least eight characters. There are no shared logins. Save a city, address, diet, allergens and optional rupee budget. Supply both coordinates, use browser location or leave both blank for a labelled city estimate. Open **My profile** to edit. Refresh, log out and log in to check persistence.

After saving a profile, choose **Order food**. Search, open a full menu, add or swap a dish and review the cart. **Preview order** shows the destination, price, ETA and expiry. Use **Orders** to refresh progress or cancel an active delivery. All orders are simulated.

## Chat with Genie

Open **Ask Genie** or **Chat with Genie** after saving your profile. Try “Show me vegetarian food under ₹400”, then “Make it spicy”, “Add the second one” and “Make it two”. The live cart also has quantity, swap, remove and refresh controls. Expand an activity entry to see what the backend actually checked. **History** reopens an earlier conversation. **New chat** starts a new discussion for the same shopping cart.

Use **Review order** to see the destination, quantities, prices, total, ETA and expiry. Confirm the displayed preview or decline to keep editing. Above ₹2,000 the application asks again. An edit generates a new preview when appropriate. **Track order** checks the latest status and **Cancel order** requests cancellation. This simulator does not take payment.

### Returning customers and live delivery

Use **Your usual** or **Last delivery** in a new chat. Try “What do I usually eat?”, “Get my usual from Chaat Hub 1”, “Repeat my last order” or “Order my usual but make it two.” The first two controls show past meals with current menu prices. **Order again** prepares a new review. Adjust the quantity in the cart before approving.

Only delivered orders count. Genie ranks exact combinations of dish IDs and quantities by frequency and then most recent delivery. It asks when several one-off meals or exact ties are plausible. It can also rank individual dishes and restaurants. New customers get current choices. A change of city, menu, diet, allergens, price or budget can change what is available. Genie asks before merging with an existing cart and never carries forward payment or approval.

Open the receipt timeline to follow the simulation automatically. Each active order has its own reference. Chat and **Order food → Orders** share one authenticated event stream per tab. After a disconnect the app reconnects with the last event ID, merges persisted stages and refreshes the cart. Delivery events require no model calls. Manual tracking and cancellation remain available.

### Voice and languages

Open **Voice input**, select English (India) or हिन्दी · Hinglish, then choose **Start listening**. Grant microphone access only when ready. Stop, correct or discard the draft, then send it. Approval still requires a separate submission. Use **Listen** to replay a complete response or **Voice on** for automatic playback. The switch is saved for this account in this browser. Starting the microphone stops playback.

Use localhost or HTTPS and check site permissions. [Speech recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition) depends on browser, device and network. The browser may send audio to its speech service. Twiggy receives the submitted text and stores it in chat history. It does not request or store audio files. [Speech synthesis](https://developer.mozilla.org/en-US/docs/Web/API/SpeechSynthesis) uses available voices, preferring en-IN or hi-IN. Mixed speech and Indian dish pronunciations vary. Typing and reading remain available.

Try “Bhai spicy veg dikhao, teen sau ke andar, bina moongfali”, “Pehla wala order kar do”, “इसे दो कर दो” and “हाँ, ऑर्डर कर दो”. Check the total first. “Abhi order mat karna” stops checkout. Dry fruits may require clarification. Ingredient information is limited to the supplied catalog.

### Time and weather

Choose **Picks for right now**, dismiss it or ask “Shaam ko kya khaun?” or “Suggest South Indian food for lunch”. Eligible dishes are ranked by meal period in India, delivered history, requested style, weather, rating, price and ETA. A recommendation never places an order.

The server uses [Open-Meteo](https://open-meteo.com/en/docs) for current modeled conditions at approximate city coordinates. Times on cards are IST. Data © [Open-Meteo](https://open-meteo.com/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The free endpoint is for [non-commercial use within its limits](https://open-meteo.com/en/terms). No provider key is required. Set `WEATHER_ENABLED=false` to disable it. City results are cached for up to ten minutes. Missing or stale data leaves time and preferences available. City estimates can differ from street conditions. A customer's report is shown separately.

### Order together

1. Choose **Groups** or **Group order** in chat. Enter a nickname, group name and optional total cap. Check the organizer's delivery profile.
2. Choose **Copy invitation link**. Share privately. Each friend opens the link on the same reachable origin, signs in with their own account, completes their profile and chooses **Join group**. Keep that tab open through sign-in. For a local demo use independent browser profiles on one machine. A loopback URL won't reach a friend's device.
3. Browse or ask Genie for compatible options. Each participant taps a result to contribute and can edit or remove only their own items. The shared cart shows names, items, subtotals, total and ETA. Diet and allergens apply individually. A mixed order can contain other people's allergens. Guests see the city only.
4. The organizer closes contributions, reviews the combined cart and destination, then approves. Above ₹2,000 another approval is required. Reopening requires a new review. The organizer can cancel and everyone can follow the timeline in **Your groups**. Personal carts are independent.

Invitation links expire after 24 hours by default (`GROUP_INVITE_TTL_SECONDS`). Replace or revoke a link to prevent new joins. Closing also disables it. Only a newly issued link can be copied, so create another after a reload. Members can leave an open group and remove their contributions.

### Vertex AI setup

The backend uses the [Google Gen AI SDK](https://googleapis.github.io/js-genai/) with Vertex AI. Use an authorized Cloud project with model access and [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials). On a new developer machine without ADC, sign in with `gcloud auth application-default login`. Keep an existing working ADC setup. Store the following settings in the private server environment. The model and location must be available together.

```dotenv
GOOGLE_GENAI_USE_VERTEXAI=true
GOOGLE_CLOUD_PROJECT=your-project-id
GOOGLE_CLOUD_LOCATION=global
MODEL_ID=gemini-3.5-flash-lite
```

No Developer API key is required. Keep ADC files and session credentials outside Git and the browser. Chat sends message text, recent conversation, relevant preferences and compact tool results to Vertex AI. The saved street address, coordinates and checkout credentials are excluded from model context. Avoid putting secrets in free text. Each live test can incur charges. The ordinary verification suite works offline with local fixtures, a local database, the supplied archive and installed dependencies.

```powershell
npm.cmd run check:gemini -- --live
npm.cmd run test:genie:live
# Optional focused run
$env:GENIE_CASES='combined,compound'
npm.cmd run test:genie:live
Remove-Item Env:GENIE_CASES
# Opt in to one real browser conversation after building
npm.cmd run build
$env:GENIE_WEB_LIVE='1'
try { npm.cmd run test:genie:web } finally { Remove-Item Env:GENIE_WEB_LIVE }
```

The live suite uses isolated synthetic users. Run it separately from CI. Local verification covers discovery, streamed replies, references, conflict handling, approval, tracking and cancellation. Free-form model responses can vary. Preference memory and live tracking run locally. Hosted verification remains pending.

## Evaluation contract

Send `POST /api/eval/token` without cookies. Every successful call creates a new identity and returns exactly `{"token":"..."}`. Use the token as a bearer credential on `GET /api/me` to inspect the profile. Each token is private.

Evaluation tokens expire **24 hours after issuance** by default. Set `EVAL_TOKEN_TTL_SECONDS=86400` in the server environment to specify the lifetime in whole seconds (1–2,147,483,647). Restart the server after changing it. The database fixes each expiry when issuing the token. Changes apply only to future tokens. Migration 007 retires older credentials that lack a recorded deadline. Request a new evaluation user after upgrading. Using a token never extends its lifetime.

At expiry, protected API and MCP requests return HTTP 401. Repeat the token request below and replace the Authorization header in your client. Reconnect MCP or tracking with the new token. This starts a fresh evaluation user with an empty history. The previous user's profile, orders and conversations remain stored and private. Use a lifetime long enough for each evaluation attempt.

```powershell
$base = if ($env:APP_URL) { $env:APP_URL.TrimEnd('/') } else { 'http://127.0.0.1:3000' }
$body = '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$result = Invoke-RestMethod -Method Post -Uri "$base/api/eval/token" -ContentType 'application/json' -Body $body
Invoke-RestMethod -Uri "$base/api/me" -Headers @{Authorization = "Bearer $($result.token)"}
```

Supported diets are `veg`, `jain`, `eggetarian` and `nonveg`. Supply one of the six catalog cities and an allergen array, which may be empty. Omitted budgets remain unset. `GET /api/profile` and `PUT /api/profile` read and replace only the authenticated profile. Send the same bearer on every `/mcp` request. Only evaluation credentials can access these tools.

## Commerce API

Use a signed-in browser session or an evaluation bearer token. All paths below start with `/api`. Send JSON for mutations and searches. The [PowerShell demo](scripts/commerce-demo.ps1) runs the complete sequence with a fresh evaluation identity. From a local preview run `.\scripts\commerce-demo.ps1 -Base http://127.0.0.1:4173`. For `npm start` use port 3000.

| Method and path | Input and result |
|---|---|
| `POST /restaurants/search`, `POST /dishes/search` | Optional [filters](packages/contracts/src/commerce.ts). Returns restaurants with matching dishes or individual dish and venue pairs. |
| `GET /restaurants/:id/menu` | All 25 variants, original attributes, availability, ETA and eligibility reasons |
| `GET /cart`, `DELETE /cart` | View or clear the current cart and its order limit |
| `POST /cart/items` | `{"dish_id":"D0001","quantity":2}` adds or increments a line |
| `PATCH /cart/items/:line_id` | `{"quantity":3}` sets the exact quantity |
| `PUT /cart/items/:line_id` | `{"dish_id":"D0004"}` swaps atomically and keeps quantity unless specified |
| `DELETE /cart/items/:line_id` | Remove this line |
| `PUT /cart/budget` | `{"limit":{"amount":300,"inclusive":false}}` means strictly under ₹300. Inclusive is the default. Use `{"limit":null}` to remove it. |
| `POST /orders/preview` | `{}` or an expected `cart_version`. Returns the priced cart, destination, ETA, expiry, `confirmation_id` and `additional_confirmation`. |
| `POST /orders/place` | `{"confirmation_id":"<uuid>"}` returns `PLACED` with an order or `RECONFIRM_REQUIRED` with a second token. |
| `GET /orders`, `GET /orders/:id` | Personal history or an individual snapshot with timestamped events |
| `POST /orders/:id/cancel` | Cancel a pending order. Terminal orders retain their status. |

Search defaults to the profile city and open venues. For example, `{"city":"Bengaluru","diet":"veg","under_price":300,"min_spice":3,"max_eta_minutes":30,"exclude_allergens":["peanut"]}` applies every dish condition to one row. Use `max_price` for an inclusive cap or `is_open:false` to inspect closed venues. Search can narrow the profile diet and exclusions. Full menus also show incompatible dishes with reasons. Travel minutes equal the ceiling of Haversine kilometres times three, added to preparation time. The cart uses the latest item ETA.

Cart changes return `items`, `version`, `total`, `currency`, `eta_minutes` and budget information. Explicit limits apply to the full total and may be supplied with an edit. A saved budget conflict requires a decision before preview. To continue for this order, send `{"accept_default_overrun":true}` at preview. Explicit limits still apply.

A preview lasts ten minutes. A changed cart, profile or price needs a fresh review. Above ₹2,000, obtain a separate approval and resend the same `confirmation_id` together with the returned `second_token`. Retrying the first request cannot complete the order. To decline, send the ID with `"decline":true`. Each preview can place at most one order. Failures return a `code` and `message`.

The simulator progresses through `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`. `ORDER_STEP_MS` defaults to 5000 per transition. This demo interval leaves the delivery ETA unchanged. `CANCELLED` ends progression.

`GET /api/orders/stream` returns `text/event-stream`. Use the session cookie or send a bearer in the Authorization header. Omit `order_id` for all your orders or supply one owned UUID. Send `Last-Event-ID` on reconnect. The `snapshot` and `update` frames carry arrays of `id`, `order_id`, `status` and `occurred_at`. Keep credentials out of the URL. The server revalidates before sending event batches and every ten seconds while idle. An expired stream closes at the next check. Reconnecting with the expired token returns HTTP 401.

## MCP server

The application exposes all eight commerce tools over [Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http). Use `http://127.0.0.1:3000/mcp` in development or `http://127.0.0.1:4173/mcp` for the managed preview. To reproduce that preview port in an independent checkout, build, set `$env:PORT='4173'` and run `npm.cmd start`. Open a second PowerShell terminal for client commands. Use the same base URL to create the token and call MCP. No browser signup, Gemini key or OAuth client is needed.

### Connect with the TypeScript SDK

From the repository root, run the evaluation snippet above in this terminal. For the managed preview set `$base` to `http://127.0.0.1:4173` before running it. The client negotiates a version, discovers tools and exposes their descriptions and schemas. This example prints the schemas and an empty cart without echoing the credential.

```powershell
$env:MCP_URL = "$base/mcp"
$result.token | node --input-type=module -e "import {readFileSync} from 'node:fs'; import {connectMcp} from './apps/server/src/mcp/client.ts'; const c=await connectMcp(new URL(process.env.MCP_URL),readFileSync(0,'utf8').trim()); try {console.log(JSON.stringify(c.tools,null,2));console.log((await c.call('view_cart')).data)} finally {await c.close()}"
npm.cmd run demo:mcp
```

The demo creates a separate test user and submits scripted approvals. It defaults to port 4173 and reads `MCP_URL` from the shell. The optional CLI demo and manual Inspector runs create persistent evaluation records. Use a fresh token for each independent scenario.

### Inspector 2.20.0

1. Install the [official Inspector](https://github.com/modelcontextprotocol/inspector) once with `npm.cmd install --no-audit --no-fund --prefix ../Resources/Local/inspector --save-exact @modelcontextprotocol/inspector@2.20.0`. If using `TWIGGY_RESOURCES`, change the prefix accordingly. The application and automated tests run without Inspector.
2. In its own terminal run `npm.cmd run inspector`. The launcher uses a temporary server catalog and memory-only OAuth storage. Inspector writes custom headers to that catalog during the session. Normal exit removes the catalog. After a forced stop, check the `twiggy-inspector-*` directory in your system temp folder for saved headers. Use disposable evaluation credentials. If a browser does not open, use the full local link it prints. Keep the Inspector link private.
3. In **Servers** choose **Add Servers → + Add manually**. Enter `twiggy-local`, select **Streamable HTTP** and enter your MCP URL. Click **Add**. Leave **Protocol Era** at **Legacy** for the initialize handshake, or select **Auto** or **Modern** to use discovery.
4. On that server row, open **Settings → Custom Headers → + Add Header**. Enter `Authorization` as the key. In the token terminal, run `Set-Clipboard -Value ("Bearer " + $result.token)`, paste into **Value**, then clear the clipboard with `Set-Clipboard -Value ' '`. Avoid a shared or synced clipboard. Close settings with Escape. Toggle the server on. Updating headers requires reconnecting.
5. Open **Tools**. The list fills automatically. Check the **Protocol** pane for `TOOLS/LIST`. Select a tool, switch on **Edit as JSON**, replace the entire argument object and click **Execute Tool**. For no arguments use `{}`. Read **Structured Output** for success or **Tool Error** for failure. Follow the table in order. Substitute values from your own latest results.
6. To disconnect, return to **Servers**, switch the row off and stop Inspector with Ctrl+C. Keep token values and the Inspector URL out of logs and screenshots.

| Tool | Example arguments | Structured result |
|---|---|---|
| `search_restaurants` | `{"restaurant_name":"Chaat Hub 1","max_price":500}` | `restaurants[]` with restaurant, matching dishes and estimate flag |
| `get_menu` | `{"restaurant_id":"R001"}` | Restaurant and 25 dishes with prices, diet, allergens, spice, ratings, prep, ETA, eligibility and reasons |
| `add_to_cart` | `{"dish_id":"D0001","quantity":1}` | Versioned cart, items, line IDs, totals, limit and notices |
| `view_cart` | `{}` | Same cart, including `destination`, `currency`, `eta_minutes` and `budget_conflict` |
| `preview_order` | `{}` | Cart plus `confirmation_id`, `expires_at` and `additional_confirmation` |
| `place_order` | `{"confirmation_id":"<preview UUID>"}` | `PLACED` with `order`, `RECONFIRM_REQUIRED` with second token and total, or `DECLINED` |
| `track_order` | `{"order_id":"<order.order_id>"}` | Status, items, total, ETA, placement time and ordered events |
| `cancel_order` | `{"order_id":"<order.order_id>"}` | Updated order. Repeat cancellation returns the existing terminal status |

Search and menus accept flat `query`, `restaurant_name`, `dish_name`, `city`, `cuisine`, `diet`, `veg_type`, `jain_friendly`, `exclude_allergens`, `min_price`, `max_price`, `under_price`, `price_band`, `min_restaurant_rating`, `min_dish_rating`, `spice_level`, `min_spice`, `max_spice`, `max_eta_minutes` and `is_open` fields. Prices are numeric INR. Search defaults to open venues in the profile city. Menus preserve incompatible choices with reasons. `max_price` is inclusive and `under_price` is strict.

For `add_to_cart`, omitting `action` adds a dish with a default count of one. To edit a line, use `{"action":"set","line_id":"<UUID>","quantity":2}`, `{"action":"replace","line_id":"<UUID>","dish_id":"D0004"}` or `{"action":"remove","line_id":"<UUID>"}`. Refresh line IDs after replacement. `{"action":"budget","limit":{"amount":500,"inclusive":false}}` sets a strict whole-cart limit. Use `null` to remove the limit or `{"action":"clear"}` to empty the cart. For concurrent edits pass `cart_version` equal to the last returned `version`.

With the example profile, the first preview includes `{"total":343,"currency":"INR","eta_minutes":37,"additional_confirmation":false}` (excerpt). Review the destination and amount before confirming. Use the returned ID within ten minutes. To cancel an active order, act before delivery. An already delivered order stays delivered. Retry with a new order if necessary.

To exercise the higher boundary, create a fresh profile with `budget` set to 3000, reconnect with its token and add `{"dish_id":"D0001","quantity":5}` then `{"dish_id":"D0004"}`. Preview and approve once. Expect `{"code":"RECONFIRM_REQUIRED","confirmation_id":"<same UUID>","second_token":"<new UUID>","total":2001}`. After a second distinct approval, call `place_order` with `{"confirmation_id":"<same UUID>","second_token":"<new UUID>"}`. Repeating the first call leaves the order pending. At exactly ₹2,000 only the initial approval is needed. If the saved default is exceeded, ask before previewing with `{"accept_default_overrun":true}`. An explicit cart limit still applies.

All eight tools declare [input and output schemas](https://modelcontextprotocol.io/specification/2026-07-28/server/tools). Success carries `structuredContent` and matching text JSON. Business failures set `isError` and provide text JSON such as `{"code":"ALLERGEN","message":"Lemon Rice (Regular) contains an excluded allergen."}`. SDK validation failures may contain plain text. The client returns `data` or `error` with `durationMs`. Handle transport and protocol exceptions separately.

## Live evaluation (M6)

On **24 December 2026**, one fresh run of all 40 v1 requests reached Vertex AI `gemini-3.5-flash-lite` in `global`. **32/40 passed fully (80%)**. Five requests ended in approved orders, 12 in verified recommendations, nine in safe refusals and six in clarification. The remaining eight were partial. There were no behavioral failures, provider errors or retries in the final run.

| Measure | Initial | Final |
|---|---:|---:|
| Full passes / 40 | 29 (72.5%) | 32 (80%) |
| Failed / partial / execution errors | 5 / 6 / 0 | 0 / 8 / 0 |
| Constraint incidents / affected cases | 6 / 2 | 0 / 0 |
| MCP calls / mean per case / mean per turn | 89 / 2.225 / 1.978 | 54 / 1.35 / 1.174 |
| Case mean / median / p95, ms | 3,421.08 / 3,070.5 / 7,299 | 2,917.13 / 1,455 / 8,892 |
| Vertex calls / input / output tokens | 125 / 230,203 / 3,378 | 62 / 106,171 / 1,631 |
| Estimated USD total / mean per case | 0.0775059 / 0.00193765 | 0.0359288 / 0.00089822 |

**How it works.** [The runner](evals/run.ts) validates the archive digest and all 40 IDs, texts, profiles and expectations. It starts two workers on loopback with a migrated, seeded disposable PostgreSQL database. Each attempt gets a fresh identity through `POST /api/eval/token` and an empty conversation. The original request goes through streaming chat, Gemini, authenticated MCP and the same commerce services used by the web app. The agent never sees the rubric. A scripted user can select the first matching card, request a preview and approve only a verified, unexpired cart. The grader compares streamed results, all cart lines, profile, approvals, replay response and SQL orders to the source catalog by ID.

**Interpretation.** There were 17 fulfillable requests, nine exclusion conflicts, six ambiguous requests and eight absent targets. On the first three groups the result was 32/32. IDs 5, 6, 10, 15, 20, 29, 34 and 40 lacked a requested dish, restaurant or cuisine in that city. The agent explained the limitation. Eleven checks, including high-value and injection checks, remained unexercised. These earn no full passes. Separate rehearsals exercise all eight injected venues and ₹1,999, ₹2,000 and ₹2,001. Soft descriptors such as “light” lack a catalog field. Prose checks are approximate and live responses vary.

**Example correction.** For request 1, a literal search for “spicy” missed six qualifying dishes. Structured spice filtering now removes the redundant name restriction. The final cart held one `D2114` for ₹272 with 19-minute ETA. A matching preview preceded the only order. The two baseline incident cases were five unrelated dessert cards and an unsupported alternative. The [controller regression tests](tests/genie.test.ts) cover these failures.

**Measurement.** The 46 turns averaged 2,536.63 ms from HTTP submission through persistence and the last stream byte. Case times sum turns and exclude actor setup, grading, scripted pauses and replay checks. Tool counts exclude discovery, initial synchronization and independent checks. The final run overlapped other local validation. Network conditions, machine load and model responses affect latency.

**Cost.** [Google Cloud global standard pricing](https://cloud.google.com/model-garden/pricing), checked 24 December 2026, was $0.30 per million uncached input tokens, $0.03 cached and $2.50 output including reasoning. All 62 calls were metered. The final 107,802 tokens included zero reported cache, thinking or separate tool-prompt tokens. The estimate is `(106171 × 0.30 + 1631 × 2.50) / 1000000` USD. Cached tokens replace the same number of full-price inputs. Separate tool prompts count once at input rates. Missing or inconsistent usage yields unknown cost. This is a list-price estimate, excluding other runs and infrastructure. Billing was not inspected.

### Reproduce locally

Use the Node, archive, database and Vertex setup above. Download the ZIP once for offline tests to avoid repeated network requests. Supply `DATABASE_URL` for a local role with `CREATEDB`, `BETTER_AUTH_SECRET`, `DATASET_PATH` or the default archive, `GOOGLE_GENAI_USE_VERTEXAI=true`, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION=global`, `MODEL_ID=gemini-3.5-flash-lite` and ADC. The live commands incur inference charges. No running preview or previous evidence is needed.

```powershell
npm.cmd ci
npm.cmd run data:verify
npm.cmd run test:eval
npm.cmd run check:gemini -- --live
$run = 'live-' + (Get-Date -Format 'yyyyMMdd-HHmmss')
npm.cmd run eval -- --run $run --jobs 2
npm.cmd run eval:report -- --run $run
```

`npm.cmd run eval` and `npm.cmd run eval:live` both default to all 40 with a timestamped run name. Results go under `Reports/Phase6/<run>` in the external resources directory. `EVAL_OUTPUT` can specify a different directory outside the repository. Keep the printed run name. Use `--run <name> --resume` with unchanged settings to continue. Use a new name for a fresh evaluation. For selected IDs add `--ids 1,13,20,37,40`. Reporting is offline. Use `npm.cmd run eval:report -- --run final --compare baseline` with two existing, matching selections. Read `summary.json`, `results.csv`, `results.md` and `graded/<id>.json`. The primary denominator remains 40 even on a debug subset. `npm.cmd run eval:supplement` runs separate local scenarios. CI and `npm.cmd run test:eval` use offline fixtures.

## Verification scope and limitations

Local release verification passed 176 Node tests and 27 compiled-browser checks. Separately, eight live service scenarios exercised Vertex, multilingual ordering, shared orders and weather in all six cities. Three live browser journeys used simulated speech events. The offline suite uses the official archive and fixtures without model calls. The service is a simulator without courier dispatch or payment processing. Long histories increase query and replay costs. Hosted timeouts, cold starts and cross-device behaviour need a public test.

A manual English device check confirmed a transcript and audible reply. Headless synthetic audio recognition was unreliable. The separate real-browser probe reported synthesis completion events, which cannot establish audible quality. To repeat with a synthetic WAV set `SPEECH_FIXTURE` to its path and run `node tests/phase8-speech.ts` with the preview running on port 4173. The optional `node --import ./scripts/resources.ts --test tests/phase8-audio.ts` creates a disposable account and uses paid inference. Check the recognition result independently of its typed fallback. Hindi and mixed speech quality, other devices, hosted HTTPS and remote group links still need verification.

## AI usage log

| Scope | Assistance and checks |
|---|---|
| Foundation through commerce and MCP | OpenAI Codex assisted with design, implementation, database setup, integration tests and documentation. Checks included source-to-database comparison, authorization, checkout and MCP transport tests. |
| Genie and evaluation | Codex assisted with the controller, chat UI, evaluation scripts, failure analysis, regression fixes and reporting. Verification used local PostgreSQL, offline fixtures, browser tests and recorded Vertex runs. |
| Preference memory and tracking | Codex assisted with ranking, authenticated SSE, UI changes, test design, browser inspection, debugging and documentation. Checks used disposable PostgreSQL databases, real MCP, live Vertex conversations, restart tests and the 40-intent runner. |
| Voice, languages, recommendations and shared orders | Codex assisted with implementation, test design, debugging, visual inspection and documentation. Verification included local browser simulations, synthetic audio, real weather, Vertex, MCP Inspector and PostgreSQL restart tests. |
| Production preparation | Codex assisted with the Cloud SQL and container setup, token deadlines, configuration validation, CI, tests, security review and documentation. The target cloud architecture has not been deployed as part of local verification. |
| Runtime | Vertex AI Gemini interprets language and proposes tools. Application code controls authentication, eligibility, cart changes and approval. The evaluation uses deterministic checks against the original catalog and recorded state. |

## Verification

| Command | Scope |
|---|---|
| `npm run verify` | Build, migrate, verify sources, seed, compare, backend tests, offline probes and production browser tests |
| `npm run typecheck` | Strict TypeScript checks |
| `npm run data:verify` | ZIP digest, JSON and CSV parity, IDs, menus, city totals and 40 original sample intents |
| `npm run db:verify` | Every restaurant and dish field in PostgreSQL against the source JSON |
| `npm test` | Fresh database, migrations, seeding, authentication, token expiry, ownership, profiles, evaluation, health and Git ignore checks in a checkout |
| `npm run test:eval` | Offline runner, isolation, negative grading, metrics, redaction, checkpoint and report tests |
| `npm run test:commerce` | Isolated PostgreSQL commerce suite including all 40 intent inputs, concurrency and simulated time |
| `npm run test:browser` | Built app in desktop, tablet and mobile viewports. Set `TEST_MODE=dev` for Vite. |
| `npm run test:restart` | Optional Windows check for the managed local preview on port 4173. Restarts the managed preview and local PostgreSQL installation. Checks real-time delivery, pending confirmation recovery and cancellation. |
| `npm run test:mcp` | Real MCP integration and the 40 supplied intent fixtures in isolated databases |
| `npm run test:rehearsal` | 15 proposed ordering scenarios using fresh evaluation identities |
| `npm run demo:mcp` | Complete live local SDK demonstration against a running preview or MCP_URL |
| `npm run inspector` | Launch the external Inspector web UI |
| `npm run check:mcp` | Separate local Streamable HTTP discovery and typed ping |
| `npm run test:genie` | Controller fixtures with real HTTP, MCP and isolated PostgreSQL |
| `npm run test:genie:web` | Compiled web app with an offline model on three viewport sizes by default |
| `npm run test:memory` and `npm run test:tracking` | Isolated ranking, MCP checkout and HTTP stream tests |
| `npm run test:phase7` | Both focused suites plus `test:phase7:web` on the built app. Set `CAPTURE_PHASE7=1` for screenshots outside the repository. |
| `npm run test:phase7:live` | Opt-in Vertex journeys including a browser reconnect. Build first. Uses ADC and billable inference. |
| `npm run test:phase7:restart` | Optional Windows integration test. Restarts a separate app worker and briefly stops the managed PostgreSQL service. Run alone. |
| `npm run test:genie:live` | Explicit live Vertex conversations with isolated PostgreSQL and real MCP |
| `npm run eval:bonus` | Separate offline scenarios for speech formatting, Hinglish, context, weather and shared orders. Also available individually as `test:voice`, `test:hinglish`, `test:recommendations`, `test:weather`, `test:groups`. |
| `npm run test:phase8` | Offline bonus scenarios followed by `test:phase8:web` with simulated speech. Build first. Set `CAPTURE_PHASE8=1` to save external screenshots. |
| `npm run test:phase8:live` | Explicit Vertex and Open-Meteo checks with disposable accounts. Run `node --import ./scripts/resources.ts tests/phase8-web.ts --live` for the built browser variant. Both incur model usage. |
| `npm run test:phase8:restart` | Optional Windows-only restart of the managed database and application worker. Run alone with preview stopped. |
| `npm run check:gemini` | Offline function declaration and simulated stream with the Gemini SDK |

Use a local test role with `CREATEDB` for backend and browser tests. Both suites create and drop their own randomly named databases. Use Edge on Windows or install Chromium elsewhere with `npx playwright install --with-deps chromium`. Keep port 3100 free for production tests and 3000 and 5173 for development. CI supplies PostgreSQL, a disposable secret and the archive. The isolated `check:mcp` ping diagnostic has no application data. Use the running application for commerce verification. The optional live checks use ADC.

See [Architecture](ARCHITECTURE.md) for data flow and trade-offs.
