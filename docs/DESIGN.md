# SolarHR — Design Language

Direction: **Drawing office** (locked 29 December 2026). The product should read like a good engineering drawing: cool paper, graphite ink, hairlines, numbers that line up, and one signal colour. Calm, precise, fast. HR must be able to scan a thousand rows before lunch; a candidate must trust the company on a phone in a minute. When beauty and function conflict, function wins and the design is reworked until both hold.

It has its own identity. No third-party brand assets, icons or proprietary font files are copied.

Owner: `packages/ui` holds everything here. Screens are assembled from it and do not invent colours, spacing, layouts or animations.

## 1. Principles

1. **Content first.** Chrome is one 56 px band; people, numbers and decisions are the interface.
2. **One primary action per view.** Everything else is secondary or behind ⌘K.
3. **One signal colour.** Amber means "look here": active, needs you, warning. Red is only for errors and destructive actions. Everything else is ink and grey.
4. **Colour marks the exception.** A state that is normal (active, paid, complete) is plain text. Only states that need someone get a fill.
5. **Numbers line up.** Money, dates and counts are right-aligned tabular figures, in one format per view.
6. **Flat.** Surfaces are separated by hairlines. Only things that float have a shadow.
7. **Instant.** Optimistic updates, prefetch on hover, shape-matched skeletons instead of spinners.
8. **Keyboard complete.** Every action reachable without a mouse; focus is always visible.
9. **Same quality in dark.** Dark theme is designed, not inverted.

## 2. Two registers, one identity

| | Operational | Personal |
|---|---|---|
| Where | `hr`, payroll, finance, approvals, settings: the staff shell at 768 px and wider | `me` pages, `candidate`, `careers`, sign-in; every shell below 768 px |
| Job | Scan, compare, decide, many rows | One task, reassurance, phone first |
| Base text | 14 / 20; tables 13 / 18 | 16 / 24 |
| Row and control height | 32 px controls and compact rows, 40 px comfortable rows | 44 px targets minimum |
| Page title | 20 px in the 56 px header band | 24 to 32 px with room around it |
| Width | Content 1200; tables may run full width | Reading 680 |
| Spacing between sections | 24 | 32 to 48 |

The register is set by the shell (`data-register` on its root) and can be set on a page's root for `me` pages. Tokens, components and names are the same in both; only the scale changes. Until each `me` screen has been checked at 360 px, the staff shell on phones keeps 15 px body text.

## 3. Foundations

**Colour** (semantic tokens; components never use raw values)

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` (canvas) | `#F6F7F9` | `#0D1117` | App background |
| `surface` | `#FFFFFF` | `#151B23` | Tables, cards, sheets |
| `surface-2` (inset) | `#F0F2F5` | `#1C232D` | Table headers, insets, quiet fills |
| `surface-3` | `#E6E9EE` | `#262F3B` | Pressed, tracks |
| `border` (hairline) | `rgba(20,26,34,.10)` | `rgba(255,255,255,.10)` | Every divider and outline |
| `border-strong` | `rgba(20,26,34,.22)` | `rgba(255,255,255,.20)` | Emphasis, hover outlines |
| `border-control` | `#858D9B` | `#5F6976` | Resting outline of inputs, selects, checkboxes, radios: the faintest neutral at 3.1:1 or more on `surface` and `bg` |
| `text` | `#141A22` | `#E8ECF1` | Primary text |
| `text-2` | `#56606E` | `#A3ADBA` | Secondary text |
| `text-3` | `#6B7482` | `#7C8796` | Hints on `surface` only |
| `primary-fill` / `on-primary` | `#141A22` / `#FFFFFF` | `#E8ECF1` / `#141A22` | The primary button, checked controls |
| `signal` / `on-signal` | `#F5A300` / `#141A22` | `#FFB625` / `#141A22` | Active marker, progress, "needs you" counts. Never under white text |
| `accent` | `#8F5200` | `#FFB625` | Links and selected text (amber ink, 6.2:1 on white) |
| `focus` | `#141A22` | `#FFB625` | Focus ring, 2 px with 2 px offset |
| `positive` | `#1A7F46` | `#3DD68C` | Done, approved; text and icon only by default |
| `warning` | `#8F5200` on wash `#FDEED1` | `#FFB625` on wash `#3F3723` | Needs attention; shares the signal hue by design |
| `negative` / `negative-fill` | `#C4281C` | `#FF6B5E` / `#C4281C` | Errors, rejected, destructive |
| `solar` | `#FF9F0A → #FF6A00` | same | Logo only |

Rules: amber is the only chromatic colour a normal screen shows; a screen with no pending work shows none. White text never sits on amber. On a tinted surface, secondary text uses that tint's ink (`tint-N-ink`), never `text-2`. Text contrast is at least 4.5:1; control outlines and the focus ring at least 3:1. Chart series and the eight identity tints keep their own validated values and never carry status.

Compatibility: `accent-fill` and `on-accent` stay as tokens (graphite with white text in light, slate `#5E6B80` with white text in dark) so existing screens keep working; new work uses `primary-fill` and `on-primary`.

**Type.** IBM Plex Sans (variable, self-hosted, OFL) for everything on screen; IBM Plex Mono only for identifiers where each character matters (employee codes, UAN, masked PAN, bank references). Money is never monospace: it uses Plex Sans tabular figures (`num`). Checked on 29 December 2026: `₹` is Plex's own glyph at 400, 500 and 600, and every digit is 0.6 em wide at each weight. Weights: 400 text, 500 labels and column heads, 600 titles and totals. Paper (payslips, registers, letters, PDF previews) keeps its own face and is not part of this system.

| Style | Operational | Personal | Weight |
|---|---|---|---|
| Hero (net pay, one per screen) | 32 / 38 | 40 / 44 | 600 |
| Display | 24 / 30 | 32 / 38 | 600 |
| Title 1 (page title) | 20 / 26 | 24 / 30 | 600 |
| Title 2 (section) | 16 / 22 | 20 / 26 | 600 |
| Headline (card and row title) | 14 / 20 | 17 / 22 | 600 |
| Body | 14 / 20 | 16 / 24 | 400 |
| Callout (table cells, meta) | 13 / 18 | 14 / 20 | 400 |
| Caption (column heads, pills) | 12 / 16 | 13 / 18 | 500 |

Sentence case everywhere. No all-caps labels, no label above a heading, no letter-spaced text.

**Space and shape.** 4-pt grid (4, 8, 12, 16, 24, 32, 48, 64). Radii: 6 controls, 8 cards and tables, 12 sheets and dialogs, 16 portal hero panels, full for pills that are counts and for avatars. Status pills use the control radius scaled down (4). Page gutters 24 (16 on phones).

**Depth.** Canvas, surface, inset: three flat steps divided by hairlines. `shadow-card` is none. Shadows exist only on popovers, drawers, dialogs and a card being dragged, with an offset and a soft blur. No translucent or blurred surfaces: sidebar, top bar and sheets are opaque.

**Icons.** One outline set at 1.5 px stroke (Lucide), 16 and 20 px. Avatars are initials on an identity tint when there is no photo.

## 4. Motion

Built on the Motion library plus the View Transitions API. Only `transform` and `opacity` animate.

| Preset | Spring | Use |
|---|---|---|
| `snappy` | stiffness 500, damping 38 | Buttons, toggles, hover |
| `smooth` | stiffness 300, damping 32 | Drawers, panels, drag settle |
| `gentle` | stiffness 170, damping 26 | Page and shared-element transitions |

Motion answers an action: a drawer slides from the right with the page dimming 8%, a dialog scales from 0.96, a dragged card lifts, a press scales to 0.97, a skeleton shimmers slowly. Rows and lists appear at once: no stagger, no fade-in (it delays reading and makes contrast checks measure half-drawn text). Money does not count up in operational screens. One authored moment is allowed per flow (offer accepted, payroll locked). Budget: nothing over 300 ms in operational screens, 500 ms elsewhere; nothing blocks input; `prefers-reduced-motion` swaps movement for a 150 ms fade.

**Navigation.** Measured on the live demo (December 2026), before the skeleton fix: every screen change ran a view transition of about 330 ms, during which clicks are ignored; on a first visit, with the skeleton showing 0.5 to 1.4 s, one click ran two or three of them (old page leaving, skeleton entering, real page entering again) and shifted the layout by up to 0.053. A return visit ran one and felt smooth. Tabs, menus, rows and sheets inside pages stayed within 150 to 290 ms. So:

1. **One entrance per navigation**, played when the real content arrives. A loading skeleton has no entrance or exit of its own; it is swapped for the page in place (`PageFrame`, not `Page`).
2. Overlapping layers (old page, skeleton, new page) fade as one group, never as stacked separate fades.
3. A page transition is at most 250 ms with no more than 40 ms delay. A navigation that is waiting for data shows its skeleton at once and starts no transition for it.
4. Show a loading state only when the wait needs one (nothing under about 100 ms); once shown, a skeleton stays at least 400 ms so it does not flicker.
5. Animate only `transform` and `opacity` (`filter` at small radii); name the properties, never `transition: all`.
6. A frame over 50 ms during a navigation is a fault. The target is 60 fps; there is no 24 fps floor.

## 5. App shell

- **Sidebar** (opaque, 248 px, collapsible to icons): sections are groups that open and close. Only the section holding the current page is open; the rest start closed and remember what the person opened or closed. The active link is always in view. A closed section shows the sum of its counts. Rows are 30 px, 13 px text. Shows only what the role can use.
- **Top bar** (56 px, opaque): the page's title once the header has scrolled away, the search field that opens ⌘K, notifications, profile.
- **Page header**: one band, 56 px in operational screens when the subtitle is one short line: breadcrumb or back link, title (Title 1), a subtitle, actions on the right. Aim for one line; a longer subtitle wraps in full at the reading width and is never clipped. The title may clamp to two lines, with its full text in a `title` attribute. At most one row of tabs beneath it. Further levels belong in the sidebar or the breadcrumb, never in a second or third tab row.
- **Command palette (⌘K)**: go anywhere, find any person or candidate, run actions.
- **Drawer**: the right-hand sheet for looking at and deciding on a record so the list stays in view.
- **Phone**: a bottom tab bar of Home, the three things this role does most, and More. People with a team: Approvals, Team today, Attendance. Everyone else: Attendance, Leave, Payslips. "More" is an opaque full-height sheet, grouped by the sidebar's sections, with a search field at the top.
- **Areas**: `hr` (operational), `me` (personal), `candidate` and `careers` (personal, lighter chrome, the company's own name in the header).

## 6. Page patterns (the only layouts screens use)

| Pattern | Used for | Key behaviour |
|---|---|---|
| Collection | People, runs, requests, registers | A table, not cards. Filters in one row above it. Bulk bar rising from the bottom |
| Record | Employee, candidate, position | Compact header, one tab row, label and value pairs in two or three columns |
| Board | Hiring pipeline, tasks, cases | Columns with counts, drag, quick-add |
| Canvas | Org chart | Pan and zoom, minimap, search-to-focus; the canvas takes the screen |
| Wizard | Offer, payroll run, candidate portal, onboarding | Stepper, one decision per step, live summary alongside |
| Calendar | Leave, attendance, interviews | Month and week, drag to create |
| Dashboard | Home, reports | What needs you first; figures as a line of text or a table, not a wall of tiles |
| Form | Settings, requests | Sectioned by hairlines, labels above, one column up to 560 px, inline validation, autosave with a "Saved" tick |
| Empty / first-run | Every collection | One sentence and one action. An illustration only in the personal register |

## 7. Component rules

**Data table**

- Row height 40 px comfortable, 32 px compact; the person's choice is remembered. Header row 32 px, Caption style on `surface-2`.
- The header stays in view while the table scrolls, in both directions. The first column (and the selection column) stays pinned when the table is wider than its box, with a hairline on its right edge once the table has moved.
- Numbers, money and dates are right-aligned tabular figures; their column heads are right-aligned too. Text is left-aligned. Nothing is centred.
- A totals row, when the view has one, is pinned at the bottom in weight 600.
- The selected or focused row has a neutral tint and an amber marker in the pinned column.
- On phones a table becomes a list of rows that keep the one figure that matters (net pay on a register), right-aligned.
- Hand-built `<table>` elements are not allowed in screens: use the shared table.

**Money**

- Always through the shared formatter: `₹` and Indian grouping (`₹1,24,500`).
- One format per view. If any amount in a column, a row of figures or a tile group can carry paise, every amount in that group shows two decimals. Whole rupees alone are shown only where every value is whole by rule.
- The screen never rounds: it shows what the server sent.
- Negative amounts use a minus sign, never red alone or brackets.

**Status**

- Quiet by default: neutral and positive states are text with a small icon, no fill.
- Attention states (warning, negative, waiting on you) get a wash and ink of their tone. Never colour alone: always an icon or a word.
- The maker-checker trail (prepared, verified, approved, by whom, when) is shown as a trail, not as pills.

**Drawers and dialogs**

- A drawer for anything the person reads, compares or decides while the list stays behind: 400, 480, 640 or 800 px wide; full height on phones.
- A dialog only to confirm, or for at most two fields. Never a dialog on a dialog.

**Empty, loading and errors**

- Skeletons match the final layout's row heights so nothing shifts when data arrives.
- An empty state is one sentence and one action.
- An error says what happened and what to do next, in the product's voice. Never a raw message from the server.

**Signed documents**

- One card per document with three visible steps: download, sign by hand, upload a photo or scan. Each step shows its own state (to do, done, sent back with the reason). No e-signature.

## 8. Signature screens

1. **Salary register.** Compact header, one tab row, the table fills the screen: pinned name, header in view, aligned `₹` with two decimals, totals pinned at the bottom.
2. **Pay runs.** One table: month, pay group, type, state, people, net pay. The run page shows its figures as one line and its stages as a trail.
3. **Approvals.** A table with what, who asked, since when and the amount; the row opens a drawer with the decision at the bottom.
4. **Org chart.** The canvas takes the screen; department clusters use identity tints with ink captions.
5. **Employee record.** Dense label and value pairs, one tab row, history on the right.
6. **Hiring pipeline.** Board per opening; dropping a card on Offer opens the offer wizard.
7. **Home.** What needs you today first, then punch, leave and pay. On a phone the punch button comes first and never moves after the page has painted; anything that loads late sits below it.
8. **Payslip (phone).** Net pay as the hero figure, earnings and deductions as two short lists, then the paper copy to download.
9. **Candidate portal.** The company's name, the joining date, one progress measure, the next step as the one button, documents as signed-document cards.
10. **Careers.** Who the company is and what it builds before the list of roles.

## 9. Component inventory

Button, icon button, segmented control, input, select, combobox, date and range picker, money input, toggle, checkbox, radio, slider, chip, tag, avatar and avatar stack, badge, tooltip, popover, menu, dialog, sheet (drawer), toast, banner, tabs, stepper, progress, skeleton, empty state, data table, card, stat tile, timeline, approval trail, file uploader with camera, signed-document card, document viewer, kanban, org-chart node, calendar, charts following the same tokens, command palette, PDF frame.

Each component: all states (hover, focus, active, disabled, loading, error), light and dark, keyboard and screen-reader behaviour, and a showcase entry. Component names and props are stable: changes add optional props.

## 10. Quality gates

- Accessibility AA: text contrast, labelled controls, a visible focus ring on every control, primary actions reachable by Tab in a sensible order.
- No sideways scrolling of the page from 360 px to ultrawide; nothing sticks out of its box.
- Layout shift under 0.05; interaction latency under 100 ms.
- Motion is measured, not assumed: the Navigation rules in section 4 are checked on a built app with motion on (not reduced), on a first and a return visit, with the CPU slowed 4 times, over at least ten screens: view transitions per click (one), layout shift per click, frames over 50 ms, time a skeleton shows. The browser specs run with reduced motion and cannot see these.
- Light and dark both looked at for every changed screen, at 1440×900 and 375×800.
- Print styles for letters, payslips and vouchers are unchanged by screen work.
- A design review by someone who did not write the change, against this document.

## 11. Not allowed

Raw colours or ad-hoc durations in screens · a skeleton with its own entrance or exit animation · two page entrances for one navigation · white text on amber · amber as decoration · a fill on a normal state · a card inside a card · a shadow on anything that does not float · translucent or blurred surfaces · a grid of identical figure tiles at the top of a page · more than one tab row · a hand-built table · mixed money formats in one view · rounding money on the screen · monospace for money or for looks · all-caps or letter-spaced labels · a label above a heading · spinners where a skeleton fits · rows that fade in · a dialog for a task that needs comparing · hover-only actions · copied brand assets or bundled proprietary fonts.
