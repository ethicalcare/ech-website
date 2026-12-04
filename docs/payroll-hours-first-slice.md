# Payroll hours: isolated source-only first slice

Source: ECH Obsidian `Payroll.md`, source ID `14yjhfptj5y`. This is **not a released feature** and must not be represented as live or ready to deploy. The existing report-attached worked-hours review is status-only and fixture-gated; it does not constitute a trusted payroll ledger or a payable-time approval.

`lib/admin/payroll-hours-ledger.js` is a pure, in-memory domain prototype. Fictional tests exercise submissions, returns, version pins, separate signed correction records, manager decisions, and local daily/weekly/monthly aggregation. Worked, manager-approved payable and independently supplied billed units are distinct. Missing ECH-approved pay rules always result in `amountOwed: null`; no pay amount or processing is attempted.

## Integration and release gates

- No hosted API, UI entry point, database table/RLS, session-derived identity, durable idempotency, server clock or source-of-truth binding exists for this module. Caller-provided actor, role, timestamps and source records are **not trusted** in a production request. Do not expose these functions directly to a browser or use their output for payroll or client billing.
- The existing work-hours review route cannot supply exact worked/payable evidence. Integrate only through independently authorized, session-verified, durable server commands and manager-scoped reads; do not re-label care report approval as time approval.
- Correction records require reconciliation against the approved original and any prior handoff. The prototype keeps original totals visible and marks `correction_reconciliation_required`; it does not add replacement evidence to totals or silently alter a prior approval.
- For shifts crossing a local day, exact worked minutes are split using the named time zone, but payable attribution is held because actual break intervals are unknown. Such period totals are incomplete and must be labeled as such in any UI. Other categories (travel, training, leave), clock evidence, overlap/cutoff rules and client-billing evidence remain out of scope.
- Independent security review and fictional persistence/API/UI integration checks are required before a release-ready main push. The full payroll workflow and deployment are not claimed by this slice.

Lesson from independent review: counting an approved original plus its correction as separate work doubles hours; test correction chains against totals before exposing a reporting read. Next comparable delivery: test a corrected approved record and a local-day-crossing interval first, then assess whether the read can distinguish complete versus held payable totals.
