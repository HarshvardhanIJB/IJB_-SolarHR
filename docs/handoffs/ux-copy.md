# ux-copy: wording fixes on top of claude/ux-fixes (uncommitted)

Wording pass: 49 message values in apps/web/messages/en. packages/ui en.json needed none.

Tests changed (dialog cancel button "Not yet" -> "Cancel"), not run:
- apps/web/e2e/payroll/keyboard.spec.ts (project payroll-keyboard)
- apps/web/e2e/payroll-outputs/keyboard.spec.ts (project payout-keyboard)

Deviations:
- payrollRun.holds.keep is "Cancel", not "Keep hold": the take-held-pay-out dialog shares the key, and "Keep hold" says the opposite there. A second key would fix it.
- auth revoke error gets no {device} and also covers "sign out others": "Could not sign out. Try again."
- Some confirm keys also label the row button that opens the dialog, so those buttons changed too.

Left alone (follow-ups): "letters" length limits in joining, onboarding, payrollRun and engagement errors; bare Publish/Close confirms;
"are removed" lines in timesheets and engagement dialogs (not "removed from").
Not checked: tsc, tests, browsers. Screenshot baselines of screens with these buttons may differ.

Second review (code; prettier and eslint only):
- go-live uploaders: new goLive.row.browseLabel, "Choose file: {step}". Combobox multi: chips and remove buttons now sit outside the trigger.
- ConfirmDialog: new `error` prop, announced as an alert; no caller passes it yet. Verify/approve text now says "shown on this screen".
- Variance: each row's refusal stays until retried. The buttons already block while a call is in flight, so a second tick cannot overtake the first.
Open: server-side version check on verify/approve; the portal's sign-out button is not wrapped in requestLeave.
No unit tests added for the combobox or dialog changes.

Settlements now confirm send, verify and approve (settlement-page.tsx, settlements.actions.confirm.*). No server change.
The dialog says the amount only once the person has opened the figures. Specs changed, not run:
settlements/flow.spec.ts and settlements/keyboard.spec.ts (after-exit's clicks are pay-run steps that already confirm).
