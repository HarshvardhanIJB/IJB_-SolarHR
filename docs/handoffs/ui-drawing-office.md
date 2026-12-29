# UI: Drawing office (design direction A)

**What:** the whole web app on the locked design language in `docs/DESIGN.md`: tokens light and dark, IBM Plex self-hosted, two type scales by `data-register`, compact page header with one tab row, grouped sidebar, role-aware phone tabs, shared table upgrades, and five screen packages. Per-package notes: `ui-foundation.md`, `ui-wp-a.md`, `ui-wp-b1.md`, `ui-wp-b2.md`, `ui-wp-c.md`, `ui-wp-d.md`.
**Not changed:** `packages/payroll`, `packages/rules`, `packages/core`, `packages/db`, `packages/modules`, `apps/worker`, `apps/web/src/server`. The web app calls the same procedures as before. Paper (payslips, registers, letters, PDFs) is pinned to its old look. Every table download has the columns and values it had before (`meta.export: false` on columns split out for the screen).
**One server-side read touched:** `apps/web/src/lib/org-today.ts` reads the organisation's `name` with the time zone it already read, for the candidate portal header.
**Browser tests edited:** `e2e/hiring/session.ts` (dark canvas colour), `e2e/assets/screens.spec.ts` (opens the sidebar section first), `e2e/home/screens.spec.ts` (mask selector), `e2e/home/flow.spec.ts` (no-checkbox check on the table row), `e2e/onboarding/flow.spec.ts` (progress bar value and words instead of a hidden percent).
**Saved pictures:** every baseline differs; regenerate once at landing, with someone looking. Not done in this change.

## Owner's decisions (29 Dec 2026)
- Payslip: the summary keeps the system's line names with a one-line note that the paper copy groups lines under the company's own names.
- Legal entity and benefits policy records: the section's links are a left vertical sub-navigation; one horizontal tab row.
- Careers: company name, count of open roles and their places only; no written description.
- Payroll run: the second per-row "Open the calculation" button stays removed (the name is the link); the Variance change bars are back.

## Follow-ups (each its own small change)
- Payslip summary lines to follow the company's paper grouping: the payslip query returns the paper's rows and labels (from the approved layout) beside the paper HTML; the screen stops using the system labels when they are present.
- An editable company description in organisation settings, shown on careers above the roles.
- Modules that took only the shared look, not a screen-by-screen pass: attendance, timesheets, loans, incentives, benefits, tax, settlements, exits and moves, performance, learning, helpdesk, engagement, assets, vault, reports, rules, statutory, period close, petty cash, company, settings, go-live, opening pay, HR-side offers, onboarding desk and joining.
- `approvals/list-table.tsx` is hand-built: the shared table needs per-row selection and row test ids first.
- Staff sign-in shows the product's name; the auth layout does not load the company's.
