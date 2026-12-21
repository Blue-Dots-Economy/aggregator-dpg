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
5. **Check after the API starts**
   - [ ] Log `networkAdmin.ensureUser` `status: success` once per admin
         (`outcome: created` or `reused`). Any `failure` → fix and restart.
   - [ ] An admin signs in to Campaign Manager; `GET /v1/campaign/voice?limit=1`
         answers `200`.
   - [ ] A voice campaign with participants from two different aggregators
         reaches Raya; `POST /v1/campaign/export` answers
         `403 NOT_THROUGH_ROOT` for the admin.

## Behaviour notes

- An address that already belongs to a coordinator login (has an
  `aggregator_id`) is never given the role; the log says
  `ADMIN_IS_COORDINATOR_LOGIN`.
- An existing user that is disabled stays disabled; enable it in Keycloak.
- Voice items now end at `sent` (was `submitted`), so a person can be called
  again in a later campaign.
