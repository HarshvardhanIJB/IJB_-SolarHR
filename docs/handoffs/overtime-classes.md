# Overtime classes, part A

Branch `claude/overtime-classes`. Replaces the company-wide switch (held).

- **Class per person:** eligible or exempt, from an attendance period, with a reason, approved by a second user. A company default for joiners applies from the day it is approved; while none is chosen, and for people with no class, nothing changes. A mid-period joiner is classed as of joining.
- **Approval before extra work:** overtime starts when the rostered shift ends; off-day duty at the day's first check-in. A yes after that also needs HR. Overtime counts up to the approved minutes. A late yes recomputes the day and the period's overtime; a closed month refuses it.
- **Exempt:** no overtime, no holiday pay; comp off only on approved off-day duty. A settlement never pays comp off earned on a day the person was exempt.
- **Lists:** unapproved work on the Extra work page; exempt people at or under the supervisory wage, by the Codes' wage, under People (pay read plus class proposal).
- **Rules:** `worker_protection` pack (₹18,000; following two months), not verified. Existing sites get it and the two workflows on their next release.
- **Migration:** placeholder 0066, with hand-written guards on both new tables.
- **Known limits:** the request screen has no resubmit button, so a sent-back class is withdrawn and proposed again. Extra hours before a shift starts fall under the same approval, given by the shift's end.
- **Not yet:** part B (statutory hours, limits, rest day, register). **The demo goes with part B:** it needs classes, comp off earned, used and lapsed, and the holiday-work policy put right, or these screens stay empty there.
