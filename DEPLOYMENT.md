# Deploying Twiggy Genie

This is a deployment recipe. No hosted address is assumed. The competition submission form supplies the final HTTPS address. Use one Cloud Run service and one short-lived initialization job from the **same image digest**. Both attach the same Cloud SQL for PostgreSQL instance. No static file host, shared disk, session affinity, client-side cloud keys or continuous deployment hook is required.

## Settings

Shell variables override the optional external file described in [the README](README.md). Use [the template](.env.example) for names only. A file named `.env` in the checkout is neither required nor automatically loaded. Set secrets via versioned Secret Manager references. Keep project identifiers and credentials out of browser variables.

| Variable | Requirement and default | Local | Production and location | Sensitive |
|---|---|---|---|---|
| NODE_ENV | Optional, development | npm start selects production | production in image | No |
| HOST | Optional, 127.0.0.1 | Leave local | 0.0.0.0 in image | No |
| PORT | Optional, 3000 | 3000 or override | Injected by Cloud Run, image defaults to 8080 | No |
| BETTER_AUTH_URL | Required for Cloud Run or wildcard bind | Omit on loopback, use exact browser origin in Docker | Single canonical HTTPS origin, service env, no path | No |
| BETTER_AUTH_SECRET | Required for server, at least 32 characters | Random stable value | Same secret version across instances and revisions | Yes |
| DATABASE_URL | Required for TCP, no default | PostgreSQL URI | Omit for socket mode, otherwise secret | Yes |
| INSTANCE_CONNECTION_NAME | Required for socket mode | Omit | project:region:instance on job and service | Internal |
| DB_NAME / DB_USER | Both required for socket mode | Omit | Database and role, job and service env | Internal |
| DB_PASS | Required for socket mode | Omit | Job and service secret, separate roles recommended | Yes |
| DB_POOL_MAX | Optional, 5, minimum 4 | 5 | 8 per service instance, 5 per job | No |
| DB_CONNECT_TIMEOUT_MS | Optional, 5000 | Default | Job and service env | No |
| DB_STATEMENT_TIMEOUT_MS | Optional, 15000 | Default | Service default, allow 60000 for migrations | No |
| GOOGLE_CLOUD_PROJECT / GOOGLE_CLOUD_LOCATION | Required for live chat and Cloud Run | Project with ADC, global | Service env, choose a supported endpoint | Project internal |
| GOOGLE_GENAI_USE_VERTEXAI | Live runner expects true | true | true, SDK adapter explicitly selects Vertex | No |
| MODEL_ID | Optional, gemini-3.5-flash-lite | Default | Service env, confirm access and pricing before changing | No |
| EVAL_TOKEN_TTL_SECONDS | Optional, 86400 | Default | New evaluation credentials only, service env | No |
| GROUP_INVITE_TTL_SECONDS | Optional, 86400 | Default | New or rotated links only, service env | No |
| ORDER_STEP_MS | Optional, 5000 | Short simulated steps | Service env, saved per order | No |
| TOKEN_REQUESTS_PER_MINUTE | Optional, 120 | Default | New evaluation profiles per process | No |
| GENIE_REQUESTS_PER_MINUTE | Optional, 60 | Default | Chat turn and group suggestion submissions per identity and process, aggregate ceiling 10 times this | No |
| WEATHER_ENABLED | Optional, true outside tests | false for deterministic offline work | Service env, enable only under applicable provider terms | No |
| DATASET_PATH | Optional, external v1 ZIP if present | Absolute path or relative to working directory | Mounted file for job only | Private path |
| DATASET_URL | Optional, original HTTPS URL | Trusted HTTPS mirror if needed | Job env, use a plain URL without secrets | No |

The two dataset overrides and the two database connection modes are mutually exclusive within each pair. The runtime reads the bundled app and talks to PostgreSQL. Startup never fetches the catalog. `K_SERVICE` is supplied by Cloud Run. Never set `GOOGLE_APPLICATION_CREDENTIALS` there. ADC discovers the attached identity automatically.

Optional local tooling variables have no service role. `TWIGGY_RESOURCES` selects a private directory (default `../Resources`). `EVAL_OUTPUT` selects an external evaluation directory. `MCP_URL` selects a demo target. `MCP_ALLOWED_ORIGINS` accepts comma-separated exact additional browser origins for MCP only, empty by default. Set this optional service variable only when a trusted browser client sends Origin. HTTPS is required except for loopback. `TEST_MODE=dev` changes the Playwright target. `GENIE_CASES` filters named live checks, `GENIE_WEB_LIVE=1` opts into real inference, `SPEECH_FIXTURE` points to synthetic audio, and `CAPTURE_PHASE2` through `CAPTURE_PHASE8` opt into private evidence where supported. Leave capture flags unset in CI. Keep recorded browser material private.

## Local Docker exercise

Use a disposable database. Set `DATABASE_URL` in the shell to a URI reachable **from the container**. A database on a Docker network should use its service name. A host-only PostgreSQL listener may require a containerized disposable PostgreSQL instead. Keep the database port private. Set a private `BETTER_AUTH_SECRET` in the shell. Do not include secrets in build arguments.

```sh
docker network create twiggy-local
docker build -t twiggy:local .
docker run --rm --network twiggy-local -e DATABASE_URL twiggy:local npm run db:prepare
docker run --rm --network twiggy-local -p 127.0.0.1:8080:8080 -e DATABASE_URL -e BETTER_AUTH_SECRET -e BETTER_AUTH_URL=http://127.0.0.1:8080 twiggy:local
```

Connect your database container to `twiggy-local` first. For optional local live chat, mount **user ADC** read-only into the running container and supply its path and Vertex settings. The image has no gcloud dependency. Visit `http://127.0.0.1:8080`, test both probes and set `MCP_URL=http://127.0.0.1:8080/mcp` before running `npm run demo:mcp` from the checkout.

## Google Cloud release sequence

1. Verify the reviewed Git SHA and CI. Use a clean checkout. Confirm billing, region availability, model entitlement, quota and the ability to allow public HTTPS traffic. Use [Artifact Registry](https://docs.cloud.google.com/artifact-registry/docs/docker/store-docker-container-images), [Cloud Build](https://docs.cloud.google.com/build/docs/building/build-containers), Run, Cloud SQL Admin, Secret Manager and Vertex APIs. Use an operator authorized to deploy and attach service accounts. Keep build identity separate from runtime.
2. Use one regional Docker repository and a PostgreSQL 18 Enterprise instance, preferably in Mumbai (`asia-south1`). Start with a dedicated vCPU, 3.75 GiB, 10 GiB SSD, automatic growth and backups. Choose regional HA if the downtime risk justifies a standby. With the [managed Cloud SQL attachment](https://docs.cloud.google.com/sql/docs/postgres/connect-run), public IP needs no authorized public client networks. Private IP requires VPC connectivity. Use the second-generation execution environment. Keep identifiers short for the Linux socket limit. `pg` receives the directory `/cloudsql/INSTANCE_CONNECTION_NAME` and supplies the socket suffix.
3. Give [runtime identities](https://docs.cloud.google.com/run/docs/securing/service-identity) Cloud SQL Client and [Secret Accessor](https://docs.cloud.google.com/run/docs/configuring/services/secrets) only on their own secrets. The web identity additionally needs [aiplatform.endpoints.predict](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/access-control) on the inference project. Use a custom role or the broader Vertex AI User role if required. The job needs no model access. The builder needs source read, build log write and repository writer access. The Run service agent reads the image. Never give cloud administration roles to the web service.
4. Create a dedicated database. The migration role needs CONNECT, USAGE and CREATE on its schema and ownership of managed objects. Runtime needs CONNECT, schema USAGE, table reads and writes, sequence USAGE and function execution. Set default privileges for future tables and sequences before migrating. No extension or PostgreSQL superuser is needed. Keep both passwords and the stable Better Auth secret in Secret Manager.
5. Check `gcloud meta list-files-for-upload`. Build the verified checkout with `gcloud builds submit --tag IMAGE:SHA`. Resolve the immutable digest using `gcloud artifacts docker images describe IMAGE:SHA`. Store the SHA, digest, settings and database backup point in the release record.
6. Create or update a [Cloud Run job](https://docs.cloud.google.com/run/docs/create-jobs) with one task, one worker, the SQL attachment, migration credentials and the digest. Set command `npm` and arguments `run,db:prepare`. Run with `gcloud run jobs execute JOB --region REGION --wait`. Check all seven migrations and 120/3,000 field-level matches. Repeat once and expect an empty migration list. A failed job blocks rollout. Never edit applied SQL. Restore a missing file or supply the checksum-matching ZIP. Migration 007 retires legacy evaluation bearers once. Suspend older token issuers during this upgrade.
7. Deploy the same digest as a public service with the runtime identity, SQL attachment, secret versions and exact [deterministic origin](https://docs.cloud.google.com/run/docs/triggering/https-request). Allow unauthenticated invocation at the infrastructure layer. Better Auth and bearer checks still apply. Use 1 vCPU, 1 GiB, concurrency 40, one minimum instance, two maximum, [instance-based billing](https://docs.cloud.google.com/run/docs/configuring/billing-settings) and [3,600-second timeout](https://docs.cloud.google.com/run/docs/configuring/request-timeout). Use `/readyz` for startup and `/healthz` for liveness. Confirm the canonical HTTPS origin matches the service URL before signup.
8. Test signup in incognito, reload, logout, profile isolation, catalog, chat, a declined preview, placement, replay, second approval, cancellation, external SDK and Inspector. Follow [the MCP instructions](README.md#mcp-server) with the real service base. Test on two devices, open a fresh invitation while signed out, finish sign-in in that tab, join, edit in parallel, refresh, revoke and try the old link from a third session. Only the organizer may pay. Interrupt connectivity and verify the saved timeline. Test microphone permission, cancellation, unsupported browser fallback and spoken English and Hindi on real devices.
9. Monitor 401/429/5xx, connection saturation, cold starts, database disk, instance count, Vertex usage, latency and weather fallback. Shared listeners use up to two connections **inside** each pool, irrespective of viewer count. Budget 16 service connections at steady maximum plus the job, admin sessions and rollout overlap. Check PostgreSQL `max_connections`. Reconnect SSE after the platform deadline. Always-on CPU supports simulation without a browser. Request-based CPU or scale to zero delays background work until another request. PostgreSQL timestamps permit catch-up either way.
10. Caps are per process and reset on restart. Use quotas and monitoring for aggregate spend. Budget alerts do not cap billing. Avoid logging headers, bodies, transcripts, invitation URLs or query parameters. On failure, route traffic to a known compatible revision with `gcloud run services update-traffic SERVICE --to-revisions REVISION=100`. A previous release that lacks migration 007 support cannot issue valid credentials on the new schema. Prefer a forward repair or a compatible revision. Never roll back data destructively to fix an app rollout.

See the [container contract](https://docs.cloud.google.com/run/docs/container-contract) and [command reference](https://docs.cloud.google.com/sdk/gcloud/reference/run/deploy) for current flags. Actual hosted operation, ingress policy, regional quota and service account access require deployment-time validation.
