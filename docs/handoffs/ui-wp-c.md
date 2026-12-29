# UI WP-C: the employee's own screens (Drawing office, Phase 2)

Done (by reading only; not seen in a browser, not type-checked):

- Home: personal register; order is needs, punch, leave, pay; flat groups; company figures as a list; no amounts.
- Payslips list: one divided list; icon download button (44 px, named by month). Slip: note under the lists when the company's paper is used.
- My leave: balances as rows (number once), section nav in the header tab slot, quiet waiting states; sheets tidied.
- Claims and trips: personal register on list, wizard and record (staff records unchanged in scale); flat wizard lines; quiet own waiting states through `OwnClaims` / `OwnTrips` contexts in `status.tsx`; secondary destructive buttons are outlined.

Open (files outside this package):

- `leave/section-nav.tsx` still has the pale amber selected state; it needs the shared tabs look and an `inHeader` prop.
- Home cards from tax, benefits, learning, petty cash, engagement and `settlements/my-statements.tsx` keep the old look (accent tiles, `focus-visible:ring` styles, `text-title-3` which does not exist).
- `claims-table.tsx` / `trips-table.tsx` draw the own lists; their rows were not changed.
- `organisation-page.tsx` still opens with a grid of figure tiles.
- UI kit: `CollectionPage`, `RecordPage`, `WizardPage` and `SheetContent` take no `register`; no quiet destructive `Button` variant.
- Saved pictures for these screens need new baselines.
