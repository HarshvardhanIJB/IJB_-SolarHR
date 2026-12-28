# Small product fixes 5: pay and access (needs the owner's word before it lands)

**Loan instalment in a supplementary run.** A person left out of a month's regular run and paid it by a supplementary run now has that month's instalment taken. Example, a loan of ₹18,000 in three of ₹6,000 from August, left out of August: before, August was paid with nothing taken and September took ₹12,000; now August takes ₹6,000 and September ₹6,000. People added to a supplementary run for a one-off payment only are not touched.

**Settlement pay group.** A settlement now uses the group whose run would pay the leaver that month, not the entity's first group by code. With one group per entity nothing changes. Where groups are split by grade or department, a leaver outside the first group could not be computed at all ("not employed in the period"), or, where groups overlap, was worked out on the other group's pay date and attendance rules. Settlements already opened keep the group they were opened with.

**Who is handed an offer's approval.** Before: anyone who may read an offer (its hiring manager, a payroll reader) was given the reference of its approval, and the screen was then told "not found" when it opened it. After: only someone who may open the request (its maker, its approvers, holders of approval read) is given it, for offers, withdrawals and extensions alike. Nobody gains or loses the right to open a request. Each version's row still carries its request id; no screen reads it.

**Giving oneself a training.** Before: a training manager could not give themself a training once an earlier round of it had been closed, even by the system (they left, no rule asked any more, two rounds folded). After: only a round a person took back blocks it, as before.

**A supplementary run pays only whom HR includes.** Before: it took in every member not yet paid for the month, including people left out on purpose, who had to be left out again by hand. After: it lists them as left out, each with why ("Left out of the regular run: …", or "Not in the regular run of this month"), and HR includes the ones to pay. Example, two people of ₹30,000 a month left out of August, one waiting for papers that have now arrived: before, the run paid both unless HR noticed; now it pays neither until HR includes the one, and lists the other again next time. Releasing held pay to someone listed as left out asks HR to include them first, which pays the month too, as before.

**Travel advance owed back.** Someone left out of the regular run and paid the month by a supplementary run now has the recovery taken there. Example, ₹5,000 to come back, left out of December: before, December was paid in full and January took the ₹5,000; now December takes it.

**Expense claims paid with salary.** The same: an approved claim is paid by the supplementary run that pays the month, not held for the next regular run. Example, a ₹850 cab claim of someone left out of September: before, it was paid with October's salary; now with September's.

**Leave encashment (left as it is).** Regular runs only, and on purpose: its own rule says someone left out "goes with a later one" (`leave-pay/src/source.ts`).
