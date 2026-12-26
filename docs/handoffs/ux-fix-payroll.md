# UX fixes: payroll and pay screens

**Behaviour changes (not just presentation; no calculation, service or permission changed)**
- New confirm step, with figures: send for checking, verify, approve, mark all as looked at, record run paid (bank page), release bank file.
- New confirm step: withdraw one-off, lift hold, take held pay out, switch off pay group, drop opening-pay file (both screens), discard structure draft, withdraw challan record, clear compliance owner.
- Unchanged: lock (still hold, now says if let go early), record payment (same dialog, now shows figures), single tick, challan confirm.
- Send/verify/approve dialogs close with a warning, doing nothing, if the run changes while open. "Record run paid" also waits for the bank files to load.
- Errors: stay inline on the run card, bank page, file card, variance row/list and in pay, send-back, bank, one-off, hold and challan dialogs; a toast only if that screen has closed.
- One-off amount shows an inline message when invalid.

**Status codes with `(staff)/loading.tsx`:** no route file changed here; none known. Not checked against that file (not on this branch).

**Saved pictures that may differ (not compared, not updated):** bank page (counts caption, which button is primary), variance tab, adjustments tab ("Pay in this run"), challan panel (buttons), statutory version and bank layout dialogs (checkboxes), payment dialog (figures); long variance and run-payslip lists (off-screen rows now skip rendering).

**Deferred:** unsaved-changes guard and shared section nav (need shared components); long tables unpaginated.
**Not run:** tsc, Vitest, browser tests. ESLint and Prettier pass. Specs updated: payroll flow/keyboard, payroll-outputs flow/keyboard, settlements after-exit.
