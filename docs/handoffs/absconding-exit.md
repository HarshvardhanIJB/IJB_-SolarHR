# Absent without notice (absconding exit): handoff

**What:** a case for a person who stops coming without resigning: `/staff/people/exits/absence[/id]`; notices to them on `/staff/me/exit`. Outcomes returned, resigned, abandoned, each approved by a second user.
**Data:** `absence_cases|notices|dispatches|deliveries|replies|pay_choices|events` (guards hand-written), `exit_cases.notice_unserved`, settlement reason `abandonment`, letter kind `termination`. Pack `absence_policy` (days, notices, reply days, and the lawyer's answers below, copied onto each case when it opens); a real site enters its own. Permissions `offboarding.absence.*`.
**Notices:** only registered post (number + receipt scan) and by hand (witness) count. E-mail is queued, not delivered (no provider) and starts no reply clock.
**Pay while open:** the pay run is blocked until HR asks, per month, "pay days worked" (absent days become loss of pay) or "leave out", and a second user approves; fixed once that month's run locks.
**Shared edits:** payroll `settlement.ts` (`paidByRuns`, reason, `recoverNoticeOnAbandonment`), settlements `facts|policy|payroll|settlements.ts`, payroll-run `checks|preview|gather.ts`. `gather.ts` drops loss of pay after the last day for absence exits only.

## What each outcome does to pay (invented; before PF, ESI, PT and tax)
Ravi earns ₹30,000, works 1–10 November 2026, then stops; 30 days' notice; only Sundays off. **Days worked** pays 13 days in November = ₹13,000 (10 worked + 3 Sundays after). **Leave out** pays ₹0 then.
- **Returned 1 December**, all 17 absent days loss of pay: days worked: nothing more. Left out: a later run pays ₹13,000. If HR then takes back the loss of pay on 5 days, they add ₹5,000 with December's pay.
- **Resigned**, on a letter HR cites, last day confirmed as 10 November (notice recovered): days worked: settlement takes ₹30,000 notice + ₹3,000 paid after his last day; he owes ₹33,000. Left out: settlement pays ₹10,000, takes ₹30,000; he owes ₹20,000. Both come to −₹20,000.
  Sent from his own sign-in on 16 November for 16 December instead, only days attended or on leave count as notice: if he never comes, the absent days are loss of pay and the ₹30,000 is recovered too. The count is fixed at approval (days then still to come count as served); a later difference is a warning on the settlement, and HR adds a recovery.
- **Abandoned:** the same as resigned by default. If the pack waives notice: days worked: he owes back ₹3,000; left out: he is paid ₹10,000. Both come to ₹10,000.

## Open
- **Older than this package (owner and CA):** an exit recorded after attendance closed, with loss of pay on later days, pays ₹0 for days worked. Fixed only for absence exits.
- HR cannot file within-rules leave for someone else; month close still needs loss of pay or leave on absent days; TDS taken in a paid month is netted, not re-filed.
- **Owner's lawyer**, default in brackets: (1) are written notices enough, or is a domestic enquiry needed? (2) gratuity on abandonment (paid); (3) settlement deadline (employer-ended, from approval); (4) may days worked be held or left out, and how long? (5) reply time (from posting); (6) notice on abandonment (as for resignation).
## Found, not mine
- Loan instalment missing from the supplementary one-off: `packages/modules/loans/src/payroll.ts:228` offers it to regular runs only, while the settlement preview of a left-out leaver (`packages/payroll/src/settlement/settlement.ts:372`, `whole`) takes it, so that run would differ. Seen by reading, not reproduced.
- ESI cover is judged on the month's prorated wage (`packages/payroll/src/wiring.ts:59`, `esi_coverage_wage`), so a part month can bring a ₹60,000 person under ESI: a settlement through 6 October deducts ₹71. Seen in a test's figures, not checked against the law.
