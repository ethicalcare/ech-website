# Incident reports & follow-up — release handoff

Source: ECH Incident Reports & Follow-up (14yjhfptj5w), including Erick’s decision to alert ECH internally only. This change is **source only**; it does not apply SQL, turn on access, send alerts, invite people, or deploy.

## Data and authority

- `20261203000700_visit_incidents.sql` follows the scheduling and payroll migrations. A default-disabled SQL activation row independently gates the authenticated RPC. Tables have RLS and no direct application grants; only the authenticated RPC can list or mutate.
- Staff with a current assigned-visit grant can file from that visit, entering event time, factual description, and immediate action. Staff see only their own report IDs/status for that assigned visit. Managers with current Operations grants see the in-app inbox across visits. Taking ownership sets a next action; the owner records follow-up, notification decisions and outcome. Closure requires a follow-up since filing or the latest reopen. Every action stores actor, database timestamp, operation ID and exact command payload in private audit events. Optimistic versioning and exact retry identity prevent conflicting or duplicate decisions.
- The inbox is a pull-based internal alert in the signed-in Operations workspace. It is **not** a delivery-guaranteed push alert or emergency paging. Urgent cases must follow ECH’s existing call-first process and then be logged. Neither family nor external contacts receive automatic notifications or report contents. A manager/nurse chooses what to share and logs who, when, how and what was shared in the notification action.
- Up to 500 open items are shown in one inbox, followed by newest closed items to a total of 500; historical closed records are retained in SQL. If more than 500 open items exist, the inbox refuses to silently omit open work and needs a pagination enhancement before activation at that scale.

## Erick’s deployment checklist (not performed here)

1. Independently review the current hosted migration ledger and prerequisites, including Payroll 006, then apply migration 007 in order. Verify default `enabled=false`, revoked direct table privileges, manager/staff/grant/session checks, and actual provider RPC contract against fictional accounts **before** real use. Do not import the synthetic fixture into a hosted database.
2. Confirm ECH’s urgent escalation recipients and response expectations and the staffing procedure for monitoring the inbox. Do not treat this queue as emergency paging or activate if those controls are unstaffed.
3. Explicitly turn on the database activation row and `ECH_INCIDENTS_ENABLED=true` in the approved environment only after those checks; existing hosted Operations read/write flags remain prerequisites. Validate a signed-in staff filing and manager follow-up/closure with authorized test records, phone and desktop. This repository push is not a deployment.
4. Roll back activation by setting `ECH_INCIDENTS_ENABLED=false` and the SQL activation row `enabled=false`. Preserve incident rows and append-only audit events; do not truncate clinical evidence. A code rollback does not itself deactivate a database RPC.

## Evidence and next comparable improvement

The fictional PostgreSQL fixture exercises disabled direct RPC, unrelated staff denial, assigned filing, internal inbox, ownership, stale version, exact retry, follow-up, notification, closure and reopening. The source-backed lesson is that the November 19 board decision scopes the alert to the existing manager inbox and explicitly rules out expanding access: an inbox without current grant checks or with automatic family forwarding would violate it. For the next comparable delivery, test a role change and lost receipt in a rendered phone flow, and record whether the readback clears the retained command without a second report; this is not yet a real-provider result.
