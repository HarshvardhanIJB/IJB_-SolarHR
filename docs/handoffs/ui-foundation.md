# UI foundation (Phase 1 of "Drawing office")

**What exists.** `packages/ui` follows `docs/DESIGN.md`: tokens for light and dark, IBM Plex Sans, two registers, flat surfaces, sections in the sidebar that open and close, a compact page header, and a table whose heads, first column and totals stay in view. All existing names and props remain.

- **Registers:** `src/styles/registers.css` re-declares `--text-*`, `--sh-control-{sm,md,lg}`, `--sh-pill` and the header sizes per `data-register`. The shells set it on their root and on `<body>` (for portals). `<Page register="personal">` opts a page in. The root font is 15 px, so `h-8` is 30 px: write real pixels or a `--sh-control-*` height.
- **New tokens:** `primary-fill(-hover)`, `on-primary`, `signal`, `on-signal`, `signal-wash`, `signal-ink`, `focus`, `focus-soft`, `on-negative`, `row-hover`; `--font-paper`; utility `code`.
- **New exports:** `Money`, `SignedDocumentCard`, `SkeletonTable`, `tintInk`, `SheetSize`, `BadgeEmphasis`.
- **New props:** `DataTable` `pinFirstColumn`, `maxHeight`, `totals`, `totalsLabel`, `mobileValue`; `Badge` `emphasis`; `SheetContent` `size`; `Page` `register`; `PageHeader` `tabs`; `SkeletonRow` `variant`.
- **Sidebar:** `SECTIONS_START_OPEN` in `src/shell/nav-sections.ts` (false). Choices are kept under `solarhr-nav-sections`. Closed sections keep their links in the page, hidden.
- **Phone tabs:** `phoneTabs` in `apps/web/src/components/auth/staff-shell.tsx`. `phoneBarIds` in the home package is no longer used by the app.
- **Paper:** `.sh-paper` holds its own face, type scale, corners and colours. Do not retune it with the screen tokens.

**Deviations.** Desktop drawers and the inspector sit flush against the right edge with square corners. `Stagger` and `useStaggerItem` no longer animate. `StatTile` never counts up. `destructive` buttons are filled red. `outline-none` next to `focus-visible:outline-2` hides the ring in Tailwind 4, so it was removed in `packages/ui`.

**Open.** Not seen in a browser, and `apps/web` not type-checked, by the worker. Saved pictures need new baselines. Five `apps/web` files still pair `outline-none` with `focus-visible:outline-2`. Totals do not show in the phone list. `SignedDocumentCard`, `Money` and the nav sections have no unit tests yet.

**Pilot (salary register, own payslip, candidate home).**

- Register: `RunOutputsNav inHeader` in the header's tab row, the run's facts on one line, `DataTable maxHeight="fill"` (down to the bottom of the window), a pinned "Run total" from `totals.byColumn`. By department is still a plain `<table>`: `DataTable` always draws its toolbar.
- Payslip: `SlipPage register="personal"` on the `me` route adds the summary above the paper and keeps it out of print. HR's route is as before.
- Candidate home: `CandidateHome` in `components/onboarding/candidate-entry.tsx`; the portal header takes the company's name from `loadOrgName` (the same row as the date).
- Sidebar: only the current page's section starts open, and the current link is scrolled into view. `border-control` outlines inputs, selects, checkboxes and radios.

- **`Table` parts** (`Table`, `TableHead`, `TableBody`, `TableFoot`, `TableRow`, `TableHeaderCell`, `TableCell`): the look of `DataTable` for static tables, matrices and grids of inputs. `Table` takes `label`, `maxHeight`, `pinFirstColumn`, `density`, `bordered`; its `className` goes to the scrolling box, everything else to the `<table>`.
- Cells: `align="right"` sets tabular figures, `header` makes a row header, `pinned={false}` is for the first cell of a second head row under a `rowSpan`. Text does not wrap unless the cell has `whitespace-normal`.
- **`DataTable toolbar={false}`** leaves the whole toolbar out (search, filters, views, density, columns, export); a node still adds controls to it, as before.

**Fix round (new props and tokens; every default is as before).**

- `Button variant="destructive-quiet"`; `Tabs variant="segmented"`; `EmptyState illustration={false}`; `DescriptionList columns={3}`.
- `register` on `CollectionPage`, `RecordPage`, `WizardPage`, `BoardPage`. `<body>` follows a mounted `Page` that has a `register`.
- `DataTable` column `meta.export: false` leaves the column out of the CSV. Focus never stays under the pinned columns.
- `Table`: a pinned `header` cell wraps at `min(40vw, 18rem)`; the box is a named Tab stop only while it overflows.
- `PageHeader`: the subtitle wraps in full; the title clamps to two lines in the operational register (`--sh-title-lines`, in place of `--sh-one-line`).
- Dark `accent-fill` is `#5e6b80`, hover `#69768c`.
