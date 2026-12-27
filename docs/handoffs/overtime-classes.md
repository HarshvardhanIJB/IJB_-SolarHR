# Overtime classes, part A

Branch `claude/overtime-classes`, from `main` fae8865e. Replaces the company-wide switch (held).

- **Class per person** (`person_overtime_classes`): eligible or exempt, from an attendance period, with a reason, approved by a second user. Company default for joiners, empty until chosen: empty keeps today's behaviour.
- **Approval before extra work** (`attendance_duty_requests`): counts if approved before the work; one asked after it began also needs HR.
- **Unapproved work** is listed on the Extra work page (last 60 days, the reader's attendance scope).
- **Exempt:** no overtime, no holiday pay; comp off only on approved off-day duty, whatever the grade says. **Eligible:** overtime only on approved days.
- **Settlements:** comp off is never encashed for someone exempt, whatever the policy lists.
- **HR:** list of exempt people at or under the supervisory wage (names only); comp off credit due date with a reminder.
- **Rules:** `worker_protection` pack (₹18,000; following two months), not verified.
- **Migration:** placeholder 0066 with its guards.
- **Not yet:** part B (statutory hours, limits, rest day, register). **The demo goes with part B:** it needs classes, comp off earned, used and lapsed, and the holiday-work policy put right, or these screens stay empty there.
