# Absent without notice (absconding exit): handoff

**What:** a case for a person who stops coming without resigning: `/staff/people/exits/absence[/id]`, notices to them on `/staff/me/exit`. Stages open → deciding → returned | resigned | abandoned | superseded.
**Tables:** `absence_cases|notices|dispatches|replies|pay_choices|events`, `exit_cases.notice_unserved`; settlement reason `abandonment`, letter kind `termination`. Hand guards: append-only trail, dispatches, replies.
**Pack** `absence_policy` (own pack: a stored pack cannot gain a key): days before a case, notices (template, reply_days), `recover_notice_on_abandonment`. A real site enters its own.
**Permissions** `offboarding.absence.read|open|notice|decide|approve`. Approval `offboarding.absence_return`; resigned and abandoned use the exit approvals.
**Notices:** only registered post (number + receipt scan) and by hand (witness) count. E-mail is queued, not delivered (no provider), and starts no reply clock.
**Pay while open:** pay-run check blocks until HR chooses per month "days worked" (absent days become loss of pay) or "leave out". Nothing forfeited. Abandonment with the month paid: settlement nets off what was paid; a supplementary run (person added one-off) pays it; total equals the unpaid path.
**Shared edits:** payroll `settlement.ts` (reason, `recoverNoticeOnAbandonment`, `finalMonthPaid`), settlements `facts.ts|policy.ts`, payroll-run `checks.ts`, `preview.ts` (`mode`, `paidMonthsFrom`), `gather.ts` (loss of pay after an absence exit is not counted twice), e2e group `absence`, demo chapter `absence`.
**Limits:** HR cannot file leave within the rules for someone else (the person applies, or HR overrides). Month close still needs loss of pay or leave on absent days. TDS already taken in a paid month is netted, not re-filed.

**Open, older than this package (owner and CA):** an exit recorded after attendance closed, with loss of pay on the days after, pays no salary for the days worked. Fixed only for absence exits. HR-recorded resignations are hidden from the person until approved. Absence documents are a sensitive type.

## For the owner's lawyer
1. Are written notices enough to end service for abandonment, or is a domestic enquiry needed?
2. Can gratuity be forfeited here? The code pays it as for any leaver who qualifies.
3. Is ending service for abandonment "employer-ended" for any statutory purpose (the settlement deadline, retrenchment)? For notice it is treated as not.
4. May the days worked be held or left out of a run at all, and for how long, given the wage payment due date?
5. Is the reply time counted from posting acceptable, or must it run from delivery?
