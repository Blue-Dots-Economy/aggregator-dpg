---
paths:
  - 'apps/api/src/routes/**'
  - 'apps/api/src/errors/**'
  - 'openapi.json'
---

# Rule: API design

New and changed routes follow the shared API standard for every Blue Dots DPG: `docs/standards/api-standard.md` (a copy of the one in signals-dpg; change it there first). Existing routes adopt it as they change.

- **CI:** the `API standard` workflow lints `openapi.json` against `.spectral.yaml` and fails on findings your PR adds, then fails on breaking changes (oasdiff) against the base branch. Regenerate `openapi.json` with `pnpm --filter @aggregator-dpg/api spec:dump` before pushing. An intended break is listed in `.oasdiff-ignore.txt`.
- **Add only on `/v1`.** Removing or renaming a field, parameter or route, or making an input required, is breaking: add the new shape beside the old one, and mark the old one deprecated.
- **Errors:** routes throw `httpError(ERR.<KEY>)` and the central handler (`app.ts`) answers RFC 9457 problem details (`application/problem+json`: `type`, `title`, `status`, `detail`, `code`, `request_id`, field errors in `errors[]`), with the legacy `error` envelope beside them for existing callers. Document error statuses with `errorResponses(...)`.
- **New create routes** (`POST` answering `201` or `202`) accept `Idempotency-Key`.
- **Lists** page with `limit` (max 100) and an opaque `cursor` (`next_cursor` in the response; `routes/keyset-cursor.ts`), never `page` or `offset`.
- **Writes to a record others can edit** take `If-Match` with the strong `ETag` from the read: 428 without one, 412 when it no longer matches.
