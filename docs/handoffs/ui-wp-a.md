# UI WP-A: approvals, organisation, people, hiring

**What exists.** The approvals, org chart, organisation, people and hiring screens in the "Drawing office" language. UI only: no router, query input, permission or link target changed.

- **Shared pieces:** `org/section-tabs.tsx` (`SectionTabs`, a section's links as the header's tab row; `SEGMENTED_TABS`, a class for a second level of `Tabs` drawn as a segmented switch) and `org/record-section.tsx` (`RecordSection`, `RECORD_COLUMNS`: flat sections with hairlines, up to three columns of pairs).
- **Section navs:** `OrgSectionNav`, `PeopleSectionNav` and `HiringSectionNav` take `inHeader`. Without it they keep their old place, in the new look (offers, onboarding, analytics and headcount still use that).
- **Approvals:** `approvals/list-table.tsx` draws a table on desktop; phones get a list (only one of the two is in the page). The drawer keeps the decision in a bar at its bottom. The approvals data carries no amount, so there is no amount column.
- **Org chart:** the canvas fills the window under the header (768 px and wider), 70% of its height on phones. Legend and hints sit behind a "Legend" button in the canvas toolbar. Vacant seats no longer pulse.
- **Records and lists:** codes, numbers and phones have their own columns; tables use `maxHeight="fill"`; `/staff/me` uses the personal register.

**Deviations.** `ListTable` is a hand-built `<table>`: `DataTable` cannot tick only some rows, and draws its phone list and table together, which doubles the row test ids. Requisition budgets show in full, not shortened.

**Affects other screens.** `RequestStatus` shows "Waiting" quietly (also on Home). `ApprovalPanel` and `ApprovalCard` have a quiet Reject. `ScheduleDialog` and the delegation form are drawers.

**Open.** Not type-checked, not run, not seen in a browser. Saved pictures of all these screens need new baselines. Applications of an opening, my interviews and the settings lists are still lists, not tables.
