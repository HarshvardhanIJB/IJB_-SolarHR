# Exit recorded after the attendance closed: handoff

**Fault:** the close counts a person as employed to the end of the period, with loss of pay for the days they were absent. An exit recorded afterwards prorates the month to the last working day, and the loss of pay of the days after it was still taken off, so days worked could come to nothing. ₹30,000 a month, last day 10 November, loss of pay 11 to 30 November: paid ₹0, due ₹10,000. With loss of pay on 26 to 30 November alone: ₹5,000 paid, with no warning.
**Rule:** the days after the last working day, and the loss of pay the close record holds for them, are taken out when the record is read (`closedToLastDay`, `packages/modules/payroll-run/src/gather.ts`; the arithmetic in `pure/leaving.ts`). The last day is the end of the employment, the date the run prorates by, however the exit was raised. It replaces the absence case's own guard, which covered only exits that case raised. No migration; the close record is not changed.
**One rule for three readers:** the pay run, the final settlement (through `previewPersonPay`) and what an absence is owed (`owedOfCases`). Owed days now stop at the last working day.
**Corrections:** loss of pay given back after the close was never in the record's total, so it is not taken out a second time; the earlier guard would have cost the person that day.
**Whose pay changes:** only someone whose exit is recorded after the close, with loss of pay after their last day, in a run or settlement not yet locked. It can only go up.
**Tests:** `late-exit-lop.test.ts` (the ended record equals the one a close that knew the exit would have made; figures by hand) and `late-exit.int.test.ts` (a real close, exit, run, preview and owed month), both in `packages/modules/payroll-run/src`.

## Not covered
- A month already locked is not corrected: the leaver has no later run, a supplementary run leaves out whoever has a full row, and the settlement stops at `FINAL_MONTH_LOCKED`. HR adds what is due as a one-off.
- Where pay is prorated by working days, a late exit with days after the last one that are not loss of pay still counts those days as employed, and overpays. The demo policy prorates by calendar days.
- With an attendance cycle that is not the calendar month, owed days are the record's (26 August to 10 September: 16), not the pay month's (10).
- An absconding settlement of a month already locked (`asEndedOn`, `packages/modules/settlements/src/facts.ts`) nets corrections made after the close, the slip fixed here for the run. Read, not reproduced.
- The attendance muster and the statutory leave register still print the close record as it closed.
