# Exit recorded after the attendance closed: handoff

**Fault:** the close counts a person as employed to the end of the period, with loss of pay for the days they were absent. An exit recorded afterwards prorates the month to the last working day, and the loss of pay of the days after it was still taken off, so days worked could come to nothing. ₹30,000 a month, last day 10 November, loss of pay 11 to 30 November: paid ₹0, due ₹10,000. With loss of pay on 26 to 30 November alone: ₹5,000 paid, with no warning.
**Rule:** the days after the last working day, and the loss of pay the close record holds for them, are taken out when the record is read (`closedToLastDay`, `packages/modules/payroll-run/src/gather.ts`; the arithmetic in `pure/leaving.ts`). The last day is the end of the employment, the date the run prorates by, however the exit was raised. Someone rehired in the month, or holding two jobs, is read by the job being paid. It replaces the absence case's own guard, which covered only exits that case raised. No migration; the close record is not changed.
**One rule for three readers:** the pay run, the final settlement (through `previewPersonPay`) and what an absence is owed (`owedOfCases`). Owed days now stop at the last working day.
**Corrections:** loss of pay given back after the close was never in the record's total, so it is not taken out a second time; the earlier guard would have cost the person that day.
**Whose pay changes:** only someone whose exit is recorded after the close, with loss of pay after their last day, in a run or settlement not yet locked. It can only go up.
**If the last day is withdrawn or corrected:** a run not yet locked shows as out of date and, computed again, follows the new date.
**Tests:** `late-exit-lop.test.ts` (the ended record equals the one a close that knew the exit would have made; figures by hand) and `late-exit.int.test.ts` (a real close, exit, run and preview; the date withdrawn and corrected; people who stay or leave later; the owed list beside the run; the supplementary run), both in `packages/modules/payroll-run/src`.

## For the owner: a month already locked
The fix does not reopen a locked month. If someone was already underpaid this way, nothing pays them by itself: they have no later pay run, and the final settlement stops because their last month is locked. HR pays it with a supplementary run of that month: add the person for one-off payments, enter the amount due (₹10,000 in the example), have someone else approve it, and take the run through as usual. HR works the amount out; the system does not suggest it. The entry to choose is "Salary for days worked", which every site now has: it shows by that name on the payslip, is taxed, and counts in the wages for PF and ESI as salary does. On the ₹10,000 that is ₹1,200 of provident fund.

## For the CA (older than this change; nothing here alters them)
Each on ₹10,000 of salary for days worked, paid by a supplementary run.
1. **ESI, the person's own share.** No one-off row takes it. A row with no paid day reads as a daily wage of nil, so the exemption for the lowest paid applies: the employer's ₹325 is charged and the person's ₹75 is not deducted. Should it be?
2. **Professional tax.** The demo policy leaves it out of supplementary one-offs, on the footing that the month's own run took it. A month that paid nothing took none, so the ₹175 Maharashtra takes from a man paid ₹10,000 in a month (a woman pays none) is taken nowhere. Should the supplementary run take it then?
3. **Statutory bonus.** The year's bonus wages count each month's own row, so this ₹10,000 is left out of them. At the 8.33 % minimum that is ₹833 of bonus, for someone the bonus covers. Should it count?

## Not covered
- Where pay is prorated by working days, a late exit with days after the last one that are not loss of pay still counts those days as employed, and overpays. The demo policy prorates by calendar days.
- With an attendance cycle that is not the calendar month, owed days are the attendance period's (26 August to 10 September: 16) and the payslip's are the pay month's (10). The run's check, the case and the settlement now name the dates they count over.
- No amount is suggested beside the entry. The run's own calculation could give it (the month worked again, less what the locked row paid), but it needs a new read of someone's pay, its permission and a change to the entry form.
- Read, not reproduced, and not changed here:
  - An absconding settlement of a month already locked (`asEndedOn`, `packages/modules/settlements/src/facts.ts`) nets corrections made after the close, the slip fixed here for the run. It also takes the later loss of pay out a second time where the locked run was computed with the exit already recorded, so a day of loss of pay before the last day could be paid.
  - A pro-rata benefit premium (`packages/modules/benefits/src/payroll.ts`, `monthTimes`) reads the close record as it closed, so a late leaver's share still counts the days after the last one.
  - Someone rehired inside one month has one row in the month's run, for the earlier job.
- The attendance muster and the statutory leave register still print the close record as it closed.
