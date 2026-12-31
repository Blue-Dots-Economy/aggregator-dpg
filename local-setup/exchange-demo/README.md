# Two-exchange demo (local)

Two Blue Dots stacks side by side, each with its own exchange and its network
admin's console, connected like two deployments. For one stack with the
exchange, use `aggregator-dpg/local-setup` (full stack) or
`signals-dpg/local-setup` (signals only).

The Release 2 demo (handshake in the consoles, apply and connect across
exchanges) runs on these stacks: `../exchange-demo-r2/`.

Each stack is signals-dpg's local stack, with its exchange, plus aggregator-dpg's
API and web (`docker-compose.aggregator.yml`). `docker-compose.demo.yml` brings
in both:

| Stack | Compose project | Exchange           | Settings                                 |
| ----- | --------------- | ------------------ | ---------------------------------------- |
| A     | `signals-dpg`   | `exchange-a.local` | signals-dpg's `.env`                     |
| B     | `signals-dpg-b` | `exchange-b.local` | signals-dpg's `.env`, then `stack-b.env` |

The stacks share only the Docker network `bluedots-exchanges` and the local CA
in the volume `bluedots-exchange-tls` (`EXCHANGE_TOPOLOGY=peer`,
`exchange-adapter/deploy/exchange/docker-compose.peer.yml`).

The checkouts sit next to each other:

```
<parent>/aggregator-dpg     (this repo)
<parent>/signals-dpg        (SIGNALS_DPG_DIR)
<parent>/signals-search
<parent>/exchange-adapter   (EXCHANGE_ADAPTER_DIR, relative to signals-dpg/local-setup, or absolute)
```

## 1. Bring it up

signals-dpg's `.env` must have `COMPOSE_PROFILES=keycloak,search,exchange`
(`signals-dpg/local-setup/LOCAL_SETUP.md` §8). Run every command from this
directory, in one terminal:

```bash
cd <parent>/aggregator-dpg/local-setup/exchange-demo
docker network create bluedots-exchanges                       # once
docker volume create bluedots-exchange-tls                     # once
cp stack-b.env.example stack-b.env                             # once; set B's key (§4)
SENV=../../../signals-dpg/local-setup/.env
export EXCHANGE_TOPOLOGY=peer EXCHANGE_OPERATOR_REALM=aggregator
A() { KEYCLOAK_HOSTNAME=http://exchange-a-kc.localhost:8080 docker compose --env-file "$SENV" -f docker-compose.demo.yml "$@"; }
B() { KEYCLOAK_HOSTNAME=http://exchange-b-kc.localhost:8180 docker compose -p signals-dpg-b --env-file "$SENV" --env-file stack-b.env -f docker-compose.demo.yml "$@"; }
A build exchange-adapter aggregator-api aggregator-web         # first time
A up -d
B up -d
```

Compose reads settings from the directory it runs in, so signals-dpg's `.env` is
passed explicitly. `EXCHANGE_OPERATOR_REALM=aggregator`: each console signs in
on realm `aggregator`, created in that stack's Keycloak by `aggregator-init`.
Stack B's containers are named `signals-b-*` and `exchange-b-*`; stop it with
`B down`.

| Service                  | Host port A / B                 | Purpose                                                                                                       |
| ------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Console (aggregator web) | `4100` / `4101`                 | Network admin `netadmin@<exchange id>`, sign-in code from Mailpit                                             |
| Signals UI               | `5173` / `3000`                 | Each UI calls its own stack's API (`ui-config.a.js`, `ui-config.b.js` in signals-dpg, served as `/config.js`) |
| Signals API              | `2742` / `2743`                 |                                                                                                               |
| API front                | `2744` / `2745`                 | Actions through the Adapter                                                                                   |
| Keycloak                 | `8080` / `8180`                 | Sign-in; each stack has its own                                                                               |
| Mailpit                  | `8025` / `8026`                 | Sign-in codes                                                                                                 |
| Postgres, Redis          | `5432`, `5555` / `5433`, `5556` |                                                                                                               |
| `exchange-adapter`       | `8092` / `8093`                 | The exchange                                                                                                  |
| `exchange-edge`          | `8443` / `8444`                 | Front door, `https://exchange-a.local` / `https://exchange-b.local`                                           |
| `exchange-registry`      | `8094` / `8095`                 | The exchanges it trusts                                                                                       |
| `exchange-vault`         | `8200` / `8201`                 | Signing keys (OpenBao, kept in the volume `exchange-vault-data`)                                              |

Override a port with `EXCHANGE_PORT`, `EXCHANGE_EDGE_PORT`,
`EXCHANGE_REGISTRY_PORT` or `EXCHANGE_VAULT_PORT` (in signals-dpg's `.env` for A,
in `stack-b.env` for B).

Both UIs run on `localhost`, so they share cookies: sign in to A and B in
separate browser profiles (or one in a private window).

On Apple Silicon the registry image runs under amd64 emulation and takes about a
minute to start.

## 2. Connect the two exchanges (scripts, kept for recovery)

The demo connects the exchanges in the consoles (`EXCHANGE_DEMO_RUNBOOK.md`).
`handshake.py` does the same from the command line, for recovery:

```bash
HA() { A run --rm exchange-handshake "$@"; }
HB() { B run --rm exchange-handshake "$@"; }
HA register     # our own registry entry, from Vault; a schema pack per signals item schema
HB register
HA publish      # signed documents at https://exchange-a.local/.well-known/exchange, schemas under /schemas/
HB publish
HA admit  --network-id exchange-b.local --direction source    --schema-packs all
HA admit  --network-id exchange-b.local --direction requester --schema-packs all
HB admit --network-id exchange-a.local --direction source    --schema-packs all
HB admit --network-id exchange-a.local --direction requester --schema-packs all
```

Both stacks serve the same signals item schemas here, so no schema mapping is
needed. `admit --map` (recording a mapping into our schema), `suspend`, `remove`
and `list` are described in
`exchange-adapter/docs/exchange/README.md` (Handshake).

## 3. Check it

```bash
curl -s localhost:8092/health     # "service":"bluedots-exchange-adapter"
curl -s localhost:8093/health     # B
```

The full checks (signatures, agreement, suspend, re-admit, remove) need both
stacks and run from the exchange-adapter repository. They run the handshake
themselves:

```bash
cd <parent>/exchange-adapter
./deploy/exchange/test/run.sh
```

Step-by-step connection and checks for the two stacks: `EXCHANGE_VERIFY.md`.
More detail: `exchange-adapter/docs/exchange/`.

## 4. Records from other exchanges (signals-search)

With exchange on, signals-search serves this exchange's shareable records to
the Adapter (`/v2/discover` called with the Adapter key), stores records copied
from other exchanges (`/v1/publish`), deletes them on purge, and includes them in
`/v2/discover` results; `/v1/search` returns this exchange's records only.
Copies are kept in `items` and `item_search`, with `item_network` set to the
source exchange's id (one partition per exchange, created by signals-search on
the first publish) and `created_by = 'system'`.

The portal shows them: signals-api's discover calls signals-search
`/v2/discover` with signals-api's own key (`SIGNALS_SEARCH_API_KEY`); the map
reads the copies from Postgres when `EXCHANGE_NETWORK_ID` is the browsed
network. The web app tags another exchange's record "from <exchange id>" and hides its
actions. The Adapter is not on this path (web app through the Adapter is a
later phase).
With `EXCHANGE_NETWORK_ID=blue_dot` in `.env.search`, signals-api's fallback (signals-search down or not set) also shows the copies, by the same rule as `/v2/discover`.

**Exchange-only domains (R1.8).** A stack can serve only some domains (`SERVED_DOMAINS`, for example `blue_dot/seeker`) and still show another domain of the exchange network (`provider`) as other exchanges' copies. With `EXCHANGE_NETWORK_ID` set, every unserved domain of that network is exchange-only: its list, map and record views return copies only, read-only; creating records there stays refused, and the profile form does not offer it. `GET /api/v1/auth/config` lists them as `exchangeOnlyDomains`. Exchange expects one instance per network: a domain another instance of the network serves is still exchange-only here.

For the two-stack checks in `EXCHANGE_VERIFY.md`, A is the source and B stores
copies: A runs the search API (a sync needs no embeddings), B runs the API, the
worker and the embedding server. Give Docker Desktop 12 GB of memory or more
(estimate): the bge-m3 embedding server needs about 4–5 GB while warming,
emulated on Apple Silicon, and at 8 GB it restarts while warming up.

**Image.** The published `develop` image predates these routes. Build
signals-search from its `bluedots-exchange` branch, and keep these exports in
the terminal that starts search:

```bash
cd <parent>/signals-search && git checkout bluedots-exchange && docker build -t signals-search:exchange .
cd <parent>/aggregator-dpg/local-setup/exchange-demo
export SIGNALS_SEARCH_IMAGE=signals-search:exchange
export SEARCH_PLATFORM=linux/arm64     # Apple Silicon: the local image is arm64; leave unset on amd64
SENV=../../../signals-dpg/local-setup/.env
export EXCHANGE_TOPOLOGY=peer EXCHANGE_OPERATOR_REALM=aggregator
A() { KEYCLOAK_HOSTNAME=http://exchange-a-kc.localhost:8080 docker compose --env-file "$SENV" -f docker-compose.demo.yml "$@"; }
B() { KEYCLOAK_HOSTNAME=http://exchange-b-kc.localhost:8180 docker compose -p signals-dpg-b --env-file "$SENV" --env-file stack-b.env -f docker-compose.demo.yml "$@"; }
```

**Adapter token.** Only the Exchange Adapter may call sync, publish and purge,
and it proves it with a Keycloak client-credentials token of the client
`exchange-adapter` (no API key). The realm file creates the client with the
secret `exchange-adapter-dev-secret-change-me`; signals-dpg maps it to the
`exchange-adapter` service user that `db:seed:services` creates.

The token's issuer must be the browser-facing Keycloak URL, which signals-dpg and
signals-search check, also when the Adapter fetches the token from
`http://keycloak:8080`. A Keycloak started from this compose file pins it
(`KC_HOSTNAME`). A Keycloak that was already running keeps its data only while
the container lives (no volume), so add the client and pin the issuer in place
instead of recreating it:

```bash
kc() { docker exec "$1" /opt/keycloak/bin/kcadm.sh "${@:2}"; }
for k in signals-keycloak:8080 signals-b-keycloak:8180; do
  c=${k%%:*}; port=${k##*:}
  kc $c config credentials --server http://localhost:8080 --realm master --user admin --password admin
  kc $c create clients -r bluedots -s clientId=exchange-adapter -s publicClient=false \
    -s serviceAccountsEnabled=true -s standardFlowEnabled=false -s directAccessGrantsEnabled=false \
    -s secret=exchange-adapter-dev-secret-change-me
  kc $c update realms/bluedots -s "attributes.frontendUrl=http://localhost:$port"
done
```

`Conflict` on `create clients` means the client is already there.

**Settings.** Each stack's search reads its own file: A `.env.search.exchange`,
B `.env.search.exchange.b` (`SEARCH_EXCHANGE_ENV_FILE` in `stack-b.env`).
`cp .env.search.exchange.example` to each, then set:

| Setting                      | A                                                                    | B                                       | Use                                                                         |
| ---------------------------- | -------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------- |
| `EXCHANGE_ENABLED`           | `true`                                                               | `true`                                  | Turns on publish, sync, purge and copies in discover (default `false`)      |
| `EXCHANGE_ID`                | `exchange-a.local`                                                   | `exchange-b.local`                      | This exchange's id; publish refuses it as a source                          |
| `KEYCLOAK_ISSUER_URL`        | `http://localhost:8080/realms/bluedots`                              | `http://localhost:8180/realms/bluedots` | Issuer of the Adapter's token                                               |
| `KEYCLOAK_JWKS_URL`          | `http://keycloak:8080/realms/bluedots/protocol/openid-connect/certs` | the same (B's own `keycloak`)           | Where search reads the realm's keys                                         |
| `EXCHANGE_ADAPTER_CLIENT_ID` | `exchange-adapter`                                                   | `exchange-adapter`                      | Only this client may call sync, publish and purge                           |
| `DISCOVER_RESULT_ORDER`      | -                                                                    | optional                                | `merged` (default): one ranking; `own_first`: local results, then copies    |
| `EMBEDDING_TIMEOUT_MS`       | -                                                                    | `60000` on Apple Silicon                | At the 5 s default every emulated embed times out and copies stay unindexed |

**Start.**

```bash
A build signals-bootstrap     # once: carries the table definitions
A up -d signals-search-api   # stack A: search API
B up -d                                                                 # stack B: search API, worker, embedding server
```

After rebuilding the image, add `--force-recreate` so running search containers
take the new build.

| Check                | Command                                                                                                                          | Expected                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A's search           | `curl -s localhost:3100/health`                                                                                                  | `{"status":"ok"}`                                   |
| B's search           | `curl -s localhost:3101/health`                                                                                                  | `{"status":"ok"}`                                   |
| Settings             | `docker inspect signals-search-api -f '{{range .Config.Env}}{{println .}}{{end}}' \| grep ^EXCHANGE` (B: `signals-b-search-api`) | That stack's `EXCHANGE_ID`, `EXCHANGE_ENABLED=true` |
| B's embedding server | `docker logs -f signals-b-tei-embeddings`                                                                                        | `Ready` after a few minutes                         |

For a purge from `handshake.py` to reach a stack's signals-search, set
`EXCHANGE_SIGNALS_SEARCH_URL=http://signals-search-api:3100` in the shell that
runs it; the purge is sent with the Adapter's token. `run.sh` reads A's as
`EXCHANGE_A_SIGNALS_SEARCH_URL`, and then also checks that `remove` on A
deletes copies.

**Sync.** Each Adapter copies the other exchange's live records into its own
search on a schedule (every 15 minutes, never later than half of `projectionTtl`).
It needs the `exchange-adapter` client secret, which both stacks read from
`.env`:

| File   | Line                                                                   |
| ------ | ---------------------------------------------------------------------- |
| `.env` | `EXCHANGE_ADAPTER_CLIENT_SECRET=exchange-adapter-dev-secret-change-me` |

Without it the Adapter starts, and search refuses its calls: nothing is copied.
After setting or changing it, recreate the Adapters:

```bash
A up -d --no-deps --force-recreate exchange-adapter
B up -d --no-deps --force-recreate exchange-adapter
```

To sync now instead of waiting, ask one exchange to copy the other:

```bash
curl -s -X POST localhost:8092/crawl/sync -H 'Content-Type: application/json' \
  -d '{"exchangeId":"exchange-b.local"}'     # A copies B; B copies A on port 8093
docker logs exchange-a-adapter 2>&1 | grep 'exchange synced'
```

A copy is stored at once and becomes discoverable once the storing stack's
worker has embedded it, so a stack that stores copies needs its worker and
embedding server running. With live job postings on B, `run.sh` also checks that
A holds a copy of each.

| Symptom                                                                                            | Cause                                                                                                                              | Fix                                                                           |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `pull access denied for signals-search`                                                            | Local image is arm64, compose asks for amd64                                                                                       | `export SEARCH_PLATFORM=linux/arm64`                                          |
| A runs the published `develop` image                                                               | Search started without `SIGNALS_SEARCH_IMAGE`                                                                                      | Export it, start again with `--force-recreate`                                |
| Embedding server restarts (`docker inspect signals-b-tei-embeddings -f '{{.RestartCount}}'` grows) | Not enough Docker memory                                                                                                           | Docker Desktop memory 12 GB or more                                           |
| `UNAUTHORIZED` `valid bearer token required` from search                                           | The token's issuer is not `KEYCLOAK_ISSUER_URL` (Keycloak issuer not pinned), the secret is wrong, or the token is another stack's | Pin the issuer (Adapter token, above); check `EXCHANGE_ADAPTER_CLIENT_SECRET` |
| `FORBIDDEN_CALLER` from search                                                                     | The call carried an API key, not the Adapter's token                                                                               | Use the token                                                                 |

## 5. Stop, restart, reset

| Action      | Command              |
| ----------- | -------------------- |
| Stop B      | `B down` (data kept) |
| Stop A      | `A down` (data kept) |
| Start again | §1                   |

The signing keys are in OpenBao, which keeps its data in the volume
`exchange-vault-data`: restarts and recreated containers keep them. `A down -v` or `B down -v` deletes them; the registry still holds the old key then, and
`exchange-init` stops with "the key store was reset". To reset that side
(not yet verified):

| Step | Action                                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Stop its registry: `docker stop exchange-b-registry` (A: `exchange-a-registry`)                                                                                     |
| 2    | Drop the registry database: `docker exec signals-b-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "DROP DATABASE registry"'` (A: `signals-postgres`) |
| 3    | Start the stack again (§8.1); on that side run `register`, `publish` and its `admit` lines (`EXCHANGE_VERIFY.md` steps 2, 3, 6)                                     |
| 4    | On the other side: `refresh --network-id <that exchange>` to take in the new key                                                                                    |
