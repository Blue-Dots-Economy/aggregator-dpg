# Deploying network-admin campaigns (#1269)

Hotfix on `202609-s1-rc4` for ALIMCO. The code is off until the settings below
are set, so other deployments of this release are unaffected.

## ⚠ Manual Keycloak step — easy to miss

**Create the realm role `network_admin` in the deployment's realm by hand.**

`infra/keycloak/realms/realm.json` declares the role, but a realm file is only
imported into an **empty** realm. An existing realm (every running deployment)
does not get it.

Without the role:

- the API still starts;
- every boot logs `networkAdmin.ensureUser` `status: failure`
  `sub_operation: assignRealmRole` with the hint
  `create the realm role "network_admin" in Keycloak by hand, then restart`;
- the network admins get `403 NOT_NETWORK_ADMIN` from Campaign Manager.

Keycloak admin console → realm → **Realm roles** → **Create role** →
name `network_admin`. After creating it, restart the aggregator API once so the
boot step assigns it.

## Checklist

1. **Keycloak (realm of this deployment)**
   - [ ] Realm role `network_admin` created (above).
   - [ ] `campaign-manager` client: **Standard flow** (browser login) on.
   - [ ] `campaign-manager` client: Campaign Manager's redirect URIs added.
   - [ ] `campaign-manager` client scopes include `roles` and `email`
         (default in `realm.json`; check on an older realm).
2. **Signals**
   - [ ] The org in `SIGNALSTACK_ACTING_ORG_ID` is a `network_service` org.
3. **Aggregator API settings**
   - [ ] `CAMPAIGN_NETWORK_AGGREGATOR_ID` = an existing **active** aggregator
         that network-admin jobs are filed under.
   - [ ] `CAMPAIGN_NETWORK_ADMIN_EMAILS` = comma-separated admin addresses.
   - [ ] `SIGNALSTACK_ACTING_ORG_ID` set (already required for approvals).
4. **Deploy** the api, worker and web images from the hotfix tag.
   - [ ] Campaign Manager sends `schedule`, `max_retries` and
         `retry_after_hrs` on **every** voice request, coordinator or admin.
   - [ ] Older voice items moved from `submitted` to `sent` (below).
5. **Check after the API starts**
   - [ ] Log `networkAdmin.ensureUser` `status: success` once per admin
         (`outcome: created` or `reused`). Any `failure` → fix and restart.
   - [ ] An admin signs in to Campaign Manager; `GET /v1/campaign/voice?limit=1`
         answers `200`. A `403 NOT_NETWORK_ADMIN` here means the realm role
         is missing or not assigned: create it (above) and restart the API.
   - [ ] A voice campaign with participants from two different aggregators
         reaches Raya; `POST /v1/campaign/export` answers
         `403 NOT_THROUGH_ROOT` for the admin.

## Behaviour notes

- An address that already belongs to a coordinator login (has an
  `aggregator_id`) is never given the role; the log says
  `ADMIN_IS_COORDINATOR_LOGIN`.
- An existing user that is disabled stays disabled; enable it in Keycloak.
- **Removing an admin:** taking an address out of
  `CAMPAIGN_NETWORK_ADMIN_EMAILS` does **not** take the role away. Remove the
  `network_admin` role from that user in Keycloak (or disable the user).
- **Do not** create a coordinator login whose `signalstack_org_id` is the
  network org (`SIGNALSTACK_ACTING_ORG_ID`). Such a login takes the
  coordinator path, so it could export personal data for the whole network
  and would share the network admins' job list. Delete it if one exists.
- All network admins act as the same org, so each sees every network
  admin's jobs in Campaign Manager. They also share that org's submit rate
  limit, active-job cap and `Idempotency-Key` space: one admin's running jobs
  count against the others, and two admins must not reuse a key.
- Network admins can run **voice and email** campaigns; export is refused
  (`403 NOT_THROUGH_ROOT`).
- Before deploying, check that no voice job is `processing`: the Raya batch
  name now carries the job id, so a job mid-retry would not find its old
  batch and could create a second one.
- Voice items now end at `sent` (was `submitted`), so a person can be called
  again in a later campaign. Items from before this release stay `submitted`,
  which the duplicate check treats as still active, so those people come back
  as `duplicate_active`. After the deploy, with no voice job `processing`, run
  `adhoc-scripts/campaign-voice-submitted-to-sent` (it reports the count
  first; nothing to do when it is 0).
- A voice request must now carry `schedule` (timezone, HH:mm start/end, days
  1–7), `max_retries` and `retry_after_hrs`, as on develop; otherwise `400`.
  This applies to **coordinators too**, not only network admins: a
  coordinator request without them, accepted on rc5, is now refused.
  `selected_statuses` is optional: when it is missing the worker sends
  `["Pending"]`, which Raya's start call requires.
- Network admins created on boot are named "Network Admin", so the realm's
  required first/last name does not stop their first login.
