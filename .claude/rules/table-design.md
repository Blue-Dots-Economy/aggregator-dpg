---
paths:
  - "apps/api/drizzle/**"
  - "packages/db-schema/src/**"
---

# Rule: Table design

New and changed tables follow the shared table standard for every Blue Dots DPG: [https://github.com/Blue-Dots-Economy/signals-dpg/blob/feature/docs/standards/table-standard.md](https://github.com/Blue-Dots-Economy/signals-dpg/blob/feature/docs/standards/table-standard.md). Classify the table first (entity, link, ledger, reference copy, read model, operational, or not a table); the class sets its rules.

- **Sign-off gate:** a PR that touches `apps/api/drizzle/` or `packages/db-schema/src/` fills the `## Table change` section of the PR description (an ER diagram and the data-model note) and needs a code-owner approval. The `table-change-gate` workflow fails the PR without it; write `No table change: <reason>` when no table actually changes.
- **No new audit tables.** `iam_audit` and `campaign_pii_audit` stay as insert-only ledgers until telemetry runs in every environment.
- **Existing rule breaks** (for example `bulk_uploads.verification_confirmed`, a nullable boolean) are fixed when the table next changes.
