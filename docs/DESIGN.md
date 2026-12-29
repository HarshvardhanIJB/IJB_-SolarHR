# SolarHR — Design Language

The bar: calm, precise, fast. It should feel like a premium native app — generous space, quiet colour, depth through layers, motion that explains what just happened — while HR can still process fifty candidates before lunch. When beauty and function conflict, function wins and the design is reworked until both hold.

This is a direction in the spirit of the best consumer software, with its own identity. No third-party brand assets, icons or font files are copied.

Owner: WP-03 builds everything here into `packages/ui`. Every later sub-chat assembles screens from it and does not invent colours, spacing, layouts or animations.

## 1. Principles

1. **Content first.** Chrome recedes; people, numbers and decisions are the interface.
2. **One primary action per view.** Everything else is secondary or behind ⌘K.
3. **Motion has a job.** It shows where something came from, where it went, or that the system heard you. Never decoration that delays.
4. **Instant.** Optimistic updates, prefetch on hover, skeletons instead of spinners.
5. **Density on demand.** Comfortable by default; a compact toggle for tables.
6. **Keyboard complete.** Every action reachable without a mouse.
7. **Same quality in dark.** Dark theme is designed, not inverted.

## 2. Foundations

**Colour** (semantic tokens; components never use raw values)

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#FBFBFD` | `#000000` | App background |
| `surface` | `#FFFFFF` | `#1C1C1E` | Cards, sheets |
| `surface-2` | `#F5F5F7` | `#2C2C2E` | Insets, table headers |
| `border` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.10)` | Hairlines |
| `text` | `#1D1D1F` | `#F5F5F7` | Primary text |
| `text-2` | `#6E6E73` | `#A1A1A6` | Secondary text |
| `text-3` | `#86868B` | `#6E6E73` | Hints (placeholders use `text-2`) |
| `accent` | `#0071E3` | `#2997FF` | Links, focus, selection, primary action |
| `solar` | `#FF9F0A → #FF6A00` | same | Brand gradient: logo, hero moments, celebration only |
| `positive` / `warning` / `negative` | `#1E8E3E` / `#B25E00` / `#D70015` | `#30D158` / `#FFD60A` / `#FF453A` | Status, always with icon or label |

Rules: one accent per screen region; the solar gradient never carries text or status; contrast at least 4.5:1 for text.

**Type.** System font stack first (`-apple-system, BlinkMacSystemFont, "Segoe UI Variable", Inter, sans-serif`) so each platform renders its native face; Inter is self-hosted as the fallback. Tabular numerals for all money, dates and counts.

| Style | Size / line | Weight | Tracking |
|---|---|---|---|
| Display | 40 / 44 | 600 | −0.02em |
| Title 1 | 28 / 34 | 600 | −0.015em |
| Title 2 | 22 / 28 | 600 | −0.01em |
| Headline | 17 / 22 | 600 | −0.005em |
| Body | 15 / 22 | 400 | 0 |
| Callout | 13 / 18 | 400 | 0 |
| Caption | 12 / 16 | 500 | +0.01em |

**Space and shape.** 4-pt grid (4, 8, 12, 16, 24, 32, 48, 64). Radii: 8 controls, 12 cards, 16 sheets, 24 hero panels, full for pills and avatars. Content max width 1200; reading width 680.

**Depth.** Hairline border plus a soft two-layer shadow; three levels only (card, popover, modal). Sidebar, top bar and sheets use a translucent material (`backdrop-filter: blur(20px) saturate(180%)` over 72% surface) with a solid fallback.

**Icons.** One outline set at 1.5 px stroke (Lucide), 16 and 20 px. Avatars with initials on tinted backgrounds when no photo.

## 3. Motion

Built on the Motion library plus the View Transitions API. Only `transform` and `opacity` animate; layout shifts use Motion's layout animation.

| Preset | Spring | Use |
|---|---|---|
| `snappy` | stiffness 500, damping 38 | Buttons, toggles, hover, small pops |
| `smooth` | stiffness 300, damping 32 | Sheets, panels, cards, drag settle |
| `gentle` | stiffness 170, damping 26 | Page and shared-element transitions |

| Pattern | Behaviour |
|---|---|
| Page change | One entrance per navigation: cross-fade with 8 px rise, about 250 ms, played once when the real content arrives; sidebar and top bar stay still (see "Navigation rules") |
| List → detail | The row's avatar and name travel into the detail header (shared element) |
| Inspector / sheet | Slides from the right with the page dimming 8%; swipe or Esc to dismiss |
| Modal | Scales from 0.96 with fade; background blurs |
| List load | Rows stagger in 20 ms apart, capped at 10 rows |
| Drag (pipeline, org chart) | Card lifts with shadow and 2° tilt; others make room with spring; drop settles |
| Numbers | Totals count to their value over 400 ms when they change |
| Success | Check mark draws; the solar gradient is allowed for one beat on big moments (offer accepted, payroll locked) |
| Press | Scale to 0.97 while held |
| Skeleton | Placeholders that match the page they stand in for, with a slow shimmer. They appear without an entrance animation and leave without a second one |

Budget: nothing over 500 ms; nothing blocks input; `prefers-reduced-motion` swaps movement for a 150 ms fade; every transition must hold 60 fps on a mid-range laptop.

### Navigation rules

Measured on the live demo (December 2026): every screen change ran a view transition of about 330 ms, during which clicks are ignored. On a first visit, when the skeleton showed for 0.5 to 1.4 s, a click ran two or three of them in a row (the old page leaving, the skeleton entering, the real page entering again), with layout shift up to 0.053 where the skeleton's shape differed from the page. A return visit ran one transition with no skeleton and no shift, and felt smooth. Tabs, menus, rows and sheets inside pages stayed within 150 to 290 ms. So the rules below are about navigation:

1. **One entrance per navigation.** A page's enter animation plays once, when its real content arrives. A loading skeleton never plays an entrance of its own and never plays an exit before the content replaces it; the swap is a straight replacement in place.
2. **Fade overlapping layers as one group.** Old page, skeleton and new page never fade as separate stacked layers.
3. **Never block input for longer than the motion needs.** A page transition is at most 250 ms with no more than 40 ms delay, and a transition that has been queued behind another is dropped, not played. A navigation that is waiting for data shows its skeleton at once and does not start a transition for it.
4. **Skeletons match the page.** Each page kind has a skeleton with the same header height, gutters and row or tile count as the page it stands in for, so the swap shifts nothing. A route whose real layout differs from its kind's skeleton gets its own `loading.tsx`.
5. **Animate only `transform` and `opacity`** (and `filter` at small radii). Never animate size, margin, position offsets, `grid-template-columns` or colour variables in a list, and never `transition: all`; name the properties.
6. **Show a loading state only when the wait needs one.** Under about 100 ms nothing is shown; once a skeleton is shown it stays for at least 400 ms, so it does not flicker.
7. **Stagger is for the first paint only.** Rows stagger in when a list first appears, not on a filter, sort or tab change, and never together with a page entrance on the same navigation: one of the two.
8. **Reduced motion keeps a 150 ms fade and nothing that moves.** The same rules hold in that mode.
9. **Frame budget.** A frame over 50 ms during a navigation is a fault. The target is 60 fps; there is no 24 fps floor.

## 4. App shell

- **Sidebar** (translucent, collapsible to icons): Home, Hiring, People, Organisation, Time, Payroll, Expenses, Performance, Reports, Settings. Shows only what the role can use.
- **Top bar**: page title that shrinks on scroll, search field that opens ⌘K, notifications, profile.
- **Command palette (⌘K)**: go anywhere, find any person or candidate, run actions ("approve leave", "new requisition", "run payroll").
- **Inspector**: right-hand panel for the selected record so lists stay in context.
- **Phone**: sidebar becomes a bottom tab bar; inspector becomes a full-height sheet; swipe actions on rows.
- **Areas**: `hr` (full app), `me` (employee), `candidate` (portal), `careers` (public). Same tokens, lighter chrome for the last two.

## 5. Page patterns (the only layouts sub-chats use)

| Pattern | Used for | Key behaviour |
|---|---|---|
| Collection | People, candidates, requests | Table or cards, saved views, filter chips, bulk bar rising from the bottom |
| Record | Employee, candidate, position | Large header, segmented tabs, timeline on the right |
| Board | Hiring pipeline, tasks, cases | Columns with counts, spring drag, quick-add |
| Canvas | Org chart | Pan and zoom, minimap, search-to-focus |
| Wizard | Offer, payroll run, candidate portal, onboarding | Stepper, one decision per step, live summary alongside |
| Calendar | Leave, attendance, interviews | Month/week, drag to create |
| Dashboard | Home, reports | Tile grid, each tile opens its report |
| Form | Settings, requests | Sectioned, inline validation, autosave with "Saved" tick |
| Empty / first-run | Every collection | Illustration, one sentence, one action |

## 6. Signature screens

These set the standard; WP-03 delivers them as static showcases with real hierarchy-shaped sample data.

1. **Org chart.** Departments as soft-tinted clusters; each seat a card with photo, name, title, grade pill. Vacant seats are dashed outlines with a quiet pulse and a "Hire" button. Zoom out and cards condense to dots with headcounts.
2. **Hiring pipeline.** Board per opening; cards show match score, experience and last activity. Dropping a card on Offer opens the offer wizard from that card.
3. **Candidate record.** Resume on the left, scorecards and timeline on the right, decision bar pinned at the bottom.
4. **Offer wizard.** Grade selector, sliders and fields for components, with CTC, in-hand pay and employer cost recalculating live beside a real-time letter preview.
5. **Candidate portal.** One step per screen, large type, progress ring, friendly document capture with instant per-item status. Offer acceptance ends on a celebratory moment.
6. **Verification desk.** Document image beside entered data, field-by-field accept or reject, keyboard driven (A / R / next).
7. **Payroll run.** Five-stage stepper; totals count up; variance shown as a ranked list of changes with reasons; lock is a deliberate hold-to-confirm.
8. **Payslip.** Clean, print-perfect; earnings and deductions as two columns, net pay as the hero number.
9. **Home.** Greeting, punch control, what needs you today, team presence, upcoming joiners and holidays.
10. **Expense capture.** Camera → extracted fields animate into the form → confirm.

## 7. Component inventory

Button, icon button, segmented control, input, select, combobox, date and range picker, money input, toggle, checkbox, radio, slider, chip, tag, avatar and avatar stack, badge, tooltip, popover, menu, dialog, sheet, toast, banner, tabs, stepper, progress ring, skeleton, empty state, data table, card, stat tile, timeline, approval trail, file uploader with camera, document viewer, kanban, org-chart node, calendar, charts (line, bar, donut, funnel) following the same tokens, command palette, PDF frame.

Each component: all states (hover, focus, active, disabled, loading, error), light and dark, keyboard and screen-reader behaviour, and a showcase entry.

## 8. Quality gates

- Performance score 90+ on the main screens; layout shift under 0.05; interaction latency under 100 ms.
- Motion measured, not assumed: the "Navigation rules" in section 3 are checked on a built app with motion on (not reduced), on a first visit and a return visit, on a CPU slowed 4 times, over at least ten screens. The check counts view transitions per click (one), layout shift per click, frames over 50 ms and the time a skeleton shows. The browser specs run with reduced motion, so they cannot see these.
- Accessibility AA; visible focus ring using `accent`; full keyboard paths tested.
- Works from 360 px to ultrawide; print styles for letters, payslips, vouchers.
- Visual regression screenshots for the showcase and signature screens in both themes.
- Phase-end design review by the orchestrator against this document.

## 9. Not allowed

Raw colours or ad-hoc durations in feature code · spinners where a skeleton fits · animation that delays an action · a skeleton with its own entrance and exit animation · two page entrances for one navigation · more than one accent-filled button in a view · modal on top of modal · hover-only actions · text over the brand gradient · copied brand assets or bundled proprietary fonts.
