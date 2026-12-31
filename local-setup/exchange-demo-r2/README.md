# Blue Dots Exchange demo, Release 2

Two exchanges connect through their network admins' consoles, copy each other's
records, and their users apply and connect across them. Contact details are
shared only after a request is accepted.

The stacks are the two-exchange demo in `../exchange-demo` (same compose, same
commands). This folder holds the Release 2 story only: this file,
`CHEATSHEET.md` (the steps, stage by stage) and `DEMO.html` (one slide).

## What the demo shows

| Stage                                  | Where                      | What the audience sees                                                                                                                                                                                                                     |
| -------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Handshake                           | Both consoles              | A asks B for its job postings, with a mapping into A's schema; B approves. B asks A for seeker profiles; A approves. Each step is in History                                                                                               |
| 2. Sync                                | Consoles, then the portals | **Sync now**. B's job postings appear on A's portal next to A's own, marked with a globe icon ("from exchange-b.local"); Asha's masked profile appears on B's portal                                                                       |
| 3. Apply on the same exchange          | A's portal                 | Asha applies to an A posting; its provider accepts and sees Asha's full profile                                                                                                                                                            |
| 4. Apply across exchanges              | A's portal, then B's       | Asha applies to two B postings after reading the exchange notice. B's provider accepts one and rejects the other. Asha sees both answers; on the accepted one, B's contact appears in the posting's card. B's provider sees Asha's contact |
| 5. Connect across exchanges (optional) | B's portal, then A's       | B's provider connects to Asha's profile; Asha accepts on A; contact on both sides                                                                                                                                                          |

## Cast

|                         | Exchange A                                                                                           | Exchange B                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Exchange id             | `exchange-a.local`                                                                                   | `exchange-b.local`                                                                                                       |
| Console (network admin) | http://localhost:4100, `netadmin@exchange-a.local`                                                   | http://localhost:4101, `netadmin@exchange-b.local`                                                                       |
| Portal                  | http://localhost:5173                                                                                | http://localhost:3000                                                                                                    |
| Sign-in codes (Mailpit) | http://localhost:8025                                                                                | http://localhost:8026                                                                                                    |
| Serves                  | Seeker profiles and job postings (`job_posting_1.0`)                                                 | Job postings (`job_posting_2.0`); shows A's seeker profiles as copies                                                    |
| Users in the demo       | Seeker `test-seeker-1@example.in` (Asha); provider `test-provider-2@example.in` (Test Data Services) | Provider `test-provider-1-b@example.in`: Karnataka Transport (Driver), Mysuru Hospital (Nurse), Mysuru Textiles (Tailor) |

| Shared          | From                  | To                              | Converted                |
| --------------- | --------------------- | ------------------------------- | ------------------------ |
| Job postings    | B (`job_posting_2.0`) | A (stored as `job_posting_1.0`) | Yes, by the demo mapping |
| Seeker profiles | A (`profile_1.0`)     | B (same schema)                 | No                       |

Both portals run on `localhost` and share cookies: sign in to A and B in
separate browser profiles or private windows. The demo uses three portal users
(Asha and A's provider on A, B's provider on B), so three windows.

## Before you start

| Step | Action                                                                                                                                                                                                        | Check                                                                                            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 1    | Bring both stacks up as in `../exchange-demo/README.md` §1 and §4 (signals-search with the Adapter's token)                                                                                                   | `curl -s localhost:8092/health` and `localhost:8093/health` answer `bluedots-exchange-adapter`   |
| 2    | signals-dpg's `.env` has `EXCHANGE_ACTIONS_ENABLED=true` and `EXCHANGE_ADAPTER_CLIENT_SECRET` set                                                                                                             | Without the first, an action on another exchange's record is refused `EXCHANGE_ACTIONS_DISABLED` |
| 3    | Keep the mapping and its sample record at hand, from the exchange-adapter checkout: `deploy/exchange/mappings/exchange-a.local/exchange-b.local/job_posting_2.0_v2.yaml` and `job_posting_2.0_v2.sample.json` | -                                                                                                |
| 4    | Reset an earlier run, first on A's portal: Asha withdraws any request still pending (My Actions → **⋯** → **Withdraw** → **Submit**)                                                                          | Done before step 5: the withdrawal is sent to B while the agreement still exists                 |
| 5    | Then in each console: **Exchange** → **Open** the other exchange → **Remove**. This ends the agreement and deletes the copies                                                                                 | Each console shows "No exchanges connected yet"                                                  |

Earlier requests stay in My Actions, and earlier entries stay in the consoles' Requests
and History. For an empty list, start from
fresh stacks: `../exchange-demo/README.md` §5 (Stop, restart, reset).

## Good to know during the demo

| Point                  | Detail                                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What crosses exchanges | Shareable fields only, with private fields masked (`A***`). After acceptance, only the contact (name, email, phone) is sent, encrypted to the other exchange                           |
| Consent                | An action on another exchange's record, and every answer to one, shows a notice that must be read to the end before the tick box unlocks. Each exchange records its own user's consent |
| Status                 | B's answer reaches A at once; if A is down, it is resent for 24 hours                                                                                                                  |
| Sync                   | Copies refresh on a schedule; **Sync now** starts one at once                                                                                                                          |
| Schema changes         | Not part of this demo. A breaking change on B pauses that record type in A's console (`docs/exchange/OPERATOR-CONSOLE.md` in exchange-adapter)                                         |
