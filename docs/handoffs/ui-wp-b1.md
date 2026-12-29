# UI WP-B1: pay runs, run page, run outputs, compensation

UI only: no query, input, permission, confirmation or export changed. Not seen in a browser and not type-checked by the worker.

- **Pay runs:** one `Table` (month, pay group, type, state, pay date, people, net pay) from `runs.list`; the month is the link, a click in the row follows it. On a phone, a list of rows (`useIsPhone`, so `run-row` is in the page once).
- **Section links:** `PayrollSectionNav` and `CompensationSectionNav` take `inHeader` and use `org/section-tabs.tsx`. They stay because pay groups, settings and most compensation screens are in the search palette, not the sidebar. `SettingsLinks` is a view switch.
- **Run page:** state, type and pay date in the subtitle; outputs links in the header; `StageRail` is a one-line trail; figures on one line (`tile-*` test ids kept). Overview / People / Variance / Adjustments are still `Tabs` (browser tests ask for `role="tab"`), drawn as a switch by `payroll-run/view-switch.ts`.
- **Stage actions** stay in the "What to do next" card on Overview, not in the header: their dialogs, refusals and focus return live together there.
- **Hold to lock:** same behaviour; the fill is now visible (it was graphite on graphite).
- **Money:** `useMoney` (payroll-run) and `rupees` (compensation) always show two decimals. The grade policy file keeps its old text (`plainRupees`).
- **Tables:** run people, variance, run payslips, payments, journal (server debit and credit in the foot), ledgers, cost report (server total in the foot), register by department.
- **People:** the second "Open the calculation" button per row is gone; the name is the link.
- **Compensation:** lists keep `DataTable`; pay panel, contributions and structure page are sections, not cards, because `ApprovalPanel` is a card.

**Open:** `pay-documents/documents-page.tsx` still stacks the section links and `SettingsLinks` in the page: pass `inHeader`. `Tabs` has no segmented variant, `Table` has no phone list. Saved pictures need new baselines.
