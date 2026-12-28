# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository

Aggregator DPG — the Aggregator-facing app of the Blue Dots / Signal Stack ecosystem. pnpm + Turbo monorepo, TypeScript-only. See `README.md` for the product spec and `SETUP.md` for the local-stack walkthrough.

## Coding principles

Behavioural guidelines to reduce common LLM coding mistakes (from [andrej-karpathy-skills](https://github.com/multica-ai/andrej-karpathy-skills)). They bias toward caution over speed; for trivial tasks, use judgment.

### 1. Think before coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

### 2. Simplicity first

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

When your changes create orphans:

- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: every changed line should trace directly to the user's request.

### 4. Goal-driven execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

## Toolchain

Versions and ports are in `package.json` (`engines`, `packageManager`), `turbo.json`, and `docker-compose.yml`. Two things those files don't tell you:

- **pnpm is required** — other package managers are not supported.
- **AWS S3** is **not** in compose — in the VM/prod posture the API and worker hit real S3 via IAM role / `~/.aws/credentials`. For local dev, object storage is a **MinIO** container behind the `storage` compose profile (started by the dev overlay); see the Local stack run modes note below.

## Common commands

Root `package.json` scripts cover the whole-repo tasks (`pnpm -w build|test|lint|typecheck`, `pnpm dep-check`) and the `stack:*` wrappers; each app/package `package.json` covers its own `dev`/`test`/`db:*`. `Makefile` covers the container targets. The non-obvious ones:

```bash
pnpm --filter <pkg> test -- path/to/file.test.ts   # single test file
pnpm --filter <pkg> test -- -t "test name"         # single test by name
pnpm --filter <pkg> test --coverage                # ≥ 70% line target
```

Stack run modes, env layout, and the VM-deploy checklist live in the `local-stack` skill — including the footgun that `make reset` destroys data volumes. Note `make rebuild-web` is only needed for web **code** changes: the web image takes no `NEXT_PUBLIC_*` build args, so env changes apply on restart (see `apps/web/CLAUDE.md` for the server-resolve-then-pass-down pattern that keeps it that way).

Commits run husky/lint-staged (`prettier --write` + `eslint --fix`) on staged files. Conventional Commits required; **do not bypass with `--no-verify`** (per `CONTRIBUTING.md`).

Commit messages:

- Keep them short: a single Conventional Commits subject line (e.g. `fix(api): reject expired approval tokens`), with a brief body only when the reason isn't obvious.
- **No AI attribution.** Do not add `Co-Authored-By: Claude`, `Generated with Claude Code`, or any other AI/assistant trailer to commit messages or PR descriptions.

## Architecture

### Three deployable apps (`apps/`)

- **`api`** — Fastify BFF on `:4000`. Owns the Aggregator DB (Drizzle + Postgres), Keycloak admin integration, registration/approval flow, bulk-upload entry point, registration links, profile endpoints. Coordinator and org-owner name / email / phone are stored once in a `contact` table (#825, migrations 0025/0026) referenced by `contact_id` — see `apps/api/CLAUDE.md` and, for existing instances, `docs/contact-migration-runbook.md`. Reads upstream Signal Stack (UBI backend) and Jobs Stack; in MVP it has **no write access** to Signal Stack except via the bulk-create paths. Every handler asserts the token's `user_id`; the user id is **never** trusted from the client. Onboarding is **by invite only**: an owner invites orgs (`POST /v1/org/invite`) and coordinators (`POST /v1/user/invite`); the invitee registers through `POST /v1/{org,user}/invite/accept` with the invited email locked, signs in with an emailed code, and `POST /v1/user/activate` makes the account active (no approval step). A service-auth stale-registration prune endpoint removes invitees who never verify. Registration also records an append-only **consent ledger** row in the same transaction as the account (fail-closed: no subject is provisioned without a consent record; the ledger is the only home of consent since migration 0029). Every coordinator belongs to an **organisation** (`organisations`, always on since migration 0028) — see below. Also exposes **contact-support** endpoints (`GET /v1/support/config`, `POST /v1/support`, both authenticated) gated by the per-instance **`SUPPORT_EMAIL`** env: unset ⇒ config reports `enabled:false` and `POST` returns `503 SUPPORT_NOT_CONFIGURED`; set ⇒ the submission is emailed through the API's email transport (`EMAIL_TRANSPORT`: the aggregator mailer by default, or notification-service) with Reply-To = the submitter's email (a failed send is `502 SUPPORT_SEND_FAILED`). The form accepts optional image/video/audio **attachments** (base64 `{filename,contentType,data}`, server-side MIME allowlist + filename sanitisation, up to `SUPPORT_ATTACHMENT_MAX_FILES` files / `SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES` decoded bytes, per-user rate-limited); a coordinator, an organisation owner or the network admin may submit; the SES adapter sends attachment-bearing mail as raw MIME (`Content.Raw` via nodemailer `MailComposer`) while the no-attachment path stays `Content.Simple`. The participant dashboard (`GET /v1/dashboard/items`) returns **draft + live** profiles only by default — paused/retired are excluded; `?lifecycle=draft|live|paused|account_only` narrows to one bucket and `meta.tiles` still counts the full dataset (#562). A **campaign-manager** subsystem drives outbound/export flows on a durable async-job engine (one `campaign_job` row per request, enqueued to the worker and polled for per-item status): `POST /v1/campaign/export` + `GET /v1/campaign/export/{job_id}` (participant PII export, #579), `POST /v1/campaign/voice` + `GET /v1/campaign/voice/{job_id}` (Raya voice-call dispatch, #577), each also listable (`GET /v1/campaign/{channel}` cursor-paged, org- and channel-scoped), plus `GET /v1/campaign/dump` (system-authed download of the latest whole-network non-PII Signals dump the Signals `signals-s3-export` cron publishes, #692). The channel work itself runs in the worker's `campaign` role.
- **`web`** — Next.js 15 (App Router) portal + its own BFF. Anonymous flows hit the backend with a service-account token (`service-token.ts`); authenticated flows attach the user OIDC token via `callApi` (`upstream-client.ts`). Sessions are signed cookies backed by Redis (`lib/session/`). Forms are RJSF-driven from `config/schemas/aggregator/*.json` so non-engineers can evolve the profile/registration forms without code changes. Registration happens only from an invite link (`/register/coordinator?invite=`, `/register/owner?invite=`), with the invited email locked and a required consent checkbox and a read-only Terms/Privacy popup (`components/consent/`) whose Markdown content is loaded from `config/**/consent.json`. The `/profile` page renders that **same** `registration.v1` schema **read-only** (single source via `lib/aggregator-schema.server.ts`, every field disabled) with a stubbed "Request an update" panel over the `x-updatable` fields — never an editable profile form. The Sidebar's "Contact support" entry, in the coordinator portal and the organisation console, appears only when the API reports `SUPPORT_EMAIL` configured (`GET /v1/support/config`, surfaced via `supportEnabled` on `auth-context`). The schema-driven forms render three **custom RJSF widgets** (#778): address autocomplete (single + multi) backed by a pluggable geo provider — Google Places when `GOOGLE_MAPS_API_KEY` is set, the key-less Photon geocoder otherwise, and on a `MAP_PROVIDER=mappls` deployment Mappls: suggestions from the official Mappls browser search plugin (browser `MAPPLS_WEB_KEY`), the picked point from the same plugin's `getPinDetails`, both in the browser with that key (#1232) — and a reference/institute picker reading `colleges-<region>.json` from `REFERENCE_BASE_URL`. Their configuration is resolved **server-side** and published through `FormRuntimeConfigProvider`, never `NEXT_PUBLIC_*`; the datasets are **not** committed here (see `apps/web/CLAUDE.md`). With no `REFERENCE_BASE_URL` the reference picker degrades to a plain text input, which is the behaviour that predates the feature — but the **address** widgets do not: with no `GOOGLE_MAPS_API_KEY` they fall back to the **public** Photon endpoint (`https://photon.komoot.io`), so in the default configuration every keystroke in an address field reaches a third party. A deployment that cannot accept that must set a maps key or point `photonUrl` at its own instance.

- **`worker`** — BullMQ jobs (`bulk-file-process`, `bulk-row-process`, `bulk-finalise`, `cron-watchdog`, `link-metrics-rollup`, `campaign-process`). Consumes the same DB schema + S3 + signalstack-writer. Crontab-style jobs are watchdogged. Bulk CSV parsing is **streamed** (`bulk-file-stream`) to bound memory on large files. The `campaign-process` consumer (worker's `campaign` role) runs the unified campaign async-job pipeline — one `campaign_job` row at a time, dispatching the per-channel handler (export / voice today) and writing item + job status back. A process runs every consumer role by default; set `WORKER_ROLES` (comma-separated subset of `file,row,finalise,cron,campaign`, or `all`) to split roles across pods — e.g. run the CPU-heavy `file` parser in its own deployment. The union of roles across the fleet must cover all five or uploads/campaigns strand.

### Shared packages (`packages/`)

All cross-package consumption goes through **subpath exports** declared in each `package.json`. Common pattern: every service package exports `./interface` (abstract class + Zod schemas), one or more concrete impls (`./postgres`, `./http`, `./memory`), and `./testing` (in-memory fake + `buildX()` helpers). Apps and other packages import from `./interface` and `./testing` only.

- **`shared-primitives`** — `Result<T, E>` (`ok` / `err` / `match`), typed error hierarchy (`BaseError` → `UpstreamError`, `ConfigError`, `AuthError`, `ValidationError`, `DomainError`), branded IDs, shared DTOs (`Filter`, `Paginated<T>`, `Timestamps`), Beckn primitives, aggregator-specific DTOs.
- **`db-schema`** — Drizzle table definitions and inferred types. The single source of truth for the schema; apps import tables from here.
- **`signalstack-writer`** — abstract base + HTTP impl + in-memory fake, shared by the API and worker. (A sibling `participants-writer` package existed until the local `participants` mirror was dropped in migration 0024; Signals is now the sole store of record for participants.) `signalstack-writer` also exposes `fetchDecryptedProfiles` (backs the server-side profile-data CSV export). Its `onboard` call also forwards optional `item_locations` — coordinates the registrant picked from the address autocomplete — so signals stores the picked point instead of re-geocoding the address text (#778). **Auth to Signals is `SIGNALSTACK_AUTH_MODE`-selected: `apikey` (default) sends `SIGNALSTACK_ADMIN_KEY` as `x-api-key`; `bearer` mints a Keycloak client-credentials token via `KeycloakClientCredentialsTokenProvider` instead (requires `SIGNALSTACK_CLIENT_ID`/`_SECRET` + `KEYCLOAK_URL`/`_REALM`, and `SIGNALSTACK_CLIENT_ID` must equal this aggregator's Signals `organization.slug`, asserted at boot).** The SignalStack env fields, the TLS-posture guard, and the client-identity assertion are shared by the api + worker via `@aggregator-dpg/shared-primitives/config` (spread into each `ConfigSchema` so the two processes can't drift).
- **`consent-ledger`** — append-only registration-consent store. Abstract `ConsentLedgerBase` (`./interface`) + `./postgres` / `./memory` / `./testing`; `recordRegistrationConsent` writes a `consent_record` row for a `user` or an `organisation` (typed `user_id` / `org_id` link, `valid_till`) and never throws (`Result<T, BaseError>`); `withExecutor(tx)` binds it to the caller's transaction, which is how registration writes consent in the same transaction as the account (migration 0029). The ledger is the only home of consent and is append-only (a database trigger).
- **`queue`** — BullMQ wiring (queue names, types, connection helpers).
- **`schema-loader`** / **`config-loader`** / **`schema-service`** — config-as-code loaders. Domain/env-specific values come from `config/*.yaml` and `config/schemas/`, **never** hardcoded. `config-loader` also exposes a `./consent` subpath that loads + validates per-audience (`org` / `aggregator`) versioned consent content (`consent.json`), resolved by `AGGREGATOR_NETWORK` / `AGGREGATOR_BRAND` with brand override merge. The consent loader renders the `__SUPPORT_EMAIL__` placeholder in that content to `CONSENT_SUPPORT_EMAIL` (default `hello@bluedotseconomy.org`) at load, so the T&C/Privacy/Grievances contact is deploy-time configurable without editing consent content (#266) — distinct from `SUPPORT_EMAIL` (the contact-form recipient).
- **`network-config`** — per-deployment binding that lets the aggregator run against ANY signalstack network (blue_dot, purple_dot, …) with no hardcoded domain ids / item types / field names. `NetworkConfigLoader` contract (`./interface`) + `./loader` / `./sniffer` / `./paths` / `./testing`, plus `./signals-cta` — the single shared `signals_cta` default rule that both the api and the web client import so the Signals hand-off flag can't drift between the two. Two more shared rules live alongside it (#904): `./uri-fields` (Signals' `URL_PATTERN`, copied verbatim, and `applyUrlRule`, which the loader applies so every `x-uri` and `format: "uri"` field validates exactly as Signals does — scheme optional) and `./field-errors` (Signals' per-field error wording, so the public form and bulk `errors.csv` name the field and never show a raw regex). The brand block also carries an optional `attribution` array (`{label, name, logo?}`, signals-dpg#720) — **opt-in per brand**: only a `brand.json` that declares it changes the `/v1/aggregator-config` payload, so every other deployment is byte-identical to before.
- **`mailer`** — vendor-neutral email adapter shared by the api + worker. `MailerAdapter` contract (`./interface`) with SMTP (default; dev MailHog / customer SMTP) and AWS SES impls chosen by `MAIL_PROVIDER`; `getMailer()` returns a process-wide singleton so the SMTP pool is reused. Attachment-bearing mail is sent as raw MIME; `./testing` provides an in-memory fake.
- **`voice-provider`** — provider-agnostic egress port for the campaign voice channel. `VoiceProviderBase` (`./interface`) with a concrete Raya impl + `./testing`; the worker's `campaign` voice handler dispatches through it behind a **fail-closed** Redis egress gate that bounds our outbound call rate against the provider's budget (unlike the api's fail-open public-submit limiter).
- **`object-storage`** — provider-neutral object storage for bulk-upload CSVs, errors reports and campaign exports. `ObjectStorageBase` (`./interface`) with an S3-compatible impl chosen by `STORAGE_PROVIDER`, logical areas mapped to key prefixes (`./areas`), shared env fields (`./config`), `./testing` fake and a provider `./contract-suite`.
- **`profile-csv`** — server-side CSV builder for the "Export profile data" action. Turns decrypted signalstack profiles into an RFC-4180 CSV (identity columns — name, then phone/mobile — first, remaining `item_state` keys alphabetical), every value neutralised against spreadsheet formula injection. Single default export, no subpaths.
- **`ns-contracts`** — the variables the aggregator sends with each notification-service event (`./interface`: `AGGREGATOR_EVENT_CONTRACTS`, keyed by `AggregatorEventType`, each variable a `NsVariableSpec` with its `sensitive` flag). `tools/ns-catalogue` builds the templates from it, and the api and worker tests check their event variables against it.
- **`tsconfig`** — `base.json`, `node.json`, `next.json` extends-targets.
- **`_template`** — copy-paste scaffold for a new service package (interface + memory + testing).

**Phone numbers.** Every phone is stored and sent to Signals as `+<country code><number>`, checked per country with `PHONE_COUNTRIES` (`packages/shared-primitives/src/phone`). The written convention is `schemas/phone-convention.md` in Blue-Dots-Economy/bluedots-schemas.

### Identity / OIDC

Keycloak realm `bluedots` (imported on first boot from `infra/keycloak/realms/realm.json`). Its confidential clients include `aggregator-portal` (web, OIDC code flow + PKCE), `aggregator-api` (apps/api admin ops, service account), `aggregator-bff` (web BFF anonymous-proxy service account), and `aggregator-notify` (api and worker sending through notification-service; its service account holds only `notification-service` → `notify:send`, and it has no protocol mappers). The `aggregator-api` service account holds `realm-management` roles `manage-users` (user CRUD + role mapping) **and** `manage-realm` (group create/manage for the org hierarchy); `aggregator-bff` holds **no** realm-management roles — it only mints a service-account token to call the aggregator API, so a BFF-secret leak cannot administer the realm (the BFF must never reuse the `aggregator-api` client). Client secrets are **not** committed in the realm JSON — `render-realm.sh` substitutes `__AGGREGATOR_{API,PORTAL,BFF}_SECRET__` from `KEYCLOAK_ADMIN_CLIENT_SECRET` / `OIDC_CLIENT_SECRET` / `BFF_SERVICE_CLIENT_SECRET` at container boot and fails hard if any is unset. `__AGGREGATOR_NOTIFY_SECRET__` gets a random value generated at boot when unset (never a fixed default, because the root compose exposes Keycloak publicly at `/auth/` and does not send through notification-service); `local-setup` sets it from `NOTIFY_CLIENT_SECRET`. The realm ships an `org_owner` realm role (required on every instance); it is assigned to an org owner at org approval (and by `train enable-owners` for owners approved before Phase 5), and the portal gate admits it. A custom OTP-by-email/phone authenticator SPI is bundled at `infra/keycloak/providers/keycloak-otp-1.4.0-SNAPSHOT.jar` (the same build the deployment image uses) and rebuilt from <https://github.com/Blue-Dots-Economy/keycloak-otp-authenticator> — this copy is **local-dev only** (Compose bind-mounts it into the stock Keycloak image, and `start-dev` re-indexes providers on every boot). The **deployment** Keycloak image — the same SPI baked in with `kc.sh build` pre-run — is built in the **bluedots-automation** repo at `dockerfiles/keycloak/` and published as `ghcr.io/<owner>/keycloak-server`; Keycloak is a shared common service for both DPGs, so its image and its deployment realm are owned there, not here. Nothing in `infra/keycloak/` is upstream of that: treat the two as independent (see `scripts/build-realm.sh` in that repo). The per-network **login theme** image is still built here (`infra/keycloak/themes.Dockerfile`, `build-theme-image.sh`, `keycloak-theme-build.yaml`), because its brand strings come from this repo's `config/<network>[/<brand>]/keycloak.env`. A post-import init script (`infra/keycloak/init/apply-user-profile.sh`) enables unmanaged attributes + applies SMTP config, and declares `user_id`, `decision_made`, `aggregator_type`, `org_id`, `signalstack_org_id` and `roles` **admin-only** (they drive the portal gate and the token claims the apps and the RBAC edge act on, and are written only by the API's service account; the boot fails if they are not admin-only). `user_id` is the user's `users.id`; `aggregator-portal` and `campaign-manager` map it into their tokens, and the init script removes the mapper of its former name, `aggregator_id`, from existing realms. It keeps `aggregator_id` declared admin-only while any user still stores a value, and drops the declaration once `instance-upgrade remove-aggregator-id` has removed them. `roles` is multivalued and mapped into the access token, where the Envoy + OPA edge reads it (`docs/rbac/rbac-edge-enforcement.md`); the same `keycloak-init` sidecar then runs `apply-portal-gate.py`, which reconciles the `aggregator-portal` entitlement gate over the admin REST API on every boot (realm import only applies to an empty realm). The gate denies a user who has neither a `user_id` nor the `org_owner` role nor `decision_made = invited`, and a coordinator whose `decision_made` is neither `approved` nor `invited` (an invitee signs in once with an email code and the portal then activates it); the same change must reach the deployment realm in bluedots-automation. That script is verify-first (its verifier is unit-tested in `infra/keycloak/init/test_apply_portal_gate.py`, and an older gate fails it and is rebuilt) — a no-op when the gate is already correct — and fail-closed: it builds and verifies the replacement flow tree before rebinding the client, and on any failure restores the previous binding, prints `GATE NOT APPLIED`, and exits non-zero rather than leaving the portal on the ungated default browser flow. Two protocol mappers (`user_id`, `phone_number` user attributes → token claims) **must be added by hand** after a fresh import — see `SETUP.md` §5; without them the profile endpoint returns `403 MISSING_USER_ID`. `aggregator-portal` also maps the `signals-api` audience and `signals_acting_orgs` (from `org_id`, the coordinator's `organisations.id`, single value) so the API can forward a coordinator's token to Signals; the init script adds both to existing realms, or updates them when their config differs, and `infra/keycloak/realms/check-portal-signals-mappers.sh` asserts them in `realm.json`. Token verification is issuer-scoped **plus** client-scoped — `access-token.ts` enforces an `azp` allow-list (`KEYCLOAK_ALLOWED_AZP`, default `aggregator-portal,aggregator-api,aggregator-bff`) on both the user and service-account paths, plus an opt-in audience check (`KEYCLOAK_EXPECTED_AUDIENCE`, which needs the realm `oidc-audience-mapper`); both no-op when unset.

### Organisations (always on since migration 0028)

`aggregator_orgs` became `organisations` and the `ORG_HIERARCHY_ENABLED` flag is gone. There is exactly one `network_facilitator` org (the root) and every other org is an `aggregator` org under it — directly, or under another active aggregator org picked at registration (`parent_id`), within the instance's depth, children and total-org limits (`docs/org-hierarchy.md`). There is no Default org: migration 0041 removes the one 0028 created and refuses while anything still references it, so an existing instance moves or deletes its Default-org coordinators first (adhoc-scripts `coordinator-org-move`). The root's slug / name / owner are placeholders in the migration and are reconciled from config at every boot (`services/organisation-root.ts`: `brand.url_slug`, the network name, the first `ADMIN_EMAILS`). An org joins through an invite from its parent's owner (`POST /v1/org/invite` → `POST /v1/org/invite/accept`): the org, its mirrored Keycloak group and its owner are created pending, and the owner's first email sign-in activates them (owner granted `org_owner` and added to the group). Since Phase 5 org owners and the network admin (the root's owner) **sign in** to the same portal and use the console APIs `/v1/user/*` and `/v1/org/*` (invite and manage; out of reach answers 404). Reach is one level down for everyone, the network admin included: an owner sees its own orgs and, view-only, their direct children (the network admin, which owns the root, sees the top-level orgs); nothing deeper is visible, and coordinators are visible only in the orgs one owns. Every Org Admin holds `orgs.onboard` (migration 0035), so every owner can invite orgs under its own; the network admin invites top-level orgs. An org's details, name included, are edited by its owner only; the network admin sees them read-only. An org's `known_as` is set by the owner of its parent (the network admin for a top-level org), from the parent's own list of values (table `org_known_as`, one row per org; `known_as_values` on the wire) — see `apps/api/CLAUDE.md` and, for the RBAC work that builds on it, `docs/plans/phase-5-rbac-handoff.md`. A coordinator's org comes from its invite and is stored in `users.org_id`. `url`, `locations`, company and GST belong to the org and are rendered for its coordinators, falling back to the coordinator's own values (`users.legacy_org_details`); see `apps/api/CLAUDE.md`.

### Local stack run modes

Three modes (hybrid dev, docker-only VM/prod-like, and the unified full-ecosystem stack in `local-setup/`), the TLS/`INSTANCE_ENV` posture guard, and the VM-deploy checklist are all in the **`local-stack` skill** — read it before touching compose files, `.env`, or `infra/env.template`.

## Nested docs

Auto-loaded when working inside their subtree — read the relevant one before making changes there: `apps/api/CLAUDE.md` (per-file auth-wrapper pattern, registration status state machine, consent-ledger rollback contract, the Keycloak retry gap, organisations (root, scoping, org details), bulk-upload API/worker boundary), `apps/web/CLAUDE.md` (anonymous-vs-authenticated helper invariant, session/auth-context, the dual-mode registration/profile schema rendering, consent content flow), `apps/worker/CLAUDE.md` (the `WORKER_ROLES` per-process-only coverage check, the `link-metrics-rollup.ts` double-count risk), `packages/queue/README.md` (the atomic Lua row-commit script).

## Project rules (`.claude/rules/`)

These apply to every code change. Some load always; some are path-scoped and only enter context when you touch a matching file (frontmatter `paths:` — see each file):

- **`error-handling.md`**, **`logging-observability.md`**, **`configuration-discipline.md`**, **`code-documentation.md`** — **always loaded**, genuinely repo-wide (external-call timeouts/retry/typed errors; structured pino logging; no hardcoded domain/env values, and every limit, duration, count or business rule a named, explained value; TSDoc on every public API).
- **`pull-requests.md`** — **always loaded**. One PR per block (api, worker, web, infra/config), with package and doc changes in the PR of the block they belong to, linked as a GitHub stack with `gh stack`; a combined PR only for a small change and only with the user's explicit approval; CI started by hand on stacked PRs.
- **`base-class-pattern.md`** + **`interfaces.md`** — **path-scoped** to `packages/*/src/**`, `apps/api/src/services/**`, `apps/web/src/lib/{oidc,session}/**` (the only places this repo authors an `interface.ts`-style abstract-class contract — `apps/worker` never does). Every cross-package contract is an `abstract class` (NOT a TS `interface`), schema/DTO naming (`<Entity>Schema`, `Create<Entity>Input`, etc.), `Result<T, BaseError>` returns, never throw across a service boundary.
- **`testing.md`** — **path-scoped** to `packages/*/src/testing.ts`, `packages/*/src/testing/**`, `apps/api/src/services/**` (wherever the `./testing` fake-subpath convention actually lives). Fakes over `vi.mock()`, extend the in-memory impl, `seed()` + `build<Entity>()` helpers.
- **`testing-requirements.md`** — **path-scoped** to any test file (`**/*.test.ts(x)`, `**/*.integration.test.ts`, `**/__tests__/**`) — applies repo-wide including `apps/web`/`apps/worker` tests that don't use the fake-subpath convention. Vitest only, ≥70% line coverage, `.integration.test.ts` excluded from `pnpm -w test`.
- **`typescript-style.md`** — **path-scoped** to `**/*.ts(x)`. Language baseline: no `any`, no `as` casts (validate with Zod), `===`, string-literal unions over `enum`, discriminated unions over optional-field piles, `Promise.all` for independent calls, named exports. It defers to `interfaces.md` on service contracts (abstract class, not `interface`) and to `error-handling.md` on `Result` vs throwing.
- **`api-design.md`** — **path-scoped** to `apps/api/src/routes/**`, `apps/api/src/errors/**` and `openapi.json`. The shared API standard (`docs/standards/api-standard.md`): problem+json errors, add-only `/v1`, cursor paging, `Idempotency-Key` on creates, `If-Match` on contested writes; the `API standard` CI workflow blocks new lint findings and breaking changes.
- **`react-components.md`** — **path-scoped** to `apps/web/src/**/*.tsx` and `apps/web/src/hooks/**`. Component size, stable list keys, no state mutation, functional setters, derive-don't-mirror, minimal effects with cleanup, and no data fetching in `useEffect`.
- **`nextjs-app-router.md`** — **path-scoped** to `apps/web/src/{app,components,lib}/**` and `middleware.ts`. Framework baseline under `apps/web/CLAUDE.md`: thin `page.tsx`, `Link` for internal navigation, `params`/`searchParams` are awaited untrusted input, Server Components by default with `"use client"` at the smallest leaf, validate-and-authorise inside every Server Action and Route Handler, no secrets past `NEXT_PUBLIC_*`, stream with `loading.tsx`.

`.dependency-cruiser.cjs` enforces the interface-boundary rules at CI time. Run `pnpm dep-check` locally before pushing; it's a required CI step.

## CI

See `.github/workflows/ci.yml` for the job graph and `docs/ci-required-checks.md` for which checks branch protection requires (and which are deliberately advisory).

The split between the workflows is load-bearing: **`ci.yml` checks, `build-images.yml` publishes, and the two are connected by a gate rather than by `needs:`.**

- **`ci.yml`** — `pull_request` into `main`/`develop`/`feature` and `push` to `main`/`develop`. Lint, type-check, build (with the OpenAPI and RBAC route-table drift checks) and the unit tests with coverage (API, other packages, and the web suite in two shards) run as parallel jobs; the `CI` job waits for them and is the one required check. A `sonar` job scans the coverage afterwards and does not hold up `CI`. A second job, `smoke-image`, builds `api`, `web` and `worker` on the PR path with `push: false` — build only, because `server.ts` awaits `runMigrations()`, `getNetworkConfig()` and `loadEmailMessageOverrides()` at startup, so a boot probe would need Postgres, Redis and config fixtures and would go red for a missing service rather than a real defect. There is **no `feature` push trigger and no tag trigger** (#756): both existed only to drive the `docker` matrix, which no longer lives here.
- **`build-images.yml`** — publishes `api`, `web` and `worker` to GHCR on a **release tag** (`v*.*.*`, `20*-s*-rc*`, and the per-app `api-v*.*.*` / `web-v*.*.*` / `worker-v*.*.*`) or a manual run. No branch push publishes (#756). `:latest` is gone with the branch triggers — it was gated on `{{is_default_branch}}`, so it tracked the main branch rather than the last release, and nothing pins it.
- **`create-release.yml`** — the front door for cutting a release. Dispatch it with a tag name and a base branch (`base` is only for `v*.*.*`/extra tags. The `docs_only` input re-publishes an existing tag's notes to the docs PR.); it checks CI, creates the tag and the GitHub release with notes taken from the release PR sections (curated, not PR titles) in one API call, then dispatches the image build. `dry_run` previews the notes without creating anything. Its tag validation accepts the per-app prefixes as well as the org-wide patterns.
- **`keycloak-theme-build.yaml`** (dispatch-only, parameterised by network and brand) and **`openapi-sync.yml`** / **`security.yml`** are unrelated to the release path. Note `release.yml` was deleted: it ran changesets, had never executed once, and the repo's release tags were always cut by hand.

**The CI gate (Blue-Dots-Economy/signals-dpg#765).** Publishing used to be gated by `needs: ci` on the `docker` job. #756 moved publishing into its own workflow, and `needs:` cannot reach across workflows, so the dependency is now a lookup: both `build-images.yml`'s `verify-ci` job and `create-release.yml` query `ci.yml` runs for the commit and refuse unless one concluded `success`. Three things about it are deliberate and easy to undo by accident:

- It reads **workflow runs**, not check runs, so it stays correct if the job names or the job graph inside CI change.
- It **fails closed when there are zero runs**. That is the realistic accident (a tag on a commit CI never saw), not a tag on a commit CI rejected; a "did it fail?" test would wave it through.
- Both carry a `skip_ci_check` input for an emergency publish, which logs a warning naming the commit so the bypass is visible.

**Sprint tags come in three kinds, each cut from its own branch: candidate `YYYYMM-sN-rcN` from `develop`, release `YYYYMM-sN` from `main`, hotfix `YYYYMM-sN.M` from `release/YYYYMM-sN`. Never `feature`.** Cutting the release tag also creates `release/<sprint>`; hotfixes are PRs into that branch, and `sync-release-branch.yml` opens carry-back PRs into `develop` and `feature` (merge commit, not squash). `base` is only for `v*.*.*` and extra tags (default `main`; `develop` or `main`), sprint tags ignore it. Merges into `feature` run no CI — `pull_request` runs record the PR head, not the resulting merge commit — so the gate will refuse a tag cut there.

**Two GitHub behaviours the release path depends on**, both of which look like bugs when you hit them: a tag pushed with `GITHUB_TOKEN` does **not** trigger `on: push: tags` (GitHub suppresses it to prevent recursion), which is why `create-release.yml` creates the tag through the REST API and then dispatches the build explicitly; and a workflow is **not dispatchable until it exists on the default branch**, so `create-release.yml` will not appear in the Actions tab while it sits on a side branch.

## Authoring pull requests

Split a change into one PR per block and stack them, as `.claude/rules/pull-requests.md` sets out. When you open a PR, include an **In Plain Terms** section in the description: a short, jargon-free explanation a non-expert teammate can follow — what the problem was and what the change does, in everyday language — alongside the usual Summary / Release Notes. Skip it only for a pure chore with no behavioural effect. This lives here as a Claude authoring rule rather than in the GitHub PR template on purpose, so PRs opened from other tools/flows aren't forced through it. For release and promotion PRs, use the `release-pr-notes` skill from the `bluedots` plugin marketplace; it writes every release section, including Breaking changes / config and What users will notice.
