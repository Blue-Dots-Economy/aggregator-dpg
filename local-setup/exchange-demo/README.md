# Two-exchange demo (local)

Two Blue Dots stacks (A and B) side by side on one machine, each with its own
exchange and its network admin's console, connected like two deployments. This
file sets them up. The demos run on them:

| File                            | What it is                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------- |
| `CHEATSHEET.md`, `DEMO.html`    | Release 1 demo: schemas, mapping, handshake, sync, discover, fix the mapping  |
| `../exchange-demo-r2/`          | Release 2 demo: handshake in the consoles, apply and connect across exchanges |
| `dev/VERIFY.md`                 | Step-by-step checks of the exchange layer, for developers                     |
| `dev/RELEASE-1.md`              | Release 1 changes, for developers                                             |
| `docker-compose.demo.yml`       | Both stacks: signals-dpg's local stack with its exchange, plus aggregator     |
| `docker-compose.aggregator.yml` | aggregator-dpg's API and web (the console) in each stack                      |
| `stack-b.env.example`           | Stack B's ports, names and exchange id                                        |

For one stack with the exchange, use `aggregator-dpg/local-setup` (full stack)
or `signals-dpg/local-setup` (signals only).

| Stack | Compose project | Exchange           | Settings                                 |
| ----- | --------------- | ------------------ | ---------------------------------------- |
| A     | `signals-dpg`   | `exchange-a.local` | signals-dpg's `.env`                     |
| B     | `signals-dpg-b` | `exchange-b.local` | signals-dpg's `.env`, then `stack-b.env` |

The stacks share only the Docker network `bluedots-exchanges` and the local CA
in the volume `bluedots-exchange-tls` (`EXCHANGE_TOPOLOGY=peer`).

| Service                  | Host port A / B                 | Purpose                                                             |
| ------------------------ | ------------------------------- | ------------------------------------------------------------------- |
| Console (aggregator web) | `4100` / `4101`                 | Network admin `netadmin@<exchange id>`                              |
| Signals UI (portal)      | `5173` / `3000`                 | Each calls its own stack's API                                      |
| Signals API              | `2742` / `2743`                 |                                                                     |
| API front                | `2744` / `2745`                 | Actions through the Adapter                                         |
| Signals search           | `3100` / `3101`                 | Serves shareable records to the Adapter, stores copies              |
| Keycloak                 | `8080` / `8180`                 | Sign-in; each stack has its own                                     |
| Mailpit                  | `8025` / `8026`                 | Sign-in codes                                                       |
| Postgres, Redis          | `5432`, `5555` / `5433`, `5556` |                                                                     |
| `exchange-adapter`       | `8092` / `8093`                 | The exchange                                                        |
| `exchange-edge`          | `8443` / `8444`                 | Front door, `https://exchange-a.local` / `https://exchange-b.local` |
| `exchange-registry`      | `8094` / `8095`                 | The exchanges it trusts                                             |
| `exchange-vault`         | `8200` / `8201`                 | Signing keys (OpenBao, kept in the volume `exchange-vault-data`)    |

Both portals run on `localhost` and share cookies: to sign in to both, use two
browser profiles or a private window.

**No embedding servers.** The two embedding servers need about 3 GB of memory
each. In this setup both portals read records straight from Postgres: lists and
the map work, typed search matches text, and results are newest first. Only
"most relevant" ordering is not available. The exchange (handshake, sync,
copies, actions) does not use embeddings. Steps 2.4 and 5.3 set this up.

Every command runs from `aggregator-dpg/local-setup/exchange-demo` unless a step
says otherwise, in one terminal: the shortcuts of step 2.6 exist only in that
shell.

## 1. Prerequisites

| Need                                                | Detail                                                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Docker Desktop                                      | Memory 10 GB. 12 GB or more only with embedding servers (Troubleshooting)               |
| Tools                                               | `git`, `curl`, `openssl`, `python3`                                                     |
| Registry login                                      | `docker login dhi.io` with a Docker Hub account: needed to build the signals-dpg images |
| Repositories, branch `bluedots-exchange-r2` in each | Cloned side by side, as below                                                           |

```
<parent>/aggregator-dpg
<parent>/signals-dpg
<parent>/signals-search
<parent>/exchange-adapter
```

Cloned somewhere else, set `EXCHANGE_ADAPTER_DIR` (relative to
`signals-dpg/local-setup`, or absolute) and `SIGNALS_DPG_DIR` before running
`docker compose`.

```bash
for r in aggregator-dpg signals-dpg signals-search exchange-adapter; do git -C <parent>/$r checkout bluedots-exchange-r2; done
```

## 2. Configure

### 2.1 Choose three keys

Any values work. These are local demo keys; keep them in this terminal.

```bash
A_KEY=sk_signals_$(openssl rand -hex 12)        # A's Adapter key (service user exchange-adapter on A)
B_KEY=sk_signals_$(openssl rand -hex 12)        # B's Adapter key (service user exchange-adapter on B)
SEARCH_KEY=sk_signals_$(openssl rand -hex 12)   # signals-api's key for signals-search, the same on both stacks
h() { printf %s "$1" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '='; }
echo "A_KEY=$A_KEY"; echo "B_KEY=$B_KEY"; echo "SEARCH_KEY=$SEARCH_KEY"
```

Write the three values down: the settings files below need them.

### 2.2 Stack A: signals-dpg's `.env`

In `signals-dpg/local-setup`:

```bash
cp .env.example .env
sed -i.bak "s#^SIGNALS_PII_KEY=.*#SIGNALS_PII_KEY=$(openssl rand -base64 32)#; s#^INSTANCE_SHARED_SECRET=.*#INSTANCE_SHARED_SECRET=$(openssl rand -hex 32)#" .env
```

The `sed` line replaces two generated-secret placeholders; without it the API
stops at boot with `SIGNALS_PII_KEY must be base64-encoded 32 bytes`.

Then set these lines in `.env` (change a line that is already there instead of
adding a second one). B reads `.env` too; `stack-b.env` overrides it.

```dotenv
COMPOSE_PROFILES=keycloak,search,exchange
SIGNALS_API_IMAGE=signals-dpg-api:exchange
SIGNALS_UI_IMAGE=signals-dpg-ui:exchange
SIGNALS_SEARCH_IMAGE=signals-search:exchange
SEARCH_PLATFORM=linux/arm64                    # Apple Silicon; leave out on amd64
SERVED_DOMAINS=blue_dot/seeker,blue_dot/provider
NETWORK_CONFIG_FILE=./schemas/network.a.json
EXCHANGE_SIGNALS_SEARCH_API_KEY=<A_KEY>
EXCHANGE_SIGNALS_SEARCH_URL=http://signals-search-api:3100   # where remove and suspend purge copies
EXCHANGE_ACTIONS_ENABLED=true                  # apply and connect on other exchanges' records (Release 2)
```

### 2.3 Stack B: `stack-b.env`

```bash
cp stack-b.env.example stack-b.env
```

Set `EXCHANGE_SIGNALS_SEARCH_API_KEY` to `<B_KEY>`. The file is git-ignored,
since it holds a key.

### 2.4 Both stacks: `.env.search`

In `signals-dpg/local-setup`:

```bash
cp .env.search.example .env.search
```

Set these lines (both stacks read this file):

```dotenv
SIGNALS_SEARCH_URL=
SIGNALS_SEARCH_API_KEY=<SEARCH_KEY>
EXCHANGE_NETWORK_ID=blue_dot
```

`SIGNALS_SEARCH_URL` stays empty: both portals then read from Postgres and never
call the search service, so no embedding server is needed.

### 2.5 Search settings per stack

In `signals-dpg/local-setup`:

```bash
cp .env.search.exchange.example .env.search.exchange       # A
cp .env.search.exchange.example .env.search.exchange.b     # B
```

| Setting                    | `.env.search.exchange` (A) | `.env.search.exchange.b` (B) |
| -------------------------- | -------------------------- | ---------------------------- |
| `EXCHANGE_ENABLED`         | `true`                     | `true`                       |
| `EXCHANGE_ID`              | `exchange-a.local`         | `exchange-b.local`           |
| `EXCHANGE_NETWORK_ID`      | `blue_dot`                 | `blue_dot`                   |
| `EXCHANGE_ADAPTER_USER_ID` | Filled in step 5.2         | Filled in step 5.2           |
| `EMBEDDING_TIMEOUT_MS`     | `60000` on Apple Silicon   | `60000` on Apple Silicon     |

### 2.6 Shortcuts

```bash
cd <parent>/aggregator-dpg/local-setup/exchange-demo
SENV=../../../signals-dpg/local-setup/.env
export EXCHANGE_TOPOLOGY=peer EXCHANGE_OPERATOR_REALM=aggregator
A() { KEYCLOAK_HOSTNAME=http://exchange-a-kc.localhost:8080 docker compose --env-file "$SENV" -f docker-compose.demo.yml "$@"; }
B() { KEYCLOAK_HOSTNAME=http://exchange-b-kc.localhost:8180 docker compose -p signals-dpg-b --env-file "$SENV" --env-file stack-b.env -f docker-compose.demo.yml "$@"; }
HA()  { A run --rm --no-deps -T exchange-handshake "$@"; }
HB()  { B run --rm --no-deps -T exchange-handshake "$@"; }
sqlA() { docker exec signals-postgres   sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$0"' "$1"; }
sqlB() { docker exec signals-b-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$0"' "$1"; }
```

Compose reads settings from the directory it runs in, so signals-dpg's `.env` is
passed explicitly. Each console signs in on realm `aggregator`, created in that
stack's Keycloak by `aggregator-init`.

**Check:** `type A B HA HB sqlA sqlB` prints six function definitions.

## 3. Build images

```bash
cd <parent>/signals-search && docker build -t signals-search:exchange .
cd <parent>/aggregator-dpg/local-setup/exchange-demo
A build signals-api signals-ui signals-bootstrap exchange-adapter exchange-handshake aggregator-api aggregator-web
B build signals-bootstrap exchange-handshake
```

**Check:**

```bash
docker images --format '{{.Repository}}:{{.Tag}}' | grep -E 'signals-search:exchange|signals-dpg-api:exchange|signals-dpg-ui:exchange|exchange-adapter:dev|aggregator-dpg-exchange/web'
```

Expected: the five images.

## 4. Start the stacks

```bash
docker network create bluedots-exchanges        # once per machine
docker volume create bluedots-exchange-tls      # once per machine
A up -d
B up -d
```

On Apple Silicon the registry runs under emulation and takes about a minute. If
a command ends with `dependency failed to start` (for example Keycloak
unhealthy), fix the cause (Troubleshooting) and run the same `up -d` again.

At first start each stack's `exchange-init` container registers and publishes
its exchange (revision 1); later starts do nothing.

**Check:**

| Check      | Command                                                                                                                                                                                                     | Expected                                                                                                                                |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Containers | `A ps`, `B ps`                                                                                                                                                                                              | `signals-api` / `signals-b-api` healthy; `exchange-a-*` / `exchange-b-*` up                                                             |
| API        | `curl -s localhost:2742/api/v1/auth/config` (B: `2743`)                                                                                                                                                     | A: `"exchangeOnlyDomains":[]`; B: `"exchangeOnlyDomains":["seeker"]`                                                                    |
| Adapter    | `curl -s localhost:8092/health` (B: `8093`)                                                                                                                                                                 | `"service":"bluedots-exchange-adapter"`                                                                                                 |
| Schemas    | `curl -s localhost:2742/api/v1/network/schemas \| python3 -c 'import json,sys; print([(e["domain"],e["item_type"],e.get("served")) for e in json.load(sys.stdin) if e.get("kind")=="domain_item_schema"])'` | A: `[('provider', 'job_posting_1.0', True), ('seeker', 'profile_1.0', True)]`; B (`2743`): `job_posting_2.0` served, `profile_1.0` not  |
| Published  | `docker logs exchange-a-init` (B: `exchange-b-init`)                                                                                                                                                        | `descriptor written at revision 1` at first start, `already published at revision <n>; nothing to do` later; last line `"result": "ok"` |
| Portals    | http://localhost:5173 and http://localhost:3000                                                                                                                                                             | Both open                                                                                                                               |

## 5. Service users, keys and search

### 5.1 Seed the service users with the keys from step 2.1

```bash
A run --rm --no-deps -T \
  -e EXCHANGE_ADAPTER_API_KEY_HASH=$(h $A_KEY) -e SIGNALS_SEARCH_API_KEY_HASH=$(h $SEARCH_KEY) \
  signals-bootstrap sh -lc "pnpm --filter api db:seed:services"
B run --rm --no-deps -T \
  -e EXCHANGE_ADAPTER_API_KEY_HASH=$(h $B_KEY) -e SIGNALS_SEARCH_API_KEY_HASH=$(h $SEARCH_KEY) \
  signals-bootstrap sh -lc "pnpm --filter api db:seed:services"
```

**Check:** each run lists `exchange-adapter` and `signals-search`. A line
`apikey: (existing …)` means the stack was seeded before with another key
(Troubleshooting).

### 5.2 Set each stack's Adapter user id

```bash
sqlA "SELECT id FROM \"user\" WHERE email = 'exchange-adapter-svc@signals.local'"
sqlB "SELECT id FROM \"user\" WHERE email = 'exchange-adapter-svc@signals.local'"
```

Put A's id in `.env.search.exchange` and B's id in `.env.search.exchange.b`, as
`EXCHANGE_ADAPTER_USER_ID=<id>`.

### 5.3 Start search without embedding servers

Only the search API runs: it answers the other exchange's sync and stores
copies. The search worker runs once, to set up its database tables, and is then
stopped.

```bash
A up -d --no-deps signals-search-api signals-search-worker
B up -d --no-deps signals-search-api signals-search-worker
sleep 30
docker stop signals-search-worker signals-b-search-worker
A up -d --no-deps --force-recreate signals-api exchange-adapter
B up -d --no-deps --force-recreate signals-api exchange-adapter
```

The workers' log ends with `getaddrinfo ENOTFOUND tei-embeddings` before they are
stopped: expected, the tables were set up before that.

From now on, start single services by name. `A up -d` or `B up -d` for a whole
stack starts the embedding servers and the workers again.

**Check:**

| Check                           | Command                                                                                                                           | Expected                                                                            |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Search                          | `curl -s localhost:3100/ready` (B: `3101`)                                                                                        | `{"status":"ready"}`                                                                |
| Search settings                 | `docker inspect signals-b-search-api -f '{{range .Config.Env}}{{println .}}{{end}}' \| grep ^EXCHANGE_` (A: `signals-search-api`) | That stack's `EXCHANGE_ID`, `EXCHANGE_ENABLED=true`, `EXCHANGE_NETWORK_ID=blue_dot` |
| No embedding servers or workers | `docker ps --format '{{.Names}}' \| grep -E 'tei\|search-worker'`                                                                 | Nothing                                                                             |

### 5.4 Optional: faster updates for a demo

By default A syncs from B every 15 minutes and the portals cache lists for 5
minutes. For a live demo, lower these on your machine only (do not commit them):

| Setting                                                                  | File                                                                           | Default        | Demo  |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | -------------- | ----- |
| `federationRefreshSeconds` (how often each side syncs)                   | `<parent>/exchange-adapter/deploy/exchange/config/exchange.yaml` (both stacks) | `"900"`        | `"5"` |
| `catalogIntervalSeconds` (add the line under `federationRefreshSeconds`) | same                                                                           | not set (30 s) | `"5"` |
| `cacheTTL` of the registry (agreements and keys)                         | same                                                                           | `60s`          | `5s`  |
| `minimum_cache_ttl_seconds` of each domain (list and map cache)          | `signals-dpg/local-setup/schemas/network.a.json`, `network.b.json`             | `300`          | `5`   |

Then `docker restart exchange-a-adapter exchange-b-adapter signals-api signals-b-api`.
A change on B then shows on A in about 10 seconds; reload the portal page, which
keeps a list or map it has shown for 90 seconds.

## 6. Start the consoles

```bash
A up -d --no-recreate aggregator-web
B up -d --no-recreate aggregator-web
```

| Stack | Console               | Network admin               | Code from             |
| ----- | --------------------- | --------------------------- | --------------------- |
| A     | http://localhost:4100 | `netadmin@exchange-a.local` | http://localhost:8025 |
| B     | http://localhost:4101 | `netadmin@exchange-b.local` | http://localhost:8026 |

Sign in with the email and the 6-digit code, then open **Exchange**.

**Check:** **Exchange** says no exchange is connected yet, and **This exchange**
shows Published, revision 1, with a key fingerprint.

## 7. Test data on B

Three job postings in B's schema (`job_posting_2.0`). Both addresses use `2742`,
the port B's API has inside its container. Private fields are stored as masks,
as B's portal would store them. The Nurse posting has an employment type the
first mapping does not convert, to show a rejection.

```bash
sqlB "CREATE TABLE IF NOT EXISTS i_p_bluedot PARTITION OF items FOR VALUES IN ('blue_dot') PARTITION BY LIST (item_domain)"
sqlB "CREATE TABLE IF NOT EXISTS i_p_bluedot_provider PARTITION OF i_p_bluedot FOR VALUES IN ('provider')"
sqlB "INSERT INTO items (item_network, item_domain, item_type, item_id, item_instance_url, item_schema_url, item_state, item_locations, created_by, lifecycle_status)
SELECT 'blue_dot','provider','job_posting_2.0', v.id::uuid, 'http://localhost:2742',
  'http://localhost:2742/api/v1/network/schema/blue_dot/provider/job_posting_2.0', v.state::jsonb, v.loc::jsonb, u.id, 'live'
FROM \"user\" u, (VALUES
 ('19000000-0000-4000-8000-000000000001',
  '{\"employerName\":\"Mysuru Textiles\",\"jobRole\":\"Tailor\",\"title\":\"Tailor\",\"numberOfOpenings\":4,\"employmentType\":\"FULL_TIME\",\"salary\":{\"min\":180000,\"max\":240000,\"currency\":\"INR\"},\"sector\":\"PRIVATE\",\"externalJobId\":\"NCS-1001\",\"candidateExperienceType\":\"Fresher\",\"workLocation\":\"M***\",\"contactPersonName\":\"R***\",\"contactPhone\":\"987***\",\"contactEmail\":\"r***@example.in\"}',
  '[{\"lat\":12.31,\"lng\":76.65,\"label\":\"Vijayanagar, Mysuru\"}]'),
 ('19000000-0000-4000-8000-000000000002',
  '{\"employerName\":\"Karnataka Transport\",\"jobRole\":\"Driver\",\"title\":\"Driver\",\"numberOfOpenings\":2,\"employmentType\":\"CONTRACT\",\"salary\":{\"min\":200000,\"max\":260000,\"currency\":\"INR\"},\"sector\":\"GOVERNMENT\",\"workLocation\":\"M***\",\"contactPersonName\":\"S***\",\"contactPhone\":\"944***\"}',
  '[{\"lat\":12.30,\"lng\":76.64}]'),
 ('19000000-0000-4000-8000-000000000003',
  '{\"employerName\":\"Mysuru Hospital\",\"jobRole\":\"Nurse\",\"title\":\"Nurse\",\"numberOfOpenings\":3,\"employmentType\":\"APPRENTICESHIP\",\"sector\":\"PRIVATE\",\"workLocation\":\"M***\",\"contactPersonName\":\"A***\"}',
  '[{\"lat\":12.32,\"lng\":76.66}]')
) AS v(id, state, loc)
WHERE u.email = 'exchange-adapter-svc@signals.local'
ON CONFLICT DO NOTHING"
```

**Check:**
`sqlB "SELECT item_state->>'jobRole' AS role, lifecycle_status FROM items WHERE item_type = 'job_posting_2.0'"`
shows `Tailor`, `Driver`, `Nurse`, `live`; B's portal lists them at
http://localhost:3000/?view=list&domain=provider.

**Hiring contact, for the Release 2 demo.** The SQL stores masks in place of the
hiring contact; raw SQL cannot store the real values, which the API keeps
encrypted. Give each posting a test contact through B's portal. Make
`test-provider-1-b@example.in` the owner:

```bash
sqlB "UPDATE items SET created_by = (SELECT id FROM \"user\" WHERE email = 'test-provider-1-b@example.in') WHERE item_id::text LIKE '19000000-%'"
```

Sign in at http://localhost:3000 as that account, open each posting's edit page
and set:

| Posting             | Hiring Manager Name | Hiring Manager Mobile Number | Hiring Manager Email        |
| ------------------- | ------------------- | ---------------------------- | --------------------------- |
| Mysuru Textiles     | Ravi Kumar          | +919876500001                | ravi.textiles@example.in    |
| Karnataka Transport | Suresh Gowda        | +919876500002                | suresh.transport@example.in |
| Mysuru Hospital     | Anita Rao           | +919876500003                | anita.hospital@example.in   |

A contact is not resent after an acceptance, so set them before applying.

## 8. Stop, restart, reset

| Action                            | Command                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------- |
| Stop B, A (data kept)             | `B down`, `A down`                                                              |
| Start again                       | Step 4, then the `up` commands of steps 5.3 and 6                               |
| Remove the test postings from B   | `sqlB "DELETE FROM items WHERE item_id::text LIKE '19000000-0000-4000-8000-%'"` |
| Remove everything, including data | `B down -v` and `A down -v`                                                     |

The signing keys are in OpenBao, which keeps them in the volume
`exchange-vault-data`: restarts and recreated containers keep them.

### 8.1 Back to before the handshake

Keeps both stacks, their users and records. Removes the agreements, both
registries' entries (with the requests and history) and the published files.

First remove the agreement on both sides: in each console, **Exchange** → the
other exchange **Open** → **Remove** (this also deletes its copies). Then:

```bash
docker stop exchange-a-adapter exchange-b-adapter exchange-a-registry exchange-b-registry
sqlA "DROP DATABASE IF EXISTS registry WITH (FORCE)"
sqlB "DROP DATABASE IF EXISTS registry WITH (FORCE)"
docker start -a exchange-a-registry-dbinit
docker start -a exchange-b-registry-dbinit
for v in signals-dpg_exchange-well-known signals-dpg-b_exchange-well-known; do
  docker run --rm -v $v:/srv alpine sh -c 'rm -rf /srv/.well-known /srv/schemas'
done
docker start exchange-a-registry exchange-b-registry
until [ "$(curl -s -o /dev/null -w '%{http_code}' localhost:8094/health)$(curl -s -o /dev/null -w '%{http_code}' localhost:8095/health)" = 200200 ]; do sleep 3; done
docker start -a exchange-a-init
docker start -a exchange-b-init
docker start exchange-a-adapter exchange-b-adapter
```

`exchange-init` registers and publishes each exchange again (revision 1).

**Check:** `sqlA "SELECT count(*) FROM items WHERE item_network = 'exchange-b.local'"`
prints `0`; `curl -s localhost:8092/health` (B: `8093`) shows `"status":"ok"`.

## 9. Troubleshooting

| Symptom                                                                              | Cause                                                                                                | Fix                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signals-api` keeps restarting: `SIGNALS_PII_KEY must be base64-encoded 32 bytes`    | The `.env.example` placeholders were not replaced                                                    | Step 2.2 (the `sed` line), then `A up -d` again                                                                                                                                                                                                                                                                           |
| Keycloak unhealthy: `Value too long for column "DESCRIPTION CHARACTER VARYING(255)"` | A client `description` in `infra/keycloak/realms/bluedots-realm.json` is longer than Keycloak allows | Keep every `description` at 255 characters or fewer, then `docker rm -f signals-keycloak` and `A up -d` again                                                                                                                                                                                                             |
| `port is already allocated` for 8080                                                 | Something else on the machine uses Keycloak's port                                                   | `KEYCLOAK_PORT=8181` and `KEYCLOAK_BASE_URL=http://localhost:8181` in `.env` (any free port)                                                                                                                                                                                                                              |
| `pull access denied` for signals-search                                              | The local image is arm64 and compose asks for amd64                                                  | `SEARCH_PLATFORM=linux/arm64` in `.env`                                                                                                                                                                                                                                                                                   |
| A or B still runs the published images                                               | Image variables missing from `.env`                                                                  | Step 2.2, then recreate with `--force-recreate`                                                                                                                                                                                                                                                                           |
| `apikey: (existing …)` in step 5.1                                                   | The stack was seeded before, with another key                                                        | `sqlA "DELETE FROM apikey WHERE user_id = (SELECT id FROM \"user\" WHERE email = 'exchange-adapter-svc@signals.local')"` (B: `sqlB`), then repeat 5.1                                                                                                                                                                     |
| A portal list empty, though the rows are in the database                             | The API still calls the search service, which has no index without embeddings                        | `SIGNALS_SEARCH_URL=` (empty) in `.env.search`, then recreate `signals-api` (step 5.3)                                                                                                                                                                                                                                    |
| The map misses copies or new records, the list shows them                            | The search index has rows from an earlier run with the worker                                        | `sqlA "DELETE FROM item_search"` (B: `sqlB`)                                                                                                                                                                                                                                                                              |
| `401` from search, or the sync log shows `401`                                       | Wrong key in `.env.search` or `EXCHANGE_SIGNALS_SEARCH_API_KEY`                                      | Check the step 2.1 values; recreate the service (step 5.3)                                                                                                                                                                                                                                                                |
| `FORBIDDEN_CALLER` from search                                                       | `EXCHANGE_ADAPTER_USER_ID` is not that stack's `exchange-adapter` user                               | Redo step 5.2; recreate search                                                                                                                                                                                                                                                                                            |
| **Remove** or **Suspend** shows `purge of … returned …`                              | That stack's signals-search is down, or refuses the Adapter's key                                    | Fix it (steps 2.2, 5.3), then `HA purge --network-id exchange-b.local` (B: `HB purge --network-id exchange-a.local`)                                                                                                                                                                                                      |
| **Connect** disabled; **This exchange** not published                                | `exchange-init` has not finished or failed                                                           | `docker logs exchange-a-init` (B: `exchange-b-init`); fix the cause, `docker start -a exchange-a-init`, or **Publish** in **This exchange**                                                                                                                                                                               |
| **Send request** refused: "The mapping does not check"                               | The pasted mapping has errors                                                                        | Fix the lines listed, **Check** again                                                                                                                                                                                                                                                                                     |
| The sync copies nothing, log shows `not served` or `502`                             | The agreement names a schema the other exchange no longer serves                                     | **Publish** both again, **Remove** in both consoles, then connect and approve again                                                                                                                                                                                                                                       |
| No **Exchange** in the console menu                                                  | Not signed in as the network admin                                                                   | Sign in as `netadmin@<exchange id>` (step 6)                                                                                                                                                                                                                                                                              |
| An Exchange action shows that the Adapter refused the token                          | The Adapter's `operatorApi` `issuer` or `jwksUrl` does not match realm `aggregator`                  | Check `deploy/exchange/config/exchange.yaml` (both stacks), then `docker restart exchange-a-adapter`                                                                                                                                                                                                                      |
| A request shows a delivery error under **Requests**                                  | The other exchange's front door was down                                                             | **Resend** once it is up                                                                                                                                                                                                                                                                                                  |
| `https://exchange-a.local/…` does not open in the browser                            | `exchange-a.local` is a name inside Docker only                                                      | Use https://localhost:8443/… (B: 8444); continue past the local certificate warning                                                                                                                                                                                                                                       |
| Running with embedding servers instead                                               | Needs 12 GB for Docker                                                                               | Set `SIGNALS_SEARCH_URL=http://signals-search-api:3100` in `.env.search`; start `tei-embeddings` (B: `signals-b-tei-embeddings`) and wait for `Ready`, then the workers; recreate `signals-api`. An embedding server that keeps restarting (`docker inspect <name> -f '{{.RestartCount}}'` grows) means too little memory |

The `exchange-handshake` scripts (`HA`, `HB`) connect the exchanges from the
command line, for recovery: `dev/VERIFY.md` steps 2 to 11.
