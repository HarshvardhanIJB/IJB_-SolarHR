# UI WP-B2: hand-built tables moved to the shared parts

- All 27 listed files now use `Table` / `TableHead` / `TableBody` / `TableFoot` / `TableRow` / `TableHeaderCell` / `TableCell`. None left hand-built; no `DataTable`.
- Same columns, headings, values, order, test ids and accessible names. No message keys added.
- Old sr-only `<caption>`s are gone; the same text is the table's `aria-label`.
- Where a focusable scroll region existed, the `<table>` now takes `tabIndex={0}` and the box draws the ring (`has-[>table:focus-visible]`). The `region` role is gone.
- Numbers, money and days are right-aligned, except the timesheet week grid (inputs and totals stay left, so they line up).
- Kit index: the chosen form uses the shared `selected` row (adds `aria-current`).
- Also: ring-accent / outline-accent focus styles in these files now use `focus-ring`; two `bg-accent-soft` selected states now neutral.

Open: not type-checked, not seen in a browser; picture baselines change.
Foundation gap: `Table` cannot make its scroll box focusable or take a role (hence the workaround above).
