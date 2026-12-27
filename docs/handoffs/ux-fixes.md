# ux-fixes: combined UI/UX fixes (claude/ux-fixes)

Five area branches (shared UI, home and sign-in, payroll and pay, time/expenses/performance, hiring/people/org) merged, plus main. Per-area notes: `ux-fix-*.md` here. Nothing server-side changed.

Checked locally (laptop awake, 2 workers, `--ignore-snapshots`): `@solarhr/ui` tsc + 105 tests; web tsc; web unit tests 62 files / 769; `showcase/a11y` 62; org chain through `org-keyboard` 62 (skip link works); people 87 (directory-cards expects a link); attendance screens 62; offboarding chain through `off-aside` 52. Not run: database tests, any other browser group, all pictures.

Decisions for the owner:
- Rejecting an exit ("Do not approve") now needs a comment: the button stays disabled until one is typed. The rule is in the screen only: the server still accepts a reject without a comment (send-back already requires one); a server-side refusal with tests is a follow-up for the offboarding module.
- Row links no longer prefetch (see `ux-fix-hiring.md`). Search text about people stays out of URLs; other filters are in the URL.
- Settlement send, verify and approve, and the pay-run money steps, now ask for confirmation.
- Sizes written in rem follow the 15 px root font: `min-h-6` is 22.5 px, so calendar entries use `min-h-[24px] min-w-[24px]`; "44 px" targets written as `min-h-11` are about 41 px.

Pictures to regenerate with the owner (23 tests differ; from local runs, not updated):
- org `positions-inspector` light, dark (2)
- people `directory-inspector` light, dark; `record-edit-personal-select-open` light, dark at 1440 and at phone width; phone `record-reveal` light (7)
- attendance `my-attendance-day`, `team-day`, `settings`, each light and dark, desktop and phone (12)
- offboarding `one exit` light, dark (2)
Some may come from main's attendance changes, not from this branch.

Left open: unsaved-changes guard exists in `packages/ui` but no screen uses it yet; table rows as links need a `DataTable` `rowHref`; the portal's sign-out skips the guard; a server-side version check on verify/approve; the org skip-link cause was not found by reading (the shell now resets the Tab start on every palette, shortcut or shell-link page change, and the spec passes).

Harness: the `real` browser group runs on `next dev`, so the first arrival at /staff after a sign-in compiles the whole staff layout and can exceed the default 15 s on a loaded runner (one `goals real` failure on be4a8e10 read like that). `e2e/auth/flows.ts` now gives the three first-navigation URL checks 90 s (assertions unchanged, nothing else loosened). The group stays exposed to cold compiles as the app grows: a point for the CI session's built-app work.
