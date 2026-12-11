# Profile verification

A coordinator can mark a participant's profile as verified. The record is signed in the name of the coordinator's organisation and stored on the profile in Signals. Bulk uploads can carry the same confirmation for every complete row.

## Turning it on

Verification is set per participant type in the network's `config.json`, served beside `network.json`:

```json
{
  "domains": {
    "seeker": {
      "verification": {
        "enabled": true,
        "bulk_upload_confirmation": "mandatory",
        "fields": { "required": ["name", "phone"], "optional": ["email"] }
      }
    }
  }
}
```

- A missing `config.json`, or a type not listed in it, has verification off.
- `bulk_upload_confirmation` is `mandatory` (the upload needs the box ticked) or `optional`. It defaults to `mandatory`.
- `fields` is read by Signals only. The aggregator never reads the field lists.
- The API serves each type's setting on `GET /v1/aggregator-config` as `domains[].verification`. The web app reads it there.
- Only live profiles can be verified one at a time. A profile still in draft, for example one registered without agreeing to profile creation, is refused as not verifiable. Bulk uploads verify their rows as they are created.

## Settings (api and worker)

| Variable                    | Default | Meaning                                                                   |
| --------------------------- | ------- | ------------------------------------------------------------------------- |
| `CREDENTIAL_SERVICE`        | unset   | The signer. Only `sunbird-rc` is supported.                               |
| `SUNBIRD_RC_URL`            | unset   | Base URL of the Sunbird RC identity service.                              |
| `SUNBIRD_RC_DID_HOST`       | unset   | Host used in each organisation's `did:web` identifier.                    |
| `SUNBIRD_RC_TIMEOUT_MS`     | `5000`  | Timeout of each call to Sunbird RC.                                       |
| `BULK_VERIFY_ATTEMPTS`      | `3`     | Worker only: tries per bulk row before it is reported as not recorded.    |
| `BULK_VERIFY_RETRY_BASE_MS` | `1000`  | Worker only: first wait between tries; it doubles each time.              |
| `VERIFY_ATTEMPTS`           | `2`     | API only: tries per sign or attach step when a coordinator clicks Verify. |
| `VERIFY_RETRY_DELAY_MS`     | `300`   | API only: wait before each retry of that step.                            |

The api, and a worker that runs the `row` role, refuse to start when any type has verification on and `CREDENTIAL_SERVICE`, `SUNBIRD_RC_URL` or `SUNBIRD_RC_DID_HOST` is missing. When the network config cannot be read at startup, they log the failure at error level and start as if verification were off.

## Consent statement

The bulk-upload checkbox shows the `bulk_upload_verification` document from the aggregator `consent.json`. A ticked box is recorded in the consent log with the upload, so every network or brand that turns verification on must have this document. The default file and every network file in `config/` carry it; brand files inherit it.

## Signing identities

Each organisation gets its own signing identity (`did:web:<SUNBIRD_RC_DID_HOST>:…`) when it is approved. Creating it runs in the background, and a failure is logged but never blocks the approval. Until an organisation has one, its coordinators' Verify click is refused with `ISSUER_NOT_REGISTERED` and the API logs the organisation id; run the `create-dids` script for it. `SUNBIRD_RC_DID_HOST` must equal Sunbird RC's `WEB_DID_BASE_URL` without its leading `https://`: the host, plus `:port` if any, and no path. When the two differ, the API logs `WEB_DID_BASE_URL does not match SUNBIRD_RC_DID_HOST`. Signals' `VERIFICATION_DID_HOST` must carry the same value, or Signals rejects the issuer.

- `WEB_DID_BASE_URL` must use `https://`, even locally. Sunbird RC strips only that scheme, so an `http://` value ends up inside every identifier.
- A `WEB_DID_BASE_URL` with a path cannot be matched.

For a local setup, see "Profile verification" in `local-setup/LOCAL_SETUP.md`.

## Bulk upload results

Each upload reports how many rows were verified, how many were not verified because a required detail was empty, and how many could not be recorded. The rows that were not verified are listed in the upload's errors report, which can be downloaded even when no row failed.
