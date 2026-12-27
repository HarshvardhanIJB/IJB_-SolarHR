# Absent without notice (absconding exit): handoff

**What:** a case for a person who stops coming without resigning: `/staff/people/exits/absence[/id]`; notices to them on `/staff/me/exit`. Outcomes returned, resigned, abandoned, each approved by a second user.
**Data:** `absence_*` tables (guards hand-written), `exit_cases` and `settlements` notice columns, settlement reason `abandonment`. Pack `absence_policy` (days, notices, reply days, the lawyer's answers below), copied onto each case when it opens; a real site enters its own.
**Notices:** only registered post (number + receipt scan) and by hand (witness) count. E-mail is queued, not delivered (no provider) and starts no reply clock.
**Pay:** the run is blocked until "pay days worked" or "leave out" is approved per month; a case or choice changed after computing makes the run stale, and the lock asks again. **Owed** is a fact, not a choice (`owedOfCases`, `packages/modules/payroll-run/src/absence-checks.ts`): a month of the case that no locked run holds a full row for, unless calendar month and attendance period are all known absent; a day with no record makes it unknown. A month not yet run is owed too, so a settlement waits for it. Only a run of the month pays it; a supplementary run takes in everyone unpaid, so HR leaves the others out by hand. **A fix to the pay run itself:** two supplementary drafts holding one person could each be locked and pay the month twice (older than this package); the second lock is now refused (`paidElsewhere`, `packages/modules/payroll-run/src/compute.ts`). It is here because supplementary runs are the only way an owed month is paid.
**Unknown days:** a passed working day with no attendance record is neither absent nor attended; decisions wait for it. A half day attended counts as a whole day of notice. TDS taken in a paid month is netted, not re-filed; HR cannot file within-rules leave for someone else.

## What each outcome does to pay (invented; before PF, ESI, PT and tax)
Ravi earns ₹30,000, works 1–10 November 2026, then stops; 30 days' notice; only Sundays off. **Days worked** pays 13 days in November = ₹13,000 (10 worked + 3 Sundays after). **Leave out** pays ₹0 then.
- **Returned 1 December**, all 17 absent days loss of pay: days worked: nothing more. Left out: a supplementary run of November pays ₹13,000. If HR then takes back the loss of pay on 5 days, they add ₹5,000 with December's pay.
- **Resigned**, on a letter HR cites, last day 10 November (notice recovered): days worked: the settlement takes ₹30,000 notice + ₹3,000 paid after that day; he owes ₹33,000. Left out: it pays ₹10,000 and takes ₹30,000; he owes ₹20,000. Both come to −₹20,000.
  Sent from his own sign-in on 16 November for 16 December instead, only days attended or on leave are notice: never coming, he loses the pay and the ₹30,000 too. The settlement counts again the days that were to come at approval; its approver recovers or waives the extra.
- **Abandoned:** as resigned by default. If the pack waives notice: days worked: he owes back ₹3,000; left out: he is paid ₹10,000. Both come to ₹10,000.

## Known limits
- The stale check leaves the declared tax set-up (regime, claims, earlier employers) out for whoever cannot read the declaration: verifier, approver, and a sender without that reach. A change to it is caught at send only if the sender can read it. Older figures of such a person are refused once: send back, recompute.

## Open
- **Owner's lawyer** (default): (1) notices enough, or a domestic enquiry? (2) gratuity on abandonment (paid); (3) settlement deadline (employer-ended, from approval); (4) may worked days be held or left out, how long? (5) reply time (from posting); (6) notice on abandonment (as resignation).

## Found, not mine
- **On main (owner and CA):** an ordinary backdated exit raised instead of the case, after loss of pay was recorded, still pays ₹0 for days worked.
- Loan instalment missing from the supplementary one-off (`packages/modules/loans/src/payroll.ts:228`) though the preview takes it (`packages/payroll/src/settlement/settlement.ts`, `whole`). Read, not reproduced.
- ESI cover is judged on a part month's prorated wage (`packages/payroll/src/wiring.ts:59`); a settlement's pay group is the entity's first by code (`packages/modules/settlements/src/settlements.ts:331`). Not checked against the law.
