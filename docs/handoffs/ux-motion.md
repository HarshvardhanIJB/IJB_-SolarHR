# UX motion: one entrance per navigation

Branch `claude/design-motion` (from main ae993e69). Not committed or pushed yet.

## Why

Measured on the live demo in December 2026 (the figures are in `docs/DESIGN.md`, section 3, "Navigation rules"):
a first visit to a screen ran 2 to 3 view transitions of about 330 ms each, because the loading skeleton was
wrapped in the page-change transition (`PageSkeleton` used `Page`). A return visit ran one and was smooth.

## Changed

- `packages/ui/src/patterns/page.tsx`: new `PageFrame` (width and gutters, no motion); `Page` is now
  `PageTransition` around `PageFrame`.
- `packages/ui/src/patterns/layouts.tsx`: `PageSkeleton` uses `PageFrame`, so the skeleton has no
  entrance or exit of its own.
- `packages/ui/src/patterns/page-motion.test.tsx`: a page enters with the transition; a skeleton of every
  kind does not.
- `docs/DESIGN.md`: the findings, nine navigation rules, a measured-motion quality gate.

Checked: ui tests for the patterns (8 passed), ui type check, eslint and prettier on the three files.
Not checked: the effect on screen. It needs a deploy and the same measurement on the live site.

## Not done (follow-ups)

1. One `loading.tsx` (`apps/web/src/app/(staff)/loading.tsx`) serves every staff screen with the
   "collection" skeleton, so dashboards and records shift when their content arrives (up to 0.053 measured).
   Rule 4 wants a skeleton per page kind, or a route-level `loading.tsx` where the layout differs.
2. Rows still stagger in (up to 10, 20 ms apart) during the page entrance on the same navigation (rule 7).
3. Why a first load takes 0.5 to 1.4 s on the server, which is why the skeleton shows at all.
4. A script that measures navigation on a built app with motion on (scratchpad `profile-nav.cjs` was the
   start of one) so the DESIGN.md gate can be run, not just read.
