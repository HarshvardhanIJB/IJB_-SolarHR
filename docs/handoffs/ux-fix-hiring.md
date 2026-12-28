# UI fixes: hiring, joining, people, organisation

Behaviour changes (not just presentation):
- Filters now in the URL: onboarding desk, joiners, talent pool (not its search text), movements, settlements, record changes, logins, asset handovers, asset register (not its search), help queue.
- Not in the URL: candidates, openings, requisitions, directory, positions views (needs a `packages/ui` DataTable change).
- Name/code cells in tables and person cards are real links (open in new tab). In directory and positions a plain click still opens the inspector.
- One reason dialog. Server minimums: 3 (hiring cancel/close; exit not-cleared, withdraw, resume, close, dismiss, my-exit asks), 5 (most others), 10 (offer withdrawal), 2 (pay reference).
- Exit "Reject" now needs a comment.
- Onboarding repeating rows: removal shows an Undo toast.
- Apply form: a refused Continue focuses the first invalid field.
- Accent demoted: org-chart Hire pills; exit clearance, sign and change-request buttons.

Pictures will differ (not updated by this session): org chart and outline (Hire pills), exit case and clearance, person cards/directory, tables with linked names (hover only), entities on phone (new row layout).

Not run: tsc, Vitest, browser tests. Check e2e for offboarding, onboarding, joining, offers, people, org chart (duplicate link names, reason lengths).

Row links do not prefetch (`prefetch={false}` in `RowLink`):
- Where: every `RowLink`: offers, logins, positions, probation, joiners, directory (table and cards), headcount seats, openings, talent pool, candidates, requisitions, asset register, onboarding desk, entities. Other links are unchanged.
- Feel: a first open in production may start slightly later (nothing is fetched on hover or scroll into view). Dev is the same. Directory and positions plain clicks open the inspector, so they do not change.
- Saves: one route request per visible link. It does not save record reads: the person page loads its data in the browser after opening, so prefetch never fetched records or masked fields.
- Recommendation: leave it off, also on short lists; no `prefetch` prop until someone notices a delay. Cost and saving are not measured.
