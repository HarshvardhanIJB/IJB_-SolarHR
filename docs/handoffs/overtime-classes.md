# Overtime classes, part A

**Before landing:** the migration is placeholder 0066; 0065 (absconding) is not on this branch. Whichever of the two lands second regenerates its migration, so the journal's order and `when` are right (re-append the hand-written guards).

Branch `claude/overtime-classes`. Replaces the company-wide switch (held).

- **Class per person:** eligible or exempt, from an attendance period, approved by a second user. A company default for joiners applies from the day it is approved; with none, and for people with no class, nothing changes.
- **Approval before extra work** (asked only by people with a class): overtime starts when the rostered shift ends; off-day duty at the day's first check-in. A yes after that also needs HR, and a late request counts only on two different people. What was found at the decision is stored and never worked out again. A waiting request blocks the month's close; HR (`attendance.duty.close`) can close a sent-back one as turned down, with a reason. Approved work that gave nothing is listed with why; a missing comp off claim blocks the close.
- **Exempt:** no overtime, no holiday pay; comp off only on approved off-day duty. A settlement never pays comp off earned on a day the person was exempt; comp off with no day worked behind it (brought in, or added by HR) goes by the class on the last working day.
- **Lists:** unapproved work on the Extra work page; exempt people at or under the supervisory wage under People (pay read plus class proposal). The wage is the Codes' `code_wages` of the person's pay on a full sample month: their statutory settings change deductions, not wage categories.
- **Rules:** `worker_protection` pack (₹18,000; following two months), not verified.
- **Known limits:** an offline check-in that syncs after a same-day approval does not make it late. The request screen has no resubmit button. Extra hours before a shift fall under the same approval. The overdue comp off reminder reads two years back; older uncredited claims are not reminded.
- **Not yet:** part B (statutory hours, limits, rest day, register). **The demo goes with part B:** it needs classes, comp off earned, used and lapsed, and the holiday-work policy put right.
