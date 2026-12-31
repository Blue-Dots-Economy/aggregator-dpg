# Exchange demo, Release 2: cheat sheet

Setup, cast and reset: `README.md`. Sign-in: consoles go straight to the email
form; portals use **Login** → **Existing user**. Then enter the email and the
6-digit code from that exchange's Mailpit (A: http://localhost:8025, B: http://localhost:8026).

## At a glance

| Stage                                  | Time  | Windows                                    |
| -------------------------------------- | ----- | ------------------------------------------ |
| 1. Handshake                           | 5 min | Console A, console B                       |
| 2. Sync                                | 2 min | Consoles, portal A, portal B               |
| 3. Apply on the same exchange          | 3 min | Portal A as Asha, portal A as the provider |
| 4. Apply across exchanges              | 6 min | Portal A as Asha, portal B as the provider |
| 5. Connect across exchanges (optional) | 4 min | Portal B as the provider, portal A as Asha |

Open before you start: console A (4100), console B (4101), portal A (5173) as Asha,
portal A as `test-provider-2@example.in`, portal B (3000) as `test-provider-1-b@example.in`.
Each signed-in user needs its own browser profile or private window.

## Stage 1: Handshake

Say: "Two independent exchanges. Before anything is shared, each network admin
decides what to share and approves the other's request."

| #   | Where     | Do                                                                                                                                                     | You see                                                                                                                                           |
| --- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Console A | **Exchange**: point at **This exchange**                                                                                                               | Published, key fingerprint, keep time, record types offered, "Up to date"                                                                         |
| 2   | Console A | **Connect** → Exchange id `exchange-b.local` → **Check**                                                                                               | Exchange B: name, status Active, key fingerprint, published version; **Packs to copy** lists `blue_dot/provider/job_posting_2.0`                  |
| 3   | Console A | Tick `blue_dot/provider/job_posting_2.0`. Under **Where each pack goes**, choose `blue_dot/provider/job_posting_1.0`                                   | "No matching schema here: choose one of ours and add a mapping", and the mapping editor                                                           |
| 4   | Console A | Paste `job_posting_2.0_v2.yaml` into **Mapping YAML** → **Check**                                                                                      | "The mapping checks (YAML)."                                                                                                                      |
| 5   | Console A | Open **Test with your own record** → paste `job_posting_2.0_v2.sample.json` → **Test with this record**                                                | B's record on the left, the same record in A's fields on the right, "Our schema finds no errors in the output." Say: "B's field names become A's" |
| 6   | Console A | **Send request**                                                                                                                                       | **Requests** page: the new request to exchange-b.local, Pending, Delivered                                                                        |
| 7   | Console B | **Exchange** → **Requests** → under **Waiting for your approval**, the card "From exchange-a.local", asks for Provider · Job posting 2.0 → **Approve** | "Nothing is waiting for your approval." On A, the request shows Granted                                                                           |
| 8   | Console B | **Connect** → `exchange-a.local` → **Check** → tick `blue_dot/seeker/profile_1.0`                                                                      | "Same schema here: no mapping needed"                                                                                                             |
| 9   | Console B | **Send request**; then console A → **Requests** → **Approve**                                                                                          | Both consoles list the other exchange under **Connected exchanges**, Active, with **We copy** and **They copy**                                   |
| 10  | Console A | **Open** Exchange B → scroll to **History**                                                                                                            | Newest first: Request approved, Request received, Approved by Exchange B, Connection requested, each with who did it                              |

## Stage 2: Sync

Say: "Each exchange copies only what the other agreed to share, and only shareable
fields."

| #   | Where     | Do                                           | You see                                                                                              |
| --- | --------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 1   | Console A | Exchange B's page → **Sync now**             | "Sync started."                                                                                      |
| 2   | Console B | Exchange A's page → **Sync now**             | "Sync started."                                                                                      |
| 3   | Portal A  | **Provider** tab → **List view**             | 7 listings: A's three and B's four. B's cards have a globe icon; hover shows "from exchange-b.local" |
| 4   | Portal A  | **View more details** on Karnataka Transport | B's posting in A's fields; Job Location and Hiring Manager Name masked (`M***`, `S***`)              |
| 5   | Portal B  | **Seeker** tab → **List view**               | Asha's profile as `A***` with a globe icon ("from exchange-a.local"); location masked                |

## Stage 3: Apply on the same exchange

Say: "First, an ordinary application on one exchange, to compare with what follows."

| #   | Where                | Do                                                                    | You see                                                                                                                              |
| --- | -------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Portal A as Asha     | **Provider** tab → **List view** → **Test Data Services** → **Apply** | A short consent: share name, email and phone if the provider accepts                                                                 |
| 2   | Portal A as Asha     | Tick **I agree** → **Confirm**                                        | "Request sent!" **My Actions**: You applied, Sent, Pending                                                                           |
| 3   | Portal A as provider | **My Actions**                                                        | `A***`, Applied to your listing, Pending, **Needs your review**                                                                      |
| 4   | Portal A as provider | **Accept** → tick **I agree** → **Submit**                            | Accepted                                                                                                                             |
| 5   | Portal A as provider | **View profile** → **View more details**                              | Asha Kumari: full address, Full Name, Mobile Number, Gender, Age. Say: "On the same exchange, acceptance reveals the private fields" |

## Stage 4: Apply across exchanges

Say: "Now Asha applies to jobs that live on another exchange. Her request goes from
exchange A to exchange B, signed and encrypted."

| #   | Where            | Do                                                                         | You see                                                                                                                                                                                                                                             |
| --- | ---------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Portal A as Asha | **Karnataka Transport** (globe icon) → **Apply**                           | The notice "Sharing your details with another Blue Dots exchange". The tick box stays disabled until the notice is scrolled to the end                                                                                                              |
| 2   | Portal A as Asha | Scroll to the end, tick, **Confirm**                                       | "Request sent!"                                                                                                                                                                                                                                     |
| 3   | Portal A as Asha | Apply to **Mysuru Hospital** the same way                                  | **My Actions**: two rows with the globe icon, Sent, Pending                                                                                                                                                                                         |
| 4   | Portal A as Asha | Karnataka Transport row → **⋯** → **View profile** → **View more details** | "Public profile. Contact details are shared once the request is accepted." No hiring manager phone or email                                                                                                                                         |
| 5   | Portal B         | **My Actions**                                                             | Two rows from `A***` with the globe icon, Applied to your listing, Pending, **Needs your review**. The **Profile** column shows the posting: **Driver** (Karnataka Transport), **Nurse** (Mysuru Hospital)                                          |
| 6   | Portal B         | **View profile** on the Driver row                                         | Asha's profile as B holds it: Full Name `A***`, location masked, no phone                                                                                                                                                                           |
| 7   | Portal B         | Driver row → **Accept**                                                    | The notice "Responding to a request from another Blue Dots exchange"; scroll to the end, tick, **Submit**. Accepted                                                                                                                                 |
| 8   | Portal B         | Nurse row → **Reject** → scroll, tick, **Submit**                          | Rejected                                                                                                                                                                                                                                            |
| 9   | Portal A as Asha | **My Actions** (refresh)                                                   | Mysuru Hospital Rejected, Karnataka Transport Accepted                                                                                                                                                                                              |
| 10  | Portal A as Asha | Karnataka Transport → **⋯** → **View profile** → **View more details**     | "Full profile, including the shared contact details." Hiring Manager Mobile Number and Hiring Manager Email now in the card. Say: "Only the contact crosses exchanges, and only after acceptance; Hiring Manager Name and Job Location stay masked" |
| 11  | Portal B         | Driver row → **⋯** → **View profile** → **View more details**              | Asha Kumari: Full Name and Mobile Number in the card, Email below it; location stays masked                                                                                                                                                         |

## Stage 5: Connect across exchanges (optional)

Say: "It works the other way too: an employer on B reaches out to a job seeker on A."

The connect is sent from the provider's active posting, highlighted in the sidebar
(Tailor, Mysuru Textiles).

| #   | Where            | Do                                                                                         | You see                                                                                     |
| --- | ---------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| 1   | Portal B         | **Seeker** tab → **List view** → Asha's card → **Connect**                                 | A form (role, interview_time, interview_mode, message_to_candidate) and the exchange notice |
| 2   | Portal B         | Fill role `Tailor`, an interview time, mode `online`; scroll the notice, tick, **Confirm** | "Request sent!" **My Actions**: You invited to connect, Sent, Pending                       |
| 3   | Portal A as Asha | **My Actions**                                                                             | Mysuru Textiles (globe icon), Wants to connect, Received, Pending, **Needs your review**    |
| 4   | Portal A as Asha | **Accept** → scroll the notice, tick, **Submit**                                           | Accepted; on B the row turns Accepted                                                       |
| 5   | Both portals     | **⋯** → **View profile** → **View more details** on the connection                         | A: Mysuru Textiles' hiring manager mobile and email. B: Asha's name, mobile and email       |

## If something goes wrong

| Symptom                                                         | Cause                                                                                             | Fix                                                                                                |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Check** in Connect says the other exchange cannot be verified | Its documents are not published or not reachable                                                  | In the other console, **This exchange** shows Published; `curl -s localhost:8092/health` (B: 8093) |
| No globe-icon cards on A's portal after **Sync now**            | The sync is still running, or the request was not approved                                        | Wait a few seconds and reload; check **Requests** shows Granted                                    |
| A red box "Sync of … is paused" on the exchange page            | Too many records failed the mapping (for example the v1 mapping, which leaves out APPRENTICESHIP) | Use the v2 mapping (**Fix mapping**), or **Resume sync**                                           |
| **Apply** answers that an active request already exists         | Asha already has an open request to that posting                                                  | Withdraw it in **My Actions**, or use another posting                                              |
| **Confirm** on Connect does nothing; fields turn red            | role, interview_time or interview_mode is empty                                                   | Fill all three                                                                                     |
| An action on a B posting is refused `EXCHANGE_ACTIONS_DISABLED` | `EXCHANGE_ACTIONS_ENABLED` is not on                                                              | Set it in signals-dpg's `.env`, recreate `signals-api`                                             |
| The status on A does not change after B answers                 | A's Adapter was unreachable                                                                       | It is resent automatically; reload My Actions after a few seconds                                  |

## After the demo

Leave everything as it is for questions, or reset for the next run as in
`README.md` (Before you start, steps 4 and 5).
