# Aggregator DPG — Local Setup

End-to-end guide for running the Aggregator Portal + API on a fresh machine. The product spec lives in [`README.md`](README.md); this file is the operational quickstart.

---

## 1. Prerequisites

| Tool                    | Version | Notes                                                                        |
| ----------------------- | ------- | ---------------------------------------------------------------------------- |
| Node.js                 | 22 LTS  | The repo's `engines` field asks for `>=24` but 22 works for dev (CI runs 24) |
| pnpm                    | 10.x    | `npm i -g pnpm`                                                              |
| Docker + Docker Compose | recent  | For Postgres, Keycloak, Redis, Mailpit                                       |
| AWS CLI + S3 bucket     | latest  | Object storage (CSV uploads, QR PNGs, errors.csv). IAM role on the VM.       |
| `openssl`               | any     | Generating session + approval-token secrets                                  |

Optional but recommended:

- A Mac/Linux shell, or native Windows (Docker Desktop). On Windows use the `pnpm stack:*` scripts (`make` not required) — see QUICKSTART.md §3 "Windows note". WSL2 also works.
- A REST client (Postman, curl, HTTPie) for poking the API directly.

---

## 2. Clone and install

```bash
git clone <repo-url> aggregator-dpg
cd aggregator-dpg
pnpm install
```

This installs every workspace under `apps/*` and `packages/*` in one shot.

---

## 3. Bootstrap the local stack

There are two supported run modes:

| Mode                             | Use when                                                     | Sections to follow |
| -------------------------------- | ------------------------------------------------------------ | ------------------ |
| **Hybrid (dev)**                 | Active development with hot-reload of API/web outside docker | §3 → §9            |
| **Docker-only (prod-like / VM)** | Running everything (api + web + foundations) in containers   | §3 → §3a → §6 → §8 |

For docker-only deploys (single VM, staging, prod), see **§3a** below. For local dev with hot-reload, continue with §3.

A single Docker Compose file brings up every backing service. The first run pulls images (~1.5 GB) and starts:

| Service  | Host port                  | Purpose                                                                                         |
| -------- | -------------------------- | ----------------------------------------------------------------------------------------------- |
| Postgres | `5433` → 5432              | Aggregator DB (5433 leaves system Postgres on 5432 untouched)                                   |
| Keycloak | `8080`                     | OIDC, OTP authenticator, admin REST API                                                         |
| Redis    | `6379`                     | BFF session store, future BullMQ queues                                                         |
| Mailpit  | `1025` (SMTP), `8025` (UI) | Catches Keycloak's sign-in codes at <http://localhost:8025>; the aggregator sends no email here |

Object storage (S3) is **not** in compose. The api + worker talk to AWS S3
directly via the regional endpoint and IAM-role credentials. On the VM, the
EC2 instance profile must grant `s3:{Get,Put,Head,Delete}Object` on
`arn:aws:s3:::${S3_BUCKET}/*` and `s3:ListBucket` on the bucket. Locally,
the SDK picks up creds from `~/.aws/credentials` (run `aws configure`).

Compose needs a couple of secrets injected via the **root** `.env`:

```bash
cp .env.example .env

# Minimum required values (populate the rest only if you want real SMTP)
SESSION_KEY=$(openssl rand -hex 32)
KEYCLOAK_CLIENT_SECRET=change-me   # any value; KC will accept it on first import
```

Then bring everything up:

```bash
docker compose up -d
docker compose ps   # wait until aggregator-keycloak is "healthy"
```

The Keycloak realm is auto-imported from `infra/keycloak/realms/realm.json` on container start. The custom OTP authenticator SPI is bundled at `infra/keycloak/providers/keycloak-otp-1.4.0-SNAPSHOT.jar` and mounted into `/opt/keycloak/providers/` by Compose, so login-by-OTP works out of the box. The JAR is committed to the repo to keep first-time setup zero-friction; rebuild it from <https://github.com/Blue-Dots-Economy/keycloak-otp-authenticator> when you bump the version (`make kc-plugin`).

> This JAR copy serves **local dev only**. The image that runs in real environments is built in the **bluedots-automation** repo (`dockerfiles/keycloak/` → `ghcr.io/<owner>/keycloak-server`), which bakes the SPI in and pre-runs `kc.sh build`. Keycloak is a shared common service for both DPGs, so bumping the JAR here does **not** change any deployment — that needs the same bump in bluedots-automation followed by an image rebuild. See `dockerfiles/keycloak/providers/README.md` there.

---

## 3a. Docker-only run (web + api in containers)

Use this when deploying to a VM, staging, or any host where you want everything in containers (no `pnpm dev`). All env values live in a **single root `.env`** sectioned per service.

### One-shot setup

```bash
make setup        # copies infra/env.template → .env (mode 600) AND adds `127.0.0.1 keycloak` to /etc/hosts
# edit .env — fill every change-me-* and generate secrets:
#   SESSION_KEY=$(openssl rand -hex 32)
#   APPROVAL_TOKEN_SECRET=$(openssl rand -hex 32)
make up           # docker compose up -d --build
```

> **Cross-platform / Windows:** every `make <target>` for the local stack has a `pnpm stack:<target>` equivalent (`setup`, `up`, `down`, `reset`, `logs`, `ps`, `psql`, `rebuild-web`), both driven by `scripts/stack.mjs`. On native Windows (no WSL2) use the pnpm form; `make` is not required. See QUICKSTART.md §3 "Windows note".

### Why `/etc/hosts` needs `127.0.0.1 keycloak`

When the web container is inside docker, browser and web container must resolve the OIDC issuer URL to the SAME Keycloak. With `OIDC_ISSUER=http://keycloak:8080/...`:

- Browser: `keycloak` → `127.0.0.1` (via /etc/hosts) → docker port `8080` → keycloak container ✓
- Web container: `keycloak` → docker DNS → keycloak container ✓

Both sides agree, JWT issuer claim validates. Without the hosts entry, browser cannot resolve `keycloak` and OIDC redirect fails.

`make setup` (or `pnpm stack:setup`) is idempotent — safe to re-run; it never duplicates host entries.

### `.env` structure

The template at `infra/env.template` is sectioned per service with config + secrets subsections:

```
# ════════════ postgres ════════════
# --- config ---
POSTGRES_USER=...
# --- secrets ---
POSTGRES_PASSWORD=...

# ════════════ api ════════════
# --- config ---
LOG_LEVEL=info
# --- secrets ---
APPROVAL_TOKEN_SECRET=...
```

Same structure ports cleanly to Kubernetes later (config block → ConfigMap, secrets block → Secret).

### VM deploy

When moving from localhost to a VM, replace `localhost` and `keycloak` everywhere in `.env` with the VM hostname/IP, then:

```bash
docker compose up -d           # no --build needed for an env change: the web image
                               # carries no NEXT_PUBLIC_* values, so every setting
                               # is read at runtime. Rebuild only for code changes.
```

Also update Keycloak realm client `aggregator-portal` → **Valid Redirect URIs** + **Web Origins** to match the new portal URL.

---

## 4. App-specific environment files

Two apps run outside Compose during development:

```bash
# Aggregator API (Fastify, port 4000)
cp apps/api/.env.example apps/api/.env

# Aggregator Web BFF (Next.js, port 3000)
cp apps/web/.env.example apps/web/.env
```

### apps/api/.env — required edits

```dotenv
# Approval JWT signing key — must be ≥ 32 chars
APPROVAL_TOKEN_SECRET=<openssl rand -hex 32>

# notification-service sends every aggregator email. The root and hybrid
# stacks do not run it, so they send no aggregator email: leave these unset and
# set EMAIL_DISABLED=true, or the API refuses to boot.
# Set them only against the local-setup/ stack (LOCAL_SETUP.md §11, Track B),
# and then remove EMAIL_DISABLED. Set both or neither: one without the other
# stops the API from booting.
EMAIL_DISABLED=true
# NOTIFICATION_SERVICE_ENDPOINT=http://localhost:3001
# NOTIFY_CLIENT_SECRET=<secret of the aggregator-notify Keycloak client>
# ADMIN_EMAILS=admin@yourorg.in
```

- `SUPPORT_EMAIL` — recipient for the portal "Contact support" form (Sidebar). Unset ⇒ the button is hidden and the endpoint returns 503. Sent through notification-service; Reply-To is the submitting coordinator. Without notification-service (the root and hybrid stacks) the form is hidden and the endpoint returns 503 too, even with `SUPPORT_EMAIL` set; against the `local-setup/` stack the mail lands in its Mailpit (`:8025`).
- `SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES` / `SUPPORT_ATTACHMENT_MAX_FILES` — attachment budget for that form (defaults 5 MB total across 3 files). The form reads them from `GET /v1/support/config`, so raising them needs no web rebuild, and the route's HTTP body limit is derived from the byte budget rather than configured separately. Two ceilings sit above them: a proxy or ingress in front of the BFF must allow the larger body (~7 MB for a 5 MB budget, since base64 inflates by 4/3), and notification-service's own limits (`NOTIFY_ATTACHMENT_MAX_FILES` / `NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES`), which the API checks at boot.
- **The support mailbox must scan attachments.** The API checks the client-declared `contentType` against an allowlist and never inspects the bytes, so it filters honest mistakes (a PDF, a zip) but not a renamed executable declared as `image/png`. Content safety belongs to the receiving mailbox: whatever is behind `SUPPORT_EMAIL` must have malware/attachment scanning enabled, and agents should treat these as inbound attachments from unvetted users. Unset `SUPPORT_EMAIL` to disable the form entirely.

The realm import does **not** carry literal client secrets — `render-realm.sh` substitutes them from `KEYCLOAK_ADMIN_CLIENT_SECRET` (→ `aggregator-api`), `OIDC_CLIENT_SECRET` (→ `aggregator-portal`), and `BFF_SERVICE_CLIENT_SECRET` (→ `aggregator-bff`) at Keycloak boot, and fails hard if any is unset. Choose the secrets yourself; the app-side value must equal the value Keycloak rendered. The BFF uses the dedicated minimal-scope `aggregator-bff` client — **never** the `aggregator-api` client (which holds realm-management).

### apps/web/.env — required edits

```dotenv
SESSION_KEY=<openssl rand -hex 32>          # different value from the API one
OIDC_CLIENT_SECRET=<aggregator-portal secret — same value Keycloak rendered>
BFF_SERVICE_CLIENT_ID=aggregator-bff
BFF_SERVICE_CLIENT_SECRET=<aggregator-bff secret — same value Keycloak rendered>
```

How to read the Keycloak client secrets the first time:

1. Open <http://localhost:8080/admin> (admin / `admin` per the Compose file).
2. Switch to the `aggregator` realm (top-left dropdown).
3. **Clients → `aggregator-portal` → Credentials** → copy "Client secret" → paste into `apps/web/.env` as `OIDC_CLIENT_SECRET`.
4. **Clients → `aggregator-api` → Credentials** → copy "Client secret" → paste into `apps/api/.env` → `KEYCLOAK_ADMIN_CLIENT_SECRET`.
5. **Clients → `aggregator-bff` → Credentials** → copy "Client secret" → paste into `apps/web/.env` → `BFF_SERVICE_CLIENT_SECRET`.

---

## 5. Keycloak realm — one-time mappers

The realm import covers most settings. Two protocol mappers must be added by hand so access tokens carry the claims our API verifies.

**Clients → `aggregator-portal` → Client scopes → `aggregator-portal-dedicated` → Add mapper → By configuration → User Attribute**

| Field               | Value     |
| ------------------- | --------- |
| Name                | `user_id` |
| User Attribute      | `user_id` |
| Token Claim Name    | `user_id` |
| Claim JSON Type     | String    |
| Add to ID token     | ON        |
| Add to access token | ON        |
| Add to userinfo     | ON        |
| Multivalued         | OFF       |

Repeat the steps for the `phoneNumber` attribute (token claim name `phone_number`). Without these mappers the profile endpoint returns `403 MISSING_USER_ID`.

### Signals token claims and offline sessions

The init script (`infra/keycloak/init/apply-user-profile.sh`) adds these to an existing realm; a fresh import has them already. `bash infra/keycloak/realms/check-portal-signals-mappers.sh` checks the realm file (CI runs it).

- `aggregator-portal` mappers `signals-api-audience` and `signals_acting_orgs` (from the coordinator's `org_id`, single value, access token only): Signals accepts the portal token on its forwarded-token path.
- Offline sessions: idle 3 days, at most 30 days. The portal does not need `offline_access`: bulk uploads, registration links and campaigns call Signals with the service token.

### Portal entitlement gate (shared realm)

The realm is shared with signals-dpg, so every Signals participant is also a valid realm user. Without a gate they can complete the whole OTP login against `aggregator-portal` and are only turned away afterwards, at the BFF callback (`NO_USER_ID` → `org_no_portal`).

`aggregator-portal` therefore has its own browser flow, `aggregator-portal-browser`, bound via `authenticationFlowBindingOverrides`. It is `aggregator-otp-browser` plus two conditional gates that deny **before** `otp-channel-choice-form` sends a code:

| Gate                 | Condition                                        | Denies                                     |
| -------------------- | ------------------------------------------------ | ------------------------------------------ |
| `gate-*-coordinator` | user has no `user_id` attribute                  | Signals participants, org owners           |
| `gate-*-approved`    | `decision_made` is absent, `pending`, `rejected` | unapproved / rejected coordinator sign-ups |

Each gate exists twice — once inside the OTP forms sub-flow (the pre-OTP rejection) and once at the top level, because a user with a live Keycloak SSO cookie satisfies `auth-cookie` and never enters the forms sub-flow at all.

`signals-ui` is untouched: the realm-wide `browserFlow` is still `aggregator-otp-browser`.

Two constraints worth knowing before editing this part of the realm:

- The bound flow carries a **pinned `id`**. Realm import resolves `authenticationFlowBindingOverrides` by flow ID, not alias, and flow IDs are unique per Keycloak instance — so one Keycloak cannot import this realm twice under two names.
- The ALTERNATIVE pair (`auth-cookie` / OTP forms) is nested inside `aggregator-portal-auth`. Keycloak **ignores every ALTERNATIVE at a level that also holds REQUIRED or CONDITIONAL executions**, so the gates cannot be siblings of the alternatives.

`--import-realm` only runs against an empty realm, so an already-imported realm needs the change applied over the admin REST API instead. **The `keycloak-init` sidecar now does this automatically on every `up`** (`apply-user-profile.sh` then `apply-portal-gate.py`), so a redeploy onto an existing realm cannot silently leave the portal ungated. No manual step is required.

To run it by hand (e.g. against a remote Keycloak):

```bash
KC_ADMIN_PASSWORD=<admin password> \
  python3 infra/keycloak/init/apply-portal-gate.py
# override KC_URL / KC_REALM / KC_ADMIN_USERNAME as needed
```

The script is safe to run repeatedly and is **fail-closed**:

- It verifies the currently bound flow first and exits 0 without writing anything when the gate is already correct — so a freshly imported realm keeps its pinned flow ID rather than being rebuilt.
- When it does rebuild, it builds and verifies the complete new flow tree **before** rebinding the client, then deletes the old tree. Verification asserts both gates are present and that they precede `otp-channel-choice-form` — the ordering that stops a code being issued to an ineligible user.
- Any failure restores the entry-time binding, prints `GATE NOT APPLIED`, and exits non-zero (failing the sidecar). It never parks `aggregator-portal` on the ungated default browser flow to do its work.
- Rebuilds use `-gN`-suffixed flow aliases, because Keycloak aliases are realm-unique and the new tree must coexist with the live one. Only the first apply on a clean realm uses the canonical aliases plus the pinned ID.

---

## 6. Database migrations

```bash
pnpm --filter @aggregator-dpg/api db:migrate
```

This applies `apps/api/drizzle/migrations/0000_init.sql`, creating the two tables in the `aggregator-dpg` database:

- `aggregators` (id, org_slug, type, created_at, updated_at)
- `aggregator_profiles` (aggregator_id FK CASCADE, schema_version, data, consent, created_by, updated_by, created_at, updated_at)

Verify:

```bash
docker exec aggregator-postgres psql -U aggregator -d aggregator -c '\dt'
```

---

## 7. Run the apps

Two terminals:

```bash
# Terminal 1 — Fastify API on :4000
pnpm --filter @aggregator-dpg/api dev

# Terminal 2 — Next.js portal + BFF on :3000
pnpm --filter @aggregator-dpg/web dev
```

Health checks:

```bash
curl -s http://localhost:4000/health/live    # {"status":"ok"}
curl -s http://localhost:3000                 # 200 (login page)
```

---

## 8. Smoke test the registration flow

```text
1.  Visit http://localhost:3000/register
2.  Fill the 4-field form (type, organisation, email, phone) and submit
3.  Open http://localhost:8025 — admin email lands there with Approve / Reject links
4.  Click "Approve" → confirmation page → Approve button → applicant gets a welcome email
5.  Visit http://localhost:3000/login → sign in with the registered email or phone (OTP)
6.  Keycloak prompts for first/last name (UPDATE_PROFILE required action)
7.  After fill, you land on the Blue Dots portal. Profile page shows the data.
```

> **If you previously ran the stack (before this commit):** the realm import used to
> ship two seed users (`testuser@example.com` / `+919876543210` and
> `alice@example.com` / `+919812345678`) that are now removed. They may still live
> in your Keycloak DB from a prior boot — register with a different phone/email,
> or wipe the volume once with `docker compose down -v && make up`.

---

## 9. Common workspace commands

```bash
# Run all tests across the monorepo
pnpm -w test

# Per-app
pnpm --filter @aggregator-dpg/api test
pnpm --filter @aggregator-dpg/web test

# Coverage
pnpm --filter @aggregator-dpg/api test:coverage

# Lint + typecheck (everything)
pnpm -w lint
pnpm -w typecheck

# Generate a new Drizzle migration after editing schema.ts
pnpm --filter @aggregator-dpg/api db:generate

# Apply migrations
pnpm --filter @aggregator-dpg/api db:migrate
```

---

## 10. Project layout (registration-flow scope)

```
apps/
  api/                     Fastify backend
    drizzle/migrations/    Drizzle SQL migrations (one per schema bump)
    src/
      app.ts               Fastify wiring (cors, formbody, sensible)
      server.ts            Process entrypoint (loads env via env.ts)
      env.ts               Loads apps/api/.env early
      config.ts            Zod-validated env config
      db/
        schema.ts          Drizzle table definitions
        client.ts          pg.Pool + Drizzle singleton
        migrate.ts         Migration runner
      routes/
        aggregator-registrations.ts   POST /v1/user/invite/accept, GET /v1/user/invite/read
        aggregator-approvals.ts       Admin-side review pages + decision POST
        aggregator-profile.ts         GET/PATCH /v1/aggregators/profile/me
        health.ts
      services/
        aggregator-store/             Postgres + in-memory + fake (per the rules)
        aggregator-profile-store/     Same shape as aggregator-store
        idp-admin/                    Keycloak admin REST adapter
        notify/                       notification-service email transport and event values
        approval-token.ts             Sign / verify approval JWT (HS256)
        registration-validator.ts     Ajv 2020 compile of registration.v1.json
        profile-validator.ts          Ajv 2020 compile of profile.v1.json
        slug.ts                       slugify + random suffix
        phone.ts                      E.164 normalisation
        auth/access-token.ts          KC JWKS verify (user + service tokens)
      views/
        approval-pages.ts             Server-rendered HTML for admin flow
  web/                     Next.js BFF + portal
    src/
      app/
        api/auth/                     OIDC login / callback / logout / me
        api/aggregator/register       Anonymous registration proxy (service token)
        api/aggregator/profile/me     GET/PATCH proxy (user token via callApi)
        (public)/login                Login page
        (public)/register             Registration form (RJSF)
        (protected)/profile/complete  First-login profile completion form (RJSF)
        (protected)/profile           Active profile view
      lib/
        oidc/                         OIDC client + adapter
        session/                      Memory + Redis session stores
        upstream-client.ts            User-token attached fetch (callApi)
        service-token.ts              Service-account token cache (BFF → backend)
        cookies.ts                    Signed flow cookie + session cookie helpers
config/
  schemas/aggregator/
    registration.v1.json   4-field pre-approval schema
    registration.v1.ui.json
    profile.v1.json        Post-login profile completion schema
    profile.v1.ui.json
infra/
  keycloak/realms/realm.json     Realm import (clients, roles, OTP authenticator)
docker-compose.yml         All backing services
```

---

## 11. Troubleshooting

| Symptom                                                         | Likely cause                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EADDRINUSE 0.0.0.0:4000`                                       | Old API still running. `lsof -ti:4000 \| xargs kill -9`                                                                                                                                                                                                                                                                                                                      |
| `KEYCLOAK_URL ... must be set`                                  | API started without picking up `apps/api/.env` — run `pnpm --filter @aggregator-dpg/api dev` from the repo root, not from `apps/api/`                                                                                                                                                                                                                                        |
| BFF: `service-token HTTP 401: invalid client credentials`       | `BFF_SERVICE_CLIENT_SECRET` mismatch with `aggregator-api` client secret in KC                                                                                                                                                                                                                                                                                               |
| `403 MISSING_USER_ID` from `/v1/aggregators/profile/me`         | KC protocol mapper for `user_id` not configured (see §5)                                                                                                                                                                                                                                                                                                                     |
| `409 PHONE_EXISTS` on registration                              | Phone already used by another KC user (unique check is intentional — same phone can't OTP-route to two accounts)                                                                                                                                                                                                                                                             |
| Approval link page shows "Already approved" on first click      | Test data left over — KC user has `decision_made=approved` attribute. Delete the user in KC admin or pick a different aggregator id                                                                                                                                                                                                                                          |
| Login complains "user does not exist" with the registered email | KC user's email field is empty. Either (a) re-register so the new createUser path populates email + emailVerified, or (b) edit the user in KC admin                                                                                                                                                                                                                          |
| No invite or support email arrives                              | The root and hybrid stacks send no aggregator email (the API logs `email disabled` at boot); only Keycloak's login codes reach Mailpit. For aggregator email, run against the `local-setup/` stack (LOCAL_SETUP §11, Track B) with `NOTIFICATION_SERVICE_ENDPOINT` / `NOTIFY_CLIENT_SECRET` set in `apps/api/.env`, then check its Mailpit and the notification-service logs |
| Login redirects to `/login?error=invalid_flow_cookie`           | `COOKIE_SECURE` is `true` (or unset, defaulting to `true` under `NODE_ENV=production`) but the portal is served over plain HTTP. Set `COOKIE_SECURE=false` in `.env` and run `docker compose up -d --force-recreate web`                                                                                                                                                     |

---

## 12. Where things live (further reading)

- Architecture document: `docs/aggregator-app-technical-design.md` (or whichever filename your fork uses) — covers the spec across all four functional layers.
- Coding rules: `.claude/rules/*.md` — base-class pattern, interfaces, error handling, logging, testing, configuration discipline.
- Realm export: `infra/keycloak/realms/realm.json` — clients (`aggregator-portal`, `aggregator-api`), roles, OTP authenticator config.
- Config schemas: `config/schemas/aggregator/*.json` — single source of truth for forms, API validation, and (in future) bulk-upload validation.

---

## 13. Reset everything

```bash
# Stop containers, drop volumes
docker compose down -v

# Wipe drizzle migrations metadata in the new DB if you re-run migrate
docker exec aggregator-postgres psql -U aggregator -d aggregator -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public; DROP SCHEMA IF EXISTS drizzle CASCADE;'

# Re-up + migrate
docker compose up -d
pnpm --filter @aggregator-dpg/api db:migrate
```
