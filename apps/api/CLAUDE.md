# CLAUDE.md — apps/api

Guidance specific to working inside `apps/api`. Read the root `CLAUDE.md` first (product/architecture overview) — this file covers what's non-obvious once you're actually editing files here.

## Auth is consistent but per-file, not framework-enforced

There is no global Fastify `preHandler` hook wired at `app.ts` level. All verification logic lives in one shared module, `services/auth/access-token.ts` (`authenticate`, `requireApproved`, `authenticateAny`), but **each route file calls a thin wrapper** around it, either its own local one (e.g. `requireApprovedAuth()` + `requireAuth()` in `dashboard.ts`) or the shared coordinator check `requireCoordinatorAuth()` in `routes/coordinator-auth-shared.ts`, used by the bulk upload, registration link and onboarding routes. Every handler in a file calls its wrapper as its first statement (verified across all route files — no handler currently skips it), so today's code is consistent. But **nothing prevents a new route from omitting the call** — the build succeeds either way. If you add a coordinator route, use `requireCoordinatorAuth()` rather than a new copy, and call it first in every handler.

Service-account-only endpoints additionally gate on `subject.startsWith('service-account-')` (`aggregator-maintenance.ts:145`) — `authenticateAny` alone accepts both end-user and service-account tokens and doesn't distinguish privilege level. **That check is known-broken and tracked separately** (`sub` is a UUID for service accounts too, on every client, so the `startsWith` can never match) — do not copy it into a new route. The correct discriminator, used by `requireCampaignCaller` (`campaign/auth.ts`), is a positive match on `preferred_username` (`service-account-<client>` for a service account vs. the human username for a password-grant token on the same client).

**Acting account (`x-acting-account`).** An org owner whose login also holds its own coordinator account may send `x-acting-account: <coordinator users.id>` with its owner token. Only `requireApproved`, `authenticateAllowingActing` (used by `GET /v1/aggregators/profile/me` alone, which must also show a pending account) and the actor resolver accept it; `authenticate` alone does not, so the profile PATCH, which writes the login's Keycloak attributes, refuses it. `services/auth/acting.ts` checks that the account is the coordinator linked to this login, that the login also holds an owner account, and that the coordinator and its org are active, else `403 ACTING_ACCOUNT_INVALID` (`503 ACTING_UNAVAILABLE` on a store failure). The route permission is still the edge's: the token's `roles` claim carries the coordinator account's roles as `acting:<id>:<roleKey>` entries (`ACTING_ROLE_PREFIX`, `@aggregator-dpg/rbac`), which the edge applies only with a matching header and then instead of the owner's roles (`docs/rbac/rbac-edge-enforcement.md` §3.2). Any other reader of the `roles` claim must ignore `acting:` entries. **The login's organisation:** every coordinator login carries its account's `organisations.id` in the `org_id` attribute, so the portal token's `signals_acting_orgs` names exactly that organisation and Signals checks it on a forwarded token. Approval writes it (`services/auth/login-org.ts`). `requireApproved` reads it from the token; when the token has none it reads the coordinator's row, uses that for the request and saves it on the login. An acting call does the same whenever its token disagrees with the row. It is cleared on a shared login when the coordinator account is inactive or has no org, when the login lost its owner or coordinator account, and when the network-admin home org is handed over (`clearLoginOrgOf`). Writes are best-effort; the token carries the value from its next refresh. Every Signals call for a coordinator names both ids, from `signalsCaller` (`services/auth/signals-caller.ts`): the organisation as `x-acting-org-id` and `users.id` as `x-acting-coordinator-id`.

**Shared login = an admin account and no `user_id`.** A login is an owner's shared login only when an admin account is linked to its Keycloak user **and** that user carries no `user_id` (`services/auth/shared-login.ts`; the self-add never writes it). Token roles (`token-roles.ts`), coordinator approval (`decisions/coordinator.ts`) and the console's Keycloak writes (`coordinatorLoginForWrite`) all use that check. A person registered as both an owner and a coordinator before self-add, whose Keycloak user carries the coordinator's `user_id`, keeps the old behaviour: each account's roles are written separately and coordinator Keycloak writes are made. Before deploying, count the people who hold both account types, read-only (before deploy, every one of them is such a legacy case):

```sql
SELECT count(*) AS contacts_with_both_types
FROM (SELECT contact_id FROM users GROUP BY contact_id
      HAVING count(DISTINCT user_type) = 2) AS both_types;
```

**Open question (product / architect): a former owner keeps acting access.** The acting check (`acting.ts`) asks whether the login holds _an_ owner account, not whether it still owns the coordinator's org. After an ownership transfer, a former owner whose admin account remains keeps acting as its own coordinator account in the old org (its edge roles are that coordinator's, not an owner's). This is the current behaviour and is not changed here.

## Registration status has no documented state machine — here it is

`AggregatorStatus = 'pending' | 'active' | 'inactive' | 'retired'` (`packages/db-schema/src/schema-types.ts:17`) is a bare type union in code with no transition diagram anywhere. In practice:

Approval goes through **one service per entity** — `services/decisions/coordinator.ts` (`approveCoordinator`) and `services/decisions/org.ts` (`approveOrg`). Onboarding is by invite only, so the only caller is invite activation (`services/invites/activate.ts`); there is no reject path and no decision mail. Rows rejected before invite-only onboarding stay `inactive` with their `rejected_at`.

- **Approve** (`pending → active`) must enable Keycloak **before** its compare-and-set (`approveFromPending()`, the commit point). When that CAS loses (the row left `pending` or is gone) it **compensates**: the Keycloak user is disabled and stamped `rejected` again. An org approval is CAS-first (owner access is granted after it wins). The loser gets `already_decided` with the row's `status`.
- **The stale prune is race-safe too** (C3): `deleteIfPending(id, cutoff, beforeCommit)` deletes only a still-pending, still-stale row and runs the Keycloak delete inside that transaction while holding the row; a Keycloak failure rolls the row back, a decision that landed first leaves it alone.
- `retired` exists in the type but its transition path isn't in the approval routes above — check `aggregator-maintenance.ts` before assuming where it's set.

## Consent lives only in the ledger, written in the create transaction (migration 0029)

`consent_record` (was `aggregator_consent_record`) is the only home of consent: `users.consent` is gone, and the profile's `consent` is composed from the coordinator's newest `registration` / `registration-backfill` row (`given_at` = its `accepted_at`). Rows carry the permanent audit key (`subject_type` `user` | `organisation` + `subject_id`) and typed `user_id` / `org_id` links that drop to NULL when the subject is deleted; a trigger refuses every other UPDATE and every DELETE.

Registration is fail-closed in **one transaction**: `aggregatorConsentWriter()` (`routes/aggregator-registrations.ts`) and `orgConsentWriter()` (`routes/aggregator-orgs.ts`) read the consent config first, then hand `store.create()` a `recordConsent` hook that writes the ledger row **inside** the create transaction (through `getConsentLedger().withExecutor(tx)`). A ledger failure throws, so the contact, the account / org and the consent all roll back and the store answers `CONSENT_WRITE_FAILED`. Keycloak is provisioned only after that commit. **Do not move the ledger write out of the transaction or after provisioning** — that would let a subject exist without a consent record. Rows of subjects deleted later (a Keycloak failure, the stale prune) stay, unlinked. The profile PATCH refuses `consent` (400): consent is read-only after registration.

**Consent is recorded once, at registration — the profile PATCH cannot change it (ae842508, breaking).** `PATCH /v1/aggregators/profile/me` has no `consent` key and its body schema is `.strict()`, so a body that sends `consent` is refused with `400 SCHEMA_VALIDATION`; the store's update path no longer writes `aggregators.consent`. Do not re-add it — a client-supplied consent object would let the stored record and the append-only ledger disagree.

## Known gap: Keycloak calls have timeout but no retry — flagged, not fixed here

`.claude/rules/error-handling.md` requires "retry transient failures at least once with exponential backoff" on every external call. `services/idp-admin/keycloak.ts` (582 lines) routes every admin call through `safeFetch` (`:530`), which applies `AbortSignal.timeout(HTTP_TIMEOUT_MS)` uniformly — but **there is no retry loop anywhere in this file**. This is a real, verified deviation from the repo-wide rule, not a doc gap. If you're touching this file for an unrelated reason, don't assume retry exists; if you're adding retry, be aware Keycloak admin calls (user enable, role assign) are not all naturally idempotent — check each call site's side effects before wrapping it in a blind retry.

## Accounts live in `users` (migration 0027)

`aggregators` was renamed `users` (ids kept: the Keycloak `user_id` attribute, the token claim and the Signals `external_id` still point at the same rows). Things that are easy to get wrong:

- **Two account types share the table.** `user_type = 'coordinator'` rows are coordinators (registration state, `org_id`, and `signalstack_org_slug` / `signalstack_org_name`, which hold their display slug and name). `user_type = 'admin'` rows are org owners and hold **identity only** — every coordinator column is NULL (`users_role_shape_chk`). The column defaults (`status`, `profile`) remain for coordinator inserts, so an admin insert must write explicit NULLs — use `db/account-writes.ts` `linkAdminAccount`, never a hand-written insert.
- **The user store sees coordinators only.** Every read AND write in `services/user-store/postgres.ts` goes through `coordinator(...)` (`user_type = 'coordinator'`). An admin id must never resolve as an aggregator — keep that filter on any new query.
- **An org's owner is `organisations.org_owner`** (an admin account; one per person, shared by every org they own; `owner_user_id` before 0028). Deleting an org releases the owner's account once it owns nothing else — a database trigger (`organisations_owner_ad`), whatever path deletes the org. A Keycloak owner user is deleted by the stale prune only when the owner has no other org (`orgStore.ownerIsShared`).
- **IdP logins are provider-neutral** — `user_identities (user_id, user_type, provider, subject)` (migration 0040; `user_type` copies `users.user_type`, kept equal by a composite FK, and a `BEFORE INSERT` trigger fills it when an insert leaves it out, so an older image still records logins), provider `IDP_PROVIDER` (`services/idp-admin/provider.ts`). Recorded once, never overwritten (`MISMATCH`), one account **per type** per external login (`DUPLICATE`): an admin and a coordinator may share one login. `userOf(provider, subject, userType?)` returns the admin first when no type is given; `accountsOf` returns both. Coordinators' logins are recorded lazily (review link, first approved request) via `services/identity-store/record.ts`.
- **Coordinator columns since 0029:** `serves text[]` (the profile types served, network domain ids; `'{}'` = none; the domain object's `type` is its first entry, and `actor_type` is always `'aggregator'`; requests are checked against the multivalued `aggregator_type` token claim, which the console rewrites before ending the coordinator's sessions; approval is refused with `409 NO_PROFILE_TYPES` while it serves no network domain, and `docs/profile-types-sync-runbook.md` brings Keycloak in line with `serves` on an existing instance), `alternate_phone` (the Beckn `contact.alternatePhone`), `invite_id` (the consumed invite; the invited address is read through it, else `profile.legacy_invite_email`). Admin rows have `serves = '{}'` and NULL for the others (`users_role_shape_chk`).
- **Drizzle names follow the columns** (0029): `users.signalstackOrgSlug` / `signalstackOrgName`, tenant tables' `userId`, `onboarding.signalstackOrgSlug`, `campaignPiiAudit.actorOrgId`, `registrationStatusEnum`; the `aggregators` / `aggregatorOrgs` aliases are gone. The domain objects and the session call the coordinator's `users.id` `userId`, and the auth context calls the Keycloak login `subject` (#1084). The API queues bulk file jobs with `userId` only.
- **Migrations at boot are guarded** (`db/migration-guards.ts`): `runMigrations()` refuses an applied migration that is not in the journal, and refuses to apply the user & org instance upgrade (0023 onwards) at boot on a database that holds data — existing instances migrate with the instance-upgrade tool (`src/tools/instance-upgrade.ts`, run from the API image; `docs/user-org-migration-runbook.md`). Dev / e2e databases can set `ALLOW_TRAIN_ON_BOOT=true`; never a deployment.
- **The instance-upgrade tool** (`src/tools/instance-upgrade.ts`, `node dist/tools/instance-upgrade.js check | run | data | enrich | enable-owners | backfill-user-id | remove-aggregator-id`, or the whole DB+Keycloak sequence as one resumable, validate-then-run command `run-all --snapshot-taken <id>`) is split into **three layers**, run in order:
  - **Schema** — `run` takes a database from exactly 0022 to the latest migration in **one transaction** that applies every migration (`db/migrate-core.ts` `applyPending`, which writes the same `__drizzle_migrations` rows drizzle does) and runs every verify gate, committing only when all are 0. The migrations hold the DDL **and the DML coupled to it** (a constraint backfill, a retype that reads the column it then drops, a seed→re-point→constrain sequence): that data move is part of the schema change and must stay in the migration.
  - **Standalone data** — `data` (`instance-upgrade-data.ts`, loaded lazily) runs data migrations that have **no** ordering dependency on a DDL step, each in its own transaction with a verify. `DATA_STEPS` is **empty** today (0027–0029's data moves are all schema-coupled); it is the home + policy for future ones. Config-free, like `check` / `run`.
  - **External deps** — `enrich` / `enable-owners` (`instance-upgrade-online.ts`, loaded lazily) do the Keycloak work; they need the full API env. (The boot reconcile `services/organisation-root.ts` is the runtime half of this layer.) `backfill-user-id` and then `remove-aggregator-id` (same module) are one-offs outside `run-all`, run once the release is deployed: the first copies each coordinator's Keycloak `aggregator_id` into `user_id`, the only id the API reads; the second removes `aggregator_id` and refuses a coordinator whose `user_id` is missing or different (#852). They and `enrich` are the only code that reads `aggregator_id`. `setAttributes` rewrites the whole Keycloak user and neither takes a lock, so a write can be lost if API pods are starting at the same moment (their start-up roles reconcile rewrites every user); finish each with a dry run that reports nothing left to do, and re-run until it does.
  - `check` / `run` / `data` are **config-free** (no `config.ts` import; only `DATABASE_URL` + `AGGREGATOR_NETWORK`). The operator SQL lives in `scripts/sql/` (`instance-upgrade-check.sql`, `*-verify.sql` with a `category` column, `fixes/`) and is copied into the image at `/app/sql`. It never prints row data — keep it that way. **Rule for a new migration:** DDL + only schema-coupled DML in the `.sql`; standalone data in a `DATA_STEPS` entry; external work in the online step.

## Person contacts live in `contact` (migrations 0025 / 0026)

A coordinator's and an org owner's name / email / phone are stored once, in `contact`, and referenced by `users.contact_id` (since 0027 an org owner is an admin `users` row; every FK to `contact` is named `contact_id`; a second one in the same table would take a role prefix). The stores compose the Beckn `contact` the API has always returned (`contact` row + `users.alternate_phone` for `alternatePhone`, and the org's `legal_name` / `gst_number` for `company` / `gstNumber` since 0028), in the legacy jsonb key order, so responses are byte-identical to before. Things that are easy to get wrong:

- **`contact.id` is PII.** It is `sha256(lower(email):phone)` (`contactId()` in `@aggregator-dpg/shared-primitives/contact`, `contact_id_of()` in SQL — golden vectors pin them together). Never log it or put it in a URL.
- **One person per email and per phone, across coordinators AND org owners** (`contact_email_unique`, `contact_phone_unique`). The phone is the OTP login key. Org create pre-checks this (`PHONE_EXISTS` / `OWNER_ALREADY_REGISTERED`) and profile PATCH too (`PHONE_EXISTS` / `USER_EXISTS`), both before touching Keycloak; the unique indexes are the backstop.
- **Write through `db/contact-writes.ts`, inside the store's transaction.** Changing an email or phone re-keys the row in place (FKs are `ON UPDATE CASCADE`). It is refused when the contact is shared by two roles (`SharedContactError` → 409 `CONFLICT`) or when the new email + phone already form another person's contact (`ContactTakenError` → `USER_EXISTS`); rows are never merged.
- **Orphan contacts are collected by the database** (`contact_gc()` from the `users` `AFTER DELETE` trigger; an org delete releases its owner's account first) — do not add app-side deletes.
- **Store errors never echo the driver message**: Drizzle puts the query parameters (emails, phones) in it. Log the SQLSTATE and constraint name instead.
- **Existing instances run a pre-flight before deploying** — `docs/contact-migration-runbook.md` (stop-the-world; `scripts/contact-migrate.sh preflight | dry-run | apply | verify`). 0025 is also the pre-deploy script, so it must stay idempotent.
- **A new migration's journal `when` must exceed every earlier entry's.** The migrator skips by that high-water mark, not by hash, so a smaller `when` is silently never applied. `runMigrations()` holds an advisory lock, so replicas booting together are safe.

## Organisations (migration 0028)

`aggregator_orgs` was renamed `organisations` (ids kept) and the hierarchy flag is gone: the org routes are always registered. Things that are easy to get wrong:

- **One root.** Exactly one `org_type = 'network_facilitator'` org (the root, `parent_id` NULL); every other org is `aggregator` under it. An invited org registers under the org that invited it: the root or an active aggregator org. `organisations.depth` (root 0) is set by the store; `max_depth`, `max_children` and `max_total_orgs` (config `aggregator.organisation.hierarchy`) are checked under one advisory lock (`aggregator-dpg:org-tree`) taken first in every tree write: create, revive of a rejected org, move (`PATCH /v1/org/parent/update/:id`, network admin), a `known_as` change and a `known_as_values` list change. Each org defines the "known as" values of its direct children (table `org_known_as`, one row per org holding the list as jsonb in the shape the API serves; no row for an empty list; `known_as_values` on the wire); a child's `known_as` is a key from that list or the built-in `aggregator`, with no depth rule. The `Organisation` domain object does not carry the list: read it with `orgStore.knownAsValues(id)`, and `known_as_name` is picked from the parent's row by a join. Only `GET /v1/org/read/:id` and `GET /v1/org/hierarchy` return a list, and only when `fields` asks: the read's `fields=known_as_values` adds `org.known_as_values`, its `fields=parent.known_as_values` adds `org.parent` (`{ id, name, known_as_values }`, the parent's stored list; `null` unless the caller owns the parent), and the hierarchy's `fields=known_as_values` adds `network.known_as_values`. The choices for a child (`knownAsChoices`: the parent's list, else only `aggregator`) live in `@aggregator-dpg/shared-primitives/user-org`, so the API and the console share them. `OrgSchema` has no list; the read uses `OrgReadOrgSchema`; the `fields` parameter is built with `fieldsQuerySchema` from `@aggregator-dpg/shared-primitives/dto`. See `docs/org-hierarchy.md`. There is no Default org: migration 0041 removes the one 0028 created, and refuses while anything still references it (existing instances empty it first, adhoc-scripts `coordinator-org-move`). 0041 keeps the org's Keycloak group id in an `iam_audit` row (`default_org_removed`); the boot IdP mirror deletes that group once and records `default_org_group_removed` (`removeDefaultOrgGroup` in `services/organisation-root.ts`). The root is owned by an admin account reconciled at boot by `services/organisation-root.ts` (`ensureRootOrganisation()`: root owner = first `ADMIN_EMAILS`; also mirrors the root, the home org and their owner into Keycloak and gives the owner sign-in access, soft-failing). A configured address that is a coordinator's is **refused** (logged; the current owner stays): a login may hold one admin and one coordinator account, but the root owner holds no coordinator account, except the network admin's own in its home org (`slug = 'network-admin'`). Neither that account nor an inactive one in the home org (a former network admin's) counts against a configured root owner; an active teammate there still does. In Keycloak, an existing user carrying a `user_id` is not granted owner access either. A replaced owner leaves the group; once it owns nothing it loses `org_owner` and its sessions, and is disabled only when its Keycloak user carries `created_by = aggregator-owner` (a reused login may be a Signals account). The migration seeds placeholders (`network`, `network-admin@nf.invalid`).
- **The organisation store sees aggregator orgs only.** Every read and write in `services/organisation-store/postgres.ts` goes through `scoped()` (`org_type = 'aggregator'`); only `findRoot()` returns the root. The store keeps its `displayName` field for now.
- **Every coordinator has an org** (`users.org_id`, required by `users_role_shape_chk`); `Coordinator.parentOrgId` is that id. Coordinators join only through an invite into an active org (`POST /v1/user/invite/accept`).
- **Org details belong to the org.** `url`, `locations`, `contact.company` and `contact.gstNumber` are rendered from the coordinator's org (`organisations.profile` keys `website` / `gst_number`, columns `locations` / `legal_name`), falling back per field to the coordinator's own values in `users.legacy_org_details` (`services/user-store/org-details.ts`). Profile PATCH of any of them → `409 ORG_DETAILS_READ_ONLY`, and so does a coordinator registration that sends `url` / `locations`. The `organisations.url` / `gst_number` columns are no longer read or written (migration 0033 copied their values into `profile`); they are dropped in a later migration.
- **Org fields are schema-driven.** Every field of the deployment's `org-registration.v1.json` except `display_name`, `owner`, `consent`, `address` and `state` lives in `organisations.profile` (the default schema has `website`, `gst_number`, `domains`; brands add their own). `services/org-schema-validator.ts` compiles that schema with Ajv and validates these fields at registration (`POST /v1/org/invite/accept`; keys the schema does not declare are dropped) and on console edits (`profile` in `PATCH /v1/org/metadata/update/:id`; only properties marked `x-updatable`; `null` removes a key; the store merges keys in one statement). Markers it reads: `x-network-domains` (choices = the network's domain ids), `x-check: "gstin"` (GSTIN check character via `@aggregator-dpg/shared-primitives/org-details`, stored upper-cased); formats and messages come from the schema's `pattern` + `x-error-message`. A bad field answers one `400 SCHEMA_VALIDATION` with `fields.field_errors` (field → message) and saves nothing; stored values are never re-checked. A new org field is a schema change only. Name, `legal_name`, `description` and `locations` stay fixed fields (columns). Only the org's owner edits any of them; anyone else in reach, the network admin included, gets `403` and sees the details read-only. `known_as` is not an org detail: the owner of the org's parent sets it through `PATCH /v1/org/known-as/update/:id` (the network admin for a top-level org, `ownsParentOf` in `routes/v1-org.ts`), and an owner edits its own `known_as_values` list through the same route (body `known_as_values` instead of `known_as`; the response adds the saved list). Org create maps `address` / `coordinates` to `locations` (`services/org-location.ts`).
- **Tenant rows carry `org_id`** (the user's org at insert time), filled by a `BEFORE INSERT` trigger (`tenant_set_org_id`) — inserts never pass it.

## Console: `/v1/user/*` and `/v1/org/*` (Phase 5)

Org owners and the network admin sign in to the same portal (the Keycloak gate admits the `org_owner` realm role; see the root `CLAUDE.md`) and manage their orgs through `routes/v1-user.ts` and `routes/v1-org.ts`. Things that are easy to get wrong:

- **Who is calling comes from the database, every request.** `requireActor(req)` (`services/auth/actor/`) verifies the token, refuses a service account (`preferred_username` starts with `service-account-`), then resolves: a token with `user_id` (the shared rule `readUserIdClaim` in `@aggregator-dpg/shared-primitives/user-id-claim`) → that coordinator, **only when its recorded login (`user_identities`) is this token's subject** (the database, not a token claim, is the authority for who a coordinator is); without → `user_identities` by subject → an admin and the active orgs it owns (never by email). No account → `403 USER_NOT_PROVISIONED`; an admin owning no active org → `403 NOT_ORG_ADMIN`; a coordinator not approved → `403 NOT_APPROVED`. Only `GET /v1/user/read/me` admits a coordinator. The resolver's contract mirrors RBAC's `ActorResolverBase` (handoff: `docs/plans/phase-5-rbac-handoff.md`).
- **The network admin is the root's owner** (the first `ADMIN_EMAILS`). Like every owner, it reaches only what it owns: the root and the orgs it owns and their coordinators; an owner reaches the orgs it owns and their coordinators. `reachableOrgIds` never means "every org". With RBAC enforced, coordinator management (`/v1/user/search`, `read/:id`, `decision`, `metadata/update`, `create`) also needs `org.manage` in the coordinator's org (`services/authz/manage-scope.ts`, #873); the shipped Network Admin role lacks it, so the network admin manages coordinators only in orgs it owns, and out-of-scope ids answer 404. Listing and reading coordinators (`user/search`, `read/:id`) also accept `network.administer` with a `view` scope, but the scope stays the orgs the caller owns: nobody sees the coordinators of an org it does not own, the network admin included. The org routes (`org/search`, `read`, `metadata/update`) take `org.manage` or `orgs.onboard` (`anyCapability`). Those route-level permissions are decided at the edge (next section); `manage-scope.ts` is the API's own per-organisation check.
- **An owner also reads, view-only, the direct children of its own orgs, and nothing deeper** (`services/authz/view-scope.ts`, `orgStore.childIds`). The network admin owns the root, so it reads the top-level orgs. Org read/search use this view reach; a search filter (`parent_id`, `descendants_of`, `status`, `name_prefix`) only narrows it, so no request returns a grandchild. Coordinator read/search keep the owned reach. Every write (edits, invites, roles, org metadata) keeps the owned reach; editing a visible child answers 403, anything deeper 404. The owner contact of a child org is masked in every RBAC mode, and those reads log `relation: 'below'`.
- **New orgs join by invite.** An owner (or the network admin, for the root) invites orgs under its own (`POST /v1/org/invite`); the invited owner's first email sign-in activates the org (`POST /v1/user/activate`). Every Org Admin holds `orgs.onboard` (migration 0035). RBAC is unchanged: roles held in an org do not apply below it (`docs/org-hierarchy.md`).
- **Out of reach is `404`, not `403`** (`services/authz/scope.ts`), so ids cannot be probed; `403` means the actor's kind cannot use the route at all (an owner on `org/access/repair`, a caller setting `known_as` on an org whose parent it does not own, the network admin editing the details of an org it does not own). A search with an out-of-reach `org_id` is an empty page.
- **Contact data is plain within reach** (P5-8); every single read (`user/read/:id`, `org/read/:id`) logs actor id and target id. Console logs carry ids and field names only — never values, contact data or a reject reason.
- **The network admin acting in someone else's org mails that org's owner** (`notifyOwnerOfAdminAction`, what changed by field name): coordinator invites, decisions and domains served, and an org move. When the owner of a parent org changes a child's `known_as`, the child's owner gets its own email (`notifyOwnerOfParentAction`), unless the same account owns both.
- **Decisions and edits share a per-actor budget** (`CONSOLE_WRITE_RATE_*`, fail-open). Invites have no per-organisation hourly limit, by decision: throttling how often invites are sent is the API gateway's job (Kong), not the API's. Each request is capped at `INVITE_MINT_MAX_RECIPIENTS`. The console invite reaches the API from the web BFF inside the cluster, so only the gateway limit on the web host applies to it.
- **Invites** (`POST /v1/user/invite`, `POST /v1/org/invite`) share `services/invites/mint.ts`: an address already a coordinator of this org is reported under `existing` and not mailed (coordinator invites only); any other existing account gets a "you already have an account" mail and counts as `sent` (no probing). An invite row and its token carry a `role`: `coordinator` joins `org_id`, `org_owner` registers a child org of it (the root for the network admin). `POST /v1/org/invite` checks the tree limits before minting; accept checks them again.
- **Invite accept** (`POST /v1/user/invite/accept`, `POST /v1/org/invite/accept`, read with `GET …/invite/read`) runs the same registration code as the public submit in `invite` mode (`routes/invite-shared.ts` checks the link): the email must be the invited one (`INVITE_EMAIL_MISMATCH`), no review mail is sent, and the Keycloak user is created **enabled, `emailVerified: false`, `decision_made = invited`** with no roles, so the invitee can sign in with an email code; the account stays `pending` until then. The invite is claimed before anything is created and given back if the registration does not complete.
- **Activation** (`POST /v1/user/activate`, `services/invites/activate.ts`) is what replaces the owner's approval for an invitee. The portal calls it after the first sign-in; it activates only a `pending` account whose Keycloak user is `decision_made = invited` **and** `emailVerified` (the OTP authenticator marks the email verified after an email code, so a phone sign-in does not count). It runs `approveCoordinator` / `approveOrg` with `decidedBy = invite:<inviting org owner's id>`, then mails the inviting org's owner (`coordinator_joined` / `org_joined`). The route is `access: 'public'` at the edge because the edge refuses role-less tokens on `signed_in` routes and an invitee holds no role yet; the handler itself requires a user token. An invitee who never verifies stays pending until the stale-registration prune (`POST /admin/v1/aggregator-registrations/cleanup-stale`, service auth) removes it: pending older than `APPROVAL_TOKEN_TTL_SECONDS` + `REGISTRATION_PENDING_GRACE_MS`. Nothing schedules that call yet. Self-registrations still pending from before invite-only onboarding cannot be activated; they are converted to `invited` once at deploy time.
- **Unused invites** are listed by `POST /v1/user/invite/search` and `POST /v1/org/invite/search` (pending or expired rows, newest first, keyset paged); an invitee who registered is a `pending` coordinator or org in the usual searches. The role name an invited org is shown with is `aggregator.organisation.invite_role_label` (default "Super Admin"), served as `organisation.invite_role_label` on `/v1/aggregator-config`.
- **Owner access.** Org approval enables the owner's Keycloak user, grants `org_owner` and adds the group (`grantOwnerAccess`); `POST /v1/org/access/repair/:id` re-runs it; the release's one-off `train enable-owners` does it for owners approved before Phase 5. Public self-registration, the owner grant links and the review and "already registered" emails are gone: organisations and coordinators join only by invite.
- **How an owner joins their own team is `OWNER_SELF_ADD_MODE`** (`owner` default, `auto`, `off`; served as `features.owner_self_add` on `/v1/aggregator-config`). `owner`: the owner uses `POST /v1/user/self/add` from the console. `auto`: `POST /v1/org/invite/accept` also takes `team_consent` (the coordinator Terms and Privacy, shown on the organisation form) and creates the owner's coordinator account `pending`, on the owner's contact and login, with its consent row in the same transaction, serving the org's `x-network-domains` choice (else every domain); activation approves it right after the org (`approveOwnerTeamAccount`, `services/registration/owner-self-add.ts`), never writing the owner's Keycloak user. Either step failing is logged and does not fail registration or activation; the console self-add then finishes the pending account (reactivation path). `off`: self-add answers `403 SELF_ADD_DISABLED` and activation approves nothing. The stale prune removes a never-verified owner's pending coordinator row in the same pass as its org (coordinators are pruned first; the row's FK to the org is `restrict`).
- **Paging is keyset with an opaque cursor** (base64url JSON): coordinators by `(date_trunc('milliseconds', created_at) desc, id desc)` — the cursor is a JS `Date`, and rows inserted in one transaction share an instant, so both sides compare at millisecond precision — orgs by `(lower(name), id)`.

## Route permissions are decided at the edge, not in the API

An Envoy + OPA edge in front of the API decides every route's permission before the request arrives (`docs/rbac/rbac-edge-enforcement.md`). The API does **not** check route permissions itself any more (decision E6: each check exists in one place). Things that are easy to get wrong:

- **`config.rbac` is still required on every route**, and the app refuses to boot without it (`assertRouteDeclared`). It is no longer enforced here: `pnpm --filter @aggregator-dpg/api routes:dump` exports the declarations to `policy/rbac/edge/routes.json`, which the edge policy (`policy/rbac/edge.rego`) matches requests against. **A changed declaration needs `routes:dump` re-run**; CI fails on drift.
- **The API keeps what the edge cannot decide**: account state (`requireApproved`, `requireActor`), reach (404), the per-organisation checks (`manage-scope.ts`, `checkCapability` with `strict` on role assignment), contact masking and the assignment rules. `recordRouteCaller` only records a coordinator's login.
- **An instance with `RBAC_MODE=enforce` must run the edge.** The API cannot tell whether one is in front of it (decision E7). Without it, every route that predates RBAC still has its account-type checks, but nothing checks the route permission.
- **The edge reads roles from the token's `roles` claim**: a multivalued, admin-only Keycloak user attribute that the API keeps in step (`services/authz/token-roles.ts`). It is rewritten after every role change (assign, revoke, leaving an org, a coordinator decision, an org approval), by a sweep every `RBAC_TOKEN_ROLES_SWEEP_MS` (failed writes, expired PII Access) and by a full reconcile at boot and every `RBAC_TOKEN_ROLES_RECONCILE_MS` (`token-roles-sweep.ts`). **A new path that adds or removes a role must call `requestTokenRolesSync`.** A revoked role keeps working until the user's token is refreshed, about 5 minutes (decision E6).
- **The edge's role catalogue comes from the API**: `edge-catalogue.ts` pushes the snapshot and the RBAC mode to OPA (`PUT /v1/data/catalogue`) at boot and on every refresh tick. OPA down, or empty after a restart, refuses everything (fail closed).
- **Signals gets the same catalogue as an OPA bundle**: `GET /v1/opa/bundles/signals.tar.gz` (`routes/opa-bundles.ts`, `services/signals-bundle/`) serves `rbac.rego`, `policy/signals/decision.rego`, the catalogue and the org tree to the `signals-api` service account (`SIGNALS_BUNDLE_ALLOWED_AZP`), cached `SIGNALS_BUNDLE_CACHE_MS`, with an `ETag`. A new Rego file it ships must also be copied into the image (`Dockerfile`). See `docs/rbac/rbac-edge-enforcement.md` §3.4.

## RBAC built-in roles are seeded by migration, not loaded from config (0031)

Built-ins changed since the seed: 0035 (`org_admin` gains `orgs.onboard`), 0038 (`coordinator` gains `profiles.export` and `profiles.view_pii`, so every team member exports profile lists and sees personal details through membership, with no per-person grant or expiry; the optional `data_export` and `pii_access` roles are unchanged and add nothing for a team member), 0042 (`coordinator` gains `profiles.verify`) and 0045 (`org_onboarder` loses `profiles.verify`: an owner verifies only by acting as its own coordinator account). The console shows `coordinator` as "Onboard Seekers & Providers"; the stored name is still "Coordinator".

The six built-in roles and the permission catalogue live in **code** — `BUILTIN_ROLES` and `CAPABILITIES`/`permissionDefinitions` in `packages/rbac` — and are seeded into the `permission` / `role` / `role_permission` tables by migration **`0031_rbac_seed.sql`** (0030 creates the tables). There is **no `config/rbac.yaml`** and no per-network/brand override any more: built-ins are identical on every instance and change only with a **new migration** (never by editing 0031 — the migrator skips an applied migration by the journal high-water mark). `initRbac` (`services/authz/runtime.ts`) just loads the role snapshot at boot — no file load, no sync. Custom roles are still written at runtime (`custom-roles.ts`). Changing a built-in role means editing `BUILTIN_ROLES` **and** adding a migration with upsert INSERTs; the integration drift test (`services/rbac-catalogue/__tests__/postgres.integration.test.ts`) fails until the seed matches `permissionDefinitions(CAPABILITIES)` + `BUILTIN_ROLES`. 0031 is generated from those two sources, so regenerate rather than hand-edit.

## CUSTOM-ROLES deploy toggle (`RBAC_CUSTOM_ROLES_ENABLED`)

A deploy-time switch for the network-admin role-authoring capability, **default
`false` (opt-in)**, `config.ts` next to `RBAC_MODE`. It is **subordinate to
`RBAC_MODE`**: with `RBAC_MODE=off` nothing is loaded and this flag has no
effect. When it is off (and RBAC is on), the full-off semantics are:

- **One gating point:** `loadSnapshot` (`services/authz/runtime.ts`) drops
  non-built-in roles, so the in-process snapshot is built-in-only everywhere —
  at boot (`initRbac`) and on every refresh (`refreshOnce`). Existing custom-role
  **assignments go inert automatically** because `effectivePermissions`
  (`packages/rbac`) skips any held role absent from the snapshot; the rows are
  **not** deleted and revive if the flag is turned on.
- **Authoring routes are not registered.** `POST /v1/roles/create`,
  `PATCH /v1/roles/update/:key`, `POST /v1/roles/delete/:key` exist only when the
  flag is on — off they 404 and are absent from the OpenAPI spec. `GET /v1/roles`
  stays registered (built-in-only via the snapshot). The three
  `custom-roles.ts` functions also carry a `custom_roles_disabled` guard that
  maps to the same 404 (defense in depth; the primary gate is not-registering).
- **`GET /v1/user/roles/:id` filters inert assignments.** When off, `listUserRoles`
  drops `additional` rows whose role is not in the (built-in-only) snapshot, so
  the read matches what actually grants anything.
- **Surfaced to web:** `GET /v1/aggregator-config` always carries
  `features: { custom_roles: <flag> }` (always-present, like `signals_ui_urls`).
- **Only the edge limits authoring to the network admin** (`network.administer`,
  strict). Inside the API the three routes call `requireActor`, which admits
  any org owner, so an instance that turns the flag on must run the edge
  (decision E8).

## Bulk-upload: the API only validates, reserves, and enqueues

Streaming CSV parsing is entirely `apps/worker`'s job (see `apps/worker/CLAUDE.md`). The API side (`routes/bulk-uploads.ts`) does: `POST /v1/bulk-uploads` returns upload instructions from the object-storage package → `/start` checks the uploaded file through the same package (`stat`: existence plus a size-0 check and `BULK_UPLOAD_MAX_BYTES` as belt-and-braces; storage already refuses oversized files through the signed POST policy, and `/start` deletes an empty or oversized file it rejects) → `store.markUploaded` → `enqueueBulkFileProcess` (`services/bulk-queue/index.ts`, `jobId = uploadId` for idempotent enqueue — a retry of `/start` can't double-enqueue). `GET /v1/aggregator-config` carries `bulk_upload_max_bytes` so the web app checks the size before it creates an upload, and `GET /v1/bulk-uploads` leaves out uploads that never started (`pending`, or failed by the watchdog as `upload_abandoned`). If enqueue fails after `markUploaded` succeeds, the row is left `uploaded` with no active job — recovery relies on the worker's stuck-job watchdog (`cron-watchdog.ts`, see `apps/worker/CLAUDE.md`), not a retry here.

**Rate limits (#848).** Two fixed-window Redis buckets in `services/bulk-upload-rate.ts`, keyed by the authenticated user id (i.e. per coordinator): `POST /v1/bulk-uploads` allows **5 per hour** and `GET /v1/bulk-uploads/template` **30 per hour**. Exceeding either returns `429 RATE_LIMITED` with `retryAfterSeconds`. The numbers are hard-coded constants, not env config, and the limiter fails open on a Redis error.

## Emails go through notification-service

Every API email (invites, invite joined, admin action, known-as, support) is sent as a notification-service event through `services/notify/transport.ts`. A call site builds the event type and variables with `services/notify/values.ts`, which holds the event types and value formats NS templates expect. The support reference comes from `services/support/reference.ts`. There is no switch back to the aggregator mailer, which this release removes (#597); rolling back means reverting the release. Things that are easy to get wrong:

- **Failure rules stay per call site.** Owner notices and invites only log a failure; support answers `502 SUPPORT_SEND_FAILED` (or `503 SUPPORT_NOT_CONFIGURED` when email is disabled, below). Within one invite batch, the first send that gets no answer from NS skips the rest (`BatchEmailTransport`).
- **Invite counts.** An invite whose email was refused or skipped is still minted and counted under `not_emailed`, not `sent` / `resent`, so the inviter knows to send it again. An email that got no answer counts as sent, because NS may have accepted it.
- **Keys:** support uses `aggregator:support:<reference>`; every other email gets `aggregator:<event_type>:<uuid>`. The request id is sent as `correlation_id`. Logs carry `notifyLogFields` only, never an address or value.
- **Without notification-service** (neither `NOTIFICATION_SERVICE_ENDPOINT` nor `NOTIFY_CLIENT_SECRET` set; an empty value counts as unset) the API refuses to boot (`NOTIFY_CONFIG_MISSING`), because onboarding is invite-only and there is no other way to send. Only `EMAIL_DISABLED=true`, set by the root compose file for stacks with no notification-service, lets it boot and send no email: `assertEmailTransportConfig` logs one `status: 'skipped'` warning naming the missing settings, and every send is refused as a configuration problem (`not_configured`) with no network call. Notices log and carry on; invites are still minted and counted under `not_emailed`; support is reported disabled (`GET /v1/support/config` answers `enabled: false`, so the web hides the form) and `POST /v1/support` answers `503 SUPPORT_NOT_CONFIGURED` before it uses a rate-limit slot. With only some of the settings set (one of those two, or both without `KEYCLOAK_URL` / `KEYCLOAK_REALM`) the API refuses to boot with a `ConfigError` naming the missing settings, and `EMAIL_DISABLED=true` together with either of those two settings refuses to boot too (`NOTIFY_CONFIG_CONFLICT`). The decision is `notifySettingsState` in `@aggregator-dpg/notification-client/config`, shared with the worker. The Helm chart requires these settings in clusters and never sets `EMAIL_DISABLED`.
- **Boot, with the settings:** `assertEmailTransportConfig` refuses a support address NS would reject, more than 10 support `cc` (fixed in NS), or support attachment limits above `NOTIFY_ATTACHMENT_MAX_FILES` / `NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES`. Those two must equal NS's settings of the same names; their defaults match NS's (3 files, 5 MB).
- **Campaign email and export jobs** are queued with `CAMPAIGN_EMAIL_BACKOFF_MS` (exponential) so their retries outlast an NS restart.

## Health probes & observability

`/health/live` is a static liveness probe (no dependencies). `/health/ready` probes Postgres (`select 1`) + Redis (`ping`) with a 2s per-dependency timeout, returning `503` and naming the failing dependency otherwise. On `SIGTERM` the shutdown path drains Fastify and the PG pool, then `Promise.allSettled` closes the rate-limiter, Redis, and the bulk queue — **do not add a long-lived connection without also closing it here**, or shutdown will leak it.

`signalstack-writer` forwards an optional `requestId` as the `x-request-id` header from request-scoped call sites (dashboard, public-lookup, registration-links, approvals) so a trace correlates across services. The worker `onboard`/login-backfill paths have no request context and don't propagate it (known follow-up).

A Signals `409 PROFILE_LIMIT_REACHED` is mapped to `SIGNALSTACK_PROFILE_LIMIT_REACHED` and categorised as `limit_reached` (not `system_error`) in `errors.csv`, and surfaced on registration links. More generally, the bulk worker classifies a failed push by **Signals' own error code** (forwarded by the writer as `details.upstreamCode`), using `SIGNALS_REJECTION_CATEGORY` in `apps/worker/src/jobs/bulk-row-process.ts`. Row-data rejections (`INVALID_ITEM_STATE`, `FST_ERR_VALIDATION`, `MISSING_IDENTIFIER`, `AGE_REQUIRED`, `USER_LEVEL_INCOMPLETE`, `CONSENT_DECLINED`, `U18_NOT_ALLOWED`, `LOCATION_OUTSIDE_COUNTRY`) are `validation`; `DOMAIN_LOCKED`, `USER_ALREADY_EXISTS` and `IDENTITY_CONFLICT` are `duplicate`; anything unlisted stays `system_error`. A non-system row's errors.csv reasons are Signals' per-field `fields` as `field: message` lines (signals-dpg#785), else its bare `message`, never the `signalstack [CODE]: …` transport chain. A new Signals data error is one line in that table. `onboard` sends `Idempotency-Key` on the account and profile creates, so a retry returns the first result.

## Public registration submit — two things that are not obvious from the route

**`item_locations` is transport metadata, not a profile field (#778).** The submit body may carry `item_locations` — the coordinates the registrant picked from the address autocomplete. `public-registration-links.ts` reads it and then **deletes it from the body**, exactly like the consent and birth-year keys, so it never reaches Ajv or the signalstack `item_state`. It is validated locally (strict numbers, lat/lng bounds, max 25 entries) rather than forwarded blind: signals would answer with its own 400 that this route cannot attribute back to the offending key. Absent or empty means no suggestion was chosen — or no Maps key is configured — and signals geocodes the address text instead, which is the behaviour that predates the field.

**The local `participants` mirror is gone (#780, then migration 0024).** It deduped per phone and used to report `skipped`, which after the client-side gate came down meant a participant was told "already registered" while a second profile had just been created upstream — it pushed to Signals regardless of its own UPSERT result, so the local verdict was simply wrong. #780 stopped it deciding the outcome; 0024 removed the table. Signals is the identity authority. The writer calls `POST /accounts`, then `POST /items` with `account_id`; when the account already holds this network and domain profile under this aggregator (`held_items`, or a `409 profile_exists`), nothing is written and the route answers `409` `skipped`. Another aggregator never blocks a submission: each aggregator creates its own profile for a person, and `owned_elsewhere` is always `false` (kept, deprecated, on the wire). The `link_submissions` row is inserted before the push and its id is the `Idempotency-Key` (`link-submission:<id>`), so a retried push returns the first result.

**One profile per person, network and domain for each aggregator.** A second link submission for the same person is `skipped`; a bulk row for a held profile updates it (`PATCH /items/{id}` with `If-Match`).

**Consent versions are sent, never guessed.** The writer sends the version of each consent the participant accepted, read from the participant consent document (`aggregator.network.consent_source`, `services/consent-versions.ts`). A missing document or version answers `503 CONSENT_VERSION_UNAVAILABLE` before Signals is called; a version Signals no longer accepts answers `422 CONSENT_VERSION_STALE`. Bulk uploads read the versions at `/start` and carry them in the queue job.

**Profile reads for a signed-in user use that user's token.** Profile export and Verify's read build a per-request writer (`getRequestSignalStackWriter`) that forwards the request's bearer token when `SIGNALSTACK_FORWARD_USER_TOKEN` is on; a `401` fails the call, with no fallback to the service credential. `SIGNALSTACK_FORWARD_USER_TOKEN` is off by default (service credential); turn it on per environment once its Signals accepts forwarded portal tokens. The verification attach still uses the service credential.

**A rejected field is named, never a generic push failure (#904).** The route's own Ajv failure returns `400 SCHEMA_VALIDATION` whose `detail` reads `Website: Please enter a valid web address.` (one sentence per field, Signals' wording via `@aggregator-dpg/network-config/field-errors`) plus `fields.field_errors`. A Signals `400 INVALID_ITEM_STATE` on the push is the participant's data, not a server fault: it is returned as the same `400 SCHEMA_VALIDATION` with Signals' per-field messages, not `502 SIGNALSTACK_PUSH_FAILED`.

**Brand `attribution` on `/v1/aggregator-config` is opt-in (signals-dpg#720).** The response only carries an `attribution` array when the resolved `brand.json` declares one, so every deployment that does not is byte-identical to before.

## Campaign PII audit log (#617)

`campaign_pii_audit` is **append-only** and records every campaign action that
**releases data** — export, voice, email, and the non-PII dump. Status/list GETs
are deliberately NOT audited: the rule is data release, not API traffic, and
clients poll every 5-10s.

- A campaign writes **two** rows sharing `correlation_id = campaign_job.id`:
  `requested` from the API, `completed` from the worker on terminal status.
  A dump writes **one**. That row's `actor_org_id` is never set at all —
  `DumpAuditInput` (`packages/campaign-audit/src/interface.ts`) has no such
  field, and `PostgresCampaignAuditWriter.recordDumpAccess` (`postgres.ts`)
  omits the key from the insert rather than passing an explicit `null` — the
  column stores NULL as a result. That NULL is meaningful: it marks a
  whole-network, un-org-scoped access, and must never be backfilled with a
  guessed org.
- `event` is the phase, `outcome` is the result. `outcome` is NULL on
  `requested` rows.
- `piiFields` (on the `requested` row) carries **field NAMES and counts
  only, never values** — see the interface's module doc
  (`packages/campaign-audit/src/interface.ts:8-9`). The voice channel is the
  one place this needed active enforcement: `content.variables` is
  caller-supplied free text (not a schema-validated field-name list), so
  before it is copied into `piiFields` it passes through
  `apps/api/src/campaign/audit-field-names.ts`'s
  `sanitizeAuditFieldNames`/`auditFieldNameEntries`, which keeps only
  identifier-shaped strings, each at most `MAX_FIELD_NAME_LENGTH` (64) chars,
  and at most `MAX_FIELD_NAME_COUNT` (50) of them per row, replacing whatever
  it drops with a count — `+N redacted (non-identifier)` for shape failures,
  `+N redacted (too long)` for an over-length entry, `+N redacted (over
limit)` once the count cap is reached — three distinct markers, never
  folded together, so each count means what it says and never the raw value
  itself. Known residual gap: a single-word ASCII value up to 64 characters
  (e.g. a first name with no space) is indistinguishable from a real field
  name by that filter and passes through unredacted; don't rely on it to
  catch that case.
- The writer (`@aggregator-dpg/campaign-audit`) is **write-only** — no update,
  delete or read. That absence IS the append-only guarantee; do not add one.
- Writes are **best effort**: they happen after the operation is already durable
  and never fail a campaign.
- The `completed` row carries the four outcome-count columns
  (`resolved_count`, `skipped_count`, `failed_count`, `sent_count`), plus
  (export channel only) `recipient_ref` and `destination`. All are populated
  at every point that writes a `completed` row — the worker's success
  roll-up and final-attempt-failure paths (`campaign-process/index.ts`), and
  the watchdog's stalled-job sweep (`jobs/cron-watchdog.ts`, see below) —
  from `rollUpStatus`/`countItems`'s item-status tally
  (`services/campaign-job-client.ts`), never re-queried separately.
  `toAuditCounts()` (same file) does the mapping:
  - **`resolved_count` ← `resolved + submitted`.** Voice items created before
    #1225 terminate at `submitted`; newer ones end at `sent` once Raya has them
    in a batch, so the duplicate guard releases them — handing a contact to
    Raya IS the release, so it must be counted. Without this, a fully successful
    voice campaign would audit as `outcome: 'succeeded'` with every count at
    zero, which reads as "measured, and nothing happened" rather than "not
    measured" — worse than leaving the columns null. This mirrors
    `deriveJobStatus`'s own `succeeded = resolved + submitted + sent`
    grouping, so the counts and the derived status agree about what counts
    as a release. `sent_count` counts items handed to the
    channel's provider (export/email's own success write, and voice since #1225).
  - **`skipped_count` aggregates three item statuses that are deliberate
    no-ops rather than a release** — `skipped_not_owned`,
    `skipped_no_contact`, and `duplicate_active` — never split across the
    fixed audit columns.
    `recipient_ref`/`destination` are an OPERATOR address and the deterministic
    S3 export key respectively (`resolveExportRecipient`/`exportObjectKey`,
    `campaign-process/index.ts`) — both helpers are shared between the send
    path and the audit write so the two cannot drift, and both are left unset
    for voice/email (an operator address must never be attributed to a channel
    that never released one).
- **`error_code` is dual-purpose — not a stable enumeration.** Depending on
  which code path wrote the row it holds either a genuine error code (the
  dump route's `503 DUMP_NOT_CONFIGURED`, or the watchdog's `stalled` below)
  or a raw exception class name (`err.constructor.name`,
  `campaign-process/index.ts`'s worker-completion write) — usually the
  literal string `Error`, since most thrown errors in this codebase are
  plain `Error`s rather than a named subclass. Renaming the column (e.g. to
  `error_class`) was considered and rejected: dump rows carry a real error
  code, so that name would be wrong for every one of those. Query this
  column expecting free text, not a fixed set of values.
- **The stalled-job watchdog also writes a `completed` row** (#617
  follow-up): `jobs/cron-watchdog.ts`'s stall sweep force-fails a
  `processing` job whose heartbeat went stale, which is a terminal
  transition per §6 of the design doc — the worker may have died mid-run
  after already releasing data to some participants, which is exactly the
  case with the least room for a missing completion record. That row has
  `outcome: 'failed'`, `error_code: 'stalled'`, and the counts above, plus
  (export channel only) `destination` and `recipient_ref` — the sweep's
  `.returning()` also selects `requested_by` (alongside `channel` and
  `org_id`), so it recomputes `recipient_ref` with the exact same
  `resolveExportRecipient` helper a normal export completion uses, against
  the worker's own export-recipient config. Still an operator address, never
  a participant's.

Find gaps (audit rows that should exist and do not):

```sql
SELECT j.id, j.channel, j.status, j.created_at
FROM campaign_job j
LEFT JOIN campaign_pii_audit a
  ON a.correlation_id = j.id AND a.event = 'requested'
WHERE a.id IS NULL;
```

The mirror check (every `completed` has a `requested`) must exclude
`channel = 'dump'`, which legitimately has no `requested` row.

The reverse gap — a job that reached a terminal status but never got its
`completed` row — is exactly the anomaly the watchdog fix above closes;
`campaign_job` never has `channel = 'dump'` rows, so no exclusion is needed
here:

```sql
SELECT j.id, j.channel, j.status, j.created_at
FROM campaign_job j
LEFT JOIN campaign_pii_audit a
  ON a.correlation_id = j.id AND a.event = 'completed'
WHERE j.status IN ('completed', 'partial', 'failed')
  AND a.id IS NULL;
```

## Verification configs (`/v1/instance/verification/configs/*`)

A verification config names the attributes of one profile type and schema version that a config type (`vc` today) uses, each with a required flag. Table `verification_configs` (migration 0047), store `services/verification-config/`, routes `routes/v1-instance-verification-configs.ts`: `list`, `create`, `read/:config_id`, `update/:config_id` (PATCH) and `retire/:config_id`, all for the network admin (`network.administer`; anyone else gets 403).

- **Checks.** The body passes its Zod schema first. Then `checkVerificationConfig` (`@aggregator-dpg/network-config/verification-config`) checks the content against the item schemas of the loaded network config and `CREDENTIAL_PROVIDERS`. An update checks the stored config with the patch applied. `settings` is merged key by key (`mergeSettings`): an absent key keeps its stored value, a `null` key is removed. Only the settings keys the patch sends are checked; the other stored keys are kept unchecked, so a stored `credential_provider` that is no longer in `CREDENTIAL_PROVIDERS` does not block other changes. A broken rule answers `400 schema_validation` with one `errors[]` entry per field (`pointer`, `code`, `detail`). The store checks uniqueness, the version and the retired state.
- **Versions.** `ETag` is the config's `version` in quotes. Update and retire need `If-Match`: 428 when it is missing, a wildcard or a weak tag; 412 when it is not the stored version. Retiring a retired config answers 200. A retired config is never made active again.
- **Create retries.** `Idempotency-Key` uses the shared idempotency store, scoped to the admin.
- **`unknown_keys`** is computed on every response from the schemas this process loaded. It is not stored and not cached.
- **Cache.** Only the lookup of the active config of a scope (`findActive`) is cached. `getVerificationConfigStore()` returns the Postgres store behind `CachedVerificationConfigStore` (`cached.ts`), which keeps `findActive` results in Redis for `VERIFICATION_CONFIG_CACHE_TTL_SECONDS` (default 300; `0` turns the cache off) and passes `list` and `read` straight to the Postgres store. The list, read, update and retire routes therefore always use the stored row, so the `ETag` the console gets is the version `If-Match` is checked against. Keys carry a generation number held at `verification-configs:generation`. A successful create, update or retire increases it, so every older entry on every replica is no longer read. When Redis has no generation it is set once (`SET NX`) to the current time in milliseconds, which is above every generation used before. "No active config" and errors are not cached. A Redis failure or a call over `VERIFICATION_CONFIG_CACHE_TIMEOUT_MS` sends the lookup to the database with a warning; a failed increase after a write is logged as an error and the write stands, so the lookup can be stale for at most the time limit.
- **Settings.** `VERIFICATION_CONFIG_CACHE_TTL_SECONDS`, `VERIFICATION_CONFIG_CACHE_TIMEOUT_MS` (default 250), and `CREDENTIAL_PROVIDERS`: comma-separated `key:uses` entries, the key lower-case kebab-case and `uses` one of `verification`, `vc`, `verification+vc` (`CredentialProvidersSchema`), default empty. The API refuses to boot for an entry without uses, an unknown or repeated use, or a repeated key. A `vc` config may name only a provider enabled for `vc` (`providerKeysFor`); with none, no config may name a `credential_provider`. `GET /v1/instance/settings` serves the VC-enabled keys as `verification.credential_providers` and every provider with its uses as `verification.providers` (`[{ key, uses }]`).
- **Issuing code** reads the active config of a scope with `findActiveVerificationConfig(configType, profileType, schemaVersion)` from the service index, which uses this cache.

## Tests

Mixed convention within this app: most route/service files have a sibling `*.test.ts` (e.g. `aggregator-approvals.test.ts`), but several service subpackages use a `__tests__/` folder instead (`services/idp-admin/__tests__/`, `services/user-store/__tests__/`). Either is fine here; match whichever convention the file you're touching already uses. One `.integration.test.ts` exists (`services/idp-admin/keycloak.integration.test.ts`), excluded from `pnpm -w test` per the repo-wide rule.
