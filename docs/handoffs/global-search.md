# Global search (UI-07)

**What exists:** `search.query` (`routers/search.ts`) behind ⌘K: People, Candidates, Documents, Leave requests, Attendance corrections, Expense claims, Trips, Help requests, Waiting for you; pages as before. Five per group, two characters, every word must match, asked only while typing in the open palette.
**Added to modules** (one query each): `findPeople`, `findPersonDocuments` (people); `findCandidates` (recruitment); `findLeaveRequests` (leave); `findRegularisations` (attendance); `findClaims` (expenses); `findTrips` (travel); `findCases` (helpdesk). Tests for all of them are in `routers/search.int.test.ts`, not in each module.
**UI:** `command-palette.tsx` has `CommandSearchContext`; `components/search/palette-search.tsx` provides it. The shell no longer loads every name on each page. No migration.
**Who can find what:** nothing a list or record screen would not show. Narrower than the screens: confidential matters are never searched; only documents on a person's record (not letters, payslips, policies, company files).
**Differs:** people now also match by department, designation and work e-mail, for those who see those fields. A desk worker finds any non-sensitive case by its requester's name, as the queue shows it.
**Never matched:** pay, Aadhaar, PAN, bank, phone, personal e-mail, reasons, messages, file contents. Approval titles are matched as written.
**Weak:** leave and correction results open the list, not the one request. A candidate with no board position (very old data) is not found. Typed words are in the request address, so in server access logs. No index: names are scanned, fine at this size.
