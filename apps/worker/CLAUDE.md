# CLAUDE.md — apps/worker

Guidance specific to working inside `apps/worker`. Read the root `CLAUDE.md` first for the six jobs (`bulk-file-process`, `bulk-row-process`, `bulk-finalise`, `cron-watchdog`, `link-metrics-rollup`, `campaign-process`) and the `WORKER_ROLES` split. A few things worth knowing before touching this code:

## `WORKER_ROLES` coverage is a per-process self-check, not a fleet guard

`worker-roles.ts`'s `parseWorkerRoles` fails fast at boot if `WORKER_ROLES` names an unknown role — the roles are `file,row,finalise,cron,campaign` (`cron` covers both `link-metrics-rollup` and `cron-watchdog`; `campaign` covers the `campaign-process` pipeline). But the "union across the fleet must cover all five roles or work strands" invariant from root `CLAUDE.md` is **only checked within one process**: `missingRoles(roles)` logs `logger.warn(..., status: 'partial_roles')` if _this_ process doesn't cover a role — it has no way to know what other pods in the fleet are running, so it can't detect "nobody anywhere is running `row`." Covering the full role set across a deployment is operational discipline, not something the code enforces or can enforce from inside one process.

## Campaign and export emails go through notification-service

`jobs/campaign-process.ts` gives the email and export channels the notification-service client built in `services/notify.ts`. Things that are easy to get wrong:

- **Campaign messages** are sent as `aggregator.campaign.message` with priority `bulk` and key `aggregator:campaign:<jobId>:<itemId>`. The body is `toPlainText` of the Markdown **before** substitution, so a participant's name is never read as Markdown. An empty subject or body after substitution is sent as `(no subject)` / `—`.
- **Item status:** accepted → `sent` with NS's event id as `providerRef`; any other refusal (caller, 400, 409, 413, local `invalid_recipient`) → `failed` with reason `ns_<code>`, where the code is NS's own or `http_<status>`; a configuration refusal (401, 403, 404, 405, `kind: configuration`, Keycloak 4xx) throws so the job retries, and fails no item; no verdict is transient, and becomes `failed ns_outcome_unknown` on the last attempt. While attempts remain, the first transient failure starts no new recipient: sends in flight finish and are recorded, and the job throws so the retry carries on. The key is the same on every retry, so NS replays an email it already accepted.
- **Export** sends `aggregator.export.ready` with key `aggregator:export:<jobId>`; the `notified_at` guard and "throw so BullMQ retries" are unchanged.
- **Without notification-service** (`NOTIFICATION_SERVICE_ENDPOINT`, `NOTIFY_CLIENT_SECRET`, `KEYCLOAK_URL` or `KEYCLOAK_REALM` unset) the worker still boots and sends no email: with the `campaign` role, `assertEmailTransportConfig` logs one `status: 'skipped'` warning naming the missing settings, and every send is refused as a configuration problem (`not_configured`) with no network call. A campaign email job throws and retries, then fails on its last attempt; the export throws so BullMQ retries. The Helm chart requires these settings in clusters, so only a stack run outside the chart starts without email.
- **Boot, with the settings and the `campaign` role:** in `network_admin` mode `assertEmailTransportConfig` refuses an `EXPORT_NETWORK_ADMIN_EMAIL` NS would reject. The API sets the jobs' attempts and backoff when it queues them.

## `/healthz` is liveness-only — it never fails on an unreachable Redis

`health.ts` (#675) serves a `/healthz` liveness endpoint that answers the single question "would a restart help?". It **always** returns `200` when the process can respond at all — a blocked event loop simply fails to answer and the kubelet restarts on the probe timeout, which is the case a restart actually fixes. A dead Redis is deliberately **not** treated as unhealthy: restarting can't bring Redis back, so failing the probe would CrashLoopBackOff every replica through an outage. Instead the body reports `status: "degraded"`, `redis: "unreachable"` (still `200`) so alerting can see it without the kubelet acting on it. Don't wire a readiness-style hard-fail into this endpoint.

## `link-metrics-rollup.ts`: the file's own "idempotent, restart-safe" claim is incomplete

The header comment states: _"Idempotent. Restart-safe via `rolled_up_at IS NULL` filter."_ That's true only if the whole rollup (aggregate → upsert-with-increment → mark-rolled-up) completes atomically — **it doesn't**. The per-bucket `onConflictDoUpdate` (`total/passed/failed/skipped += EXCLUDED.*`) and the final `UPDATE ... SET rolled_up_at = NOW()` are separate statements, not wrapped in `db.transaction()` (confirmed: no `.transaction(` call anywhere in this file, unlike `bulk-finalise.ts` which does use one). If the process crashes after some bucket increments commit but before the final mark-rolled-up write, those rows are still `rolled_up_at IS NULL` — the next run re-selects them and **re-increments the same totals a second time**, silently double-counting. If you're touching this file: either wrap steps 3+4 in a transaction, or at minimum don't repeat the "restart-safe" claim elsewhere without this caveat.

## Bulk `bu:{id}:*` working keys carry a TTL so PII self-expires

The bulk-upload working keys (`bu:{id}:lines` = each uploaded row's cells as a JSON array — the Finaliser rebuilds errors.csv from them without re-parsing CSV, falling back to a `,`-split for a CSV line left by the previous release, `bu:{id}:errors` = per-row errors including PII) carry `BULK_UPLOAD_REDIS_TTL_SECONDS` (default 24h), refreshed on each row-commit so the PII self-expires as a backstop. The stuck-job watchdog also deletes these keys on failure. Pino loggers redact `email` / `phone` (plus secrets), so PII never lands in logs.

## Jobs call Signals with the service token and name the coordinator

Every job uses the one service writer (`services/signalstack.ts`) and names who the call is for with the organisation and coordinator ids. The ids come from the stored `bulk_uploads` or `campaign_job` row, never from the CSV or the campaign content. Signals trusts them, so a job must check the account itself when it starts: `bulk-file-process` fails the file as `coordinator_access_ended`, and `runCampaignJob` fails the job without a retry, when the coordinator is no longer `active`. A campaign from the network admin names `SIGNALSTACK_ACTING_ORG_ID` and no coordinator; with that setting unset, the job fails.
