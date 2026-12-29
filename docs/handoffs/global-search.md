# Global search (UI-07)

**What exists:** `search.query` (`routers/search.ts`) behind ⌘K: People, Candidates, Documents, Leave requests, Attendance corrections, Expense claims, Business trips, Help requests, Waiting for you; pages as before. Five per group, two characters, every word must match, asked only while typing in the open palette.
**Added to modules** (one query each): `findPeople`, `findPersonDocuments` (people); `findCandidates` (recruitment); `findLeaveRequests` (leave); `findRegularisations` (attendance); `findClaims` (expenses); `findTrips` (travel); `findCases` (helpdesk). Their tests are all in `routers/search.int.test.ts`, not in each module.
**UI:** `command-palette.tsx` has `CommandSearchContext`; `components/search/palette-search.tsx` provides it. No migration.
**No longer loaded on every page:** the shell stopped fetching every name. That saves one request: 9 statements for HR, 11 for an employee (measured).
**Statements per search:** 14 for HR: one each for people, candidates, documents, leave, corrections, claims, trips, help cases (8); today's date (1); document types (1); the approvals inbox, core's `listInbox` (4). Team or own-records scope takes a few more (18 for an employee), to work out who they are.
**People now match by department** (also designation and work e-mail), not only name and code as the old palette did. Same fields and same people as the Directory screen.
**Who can find what:** nothing a list or record screen would not show. Narrower: confidential matters are never searched; only documents on a person's record (not letters, payslips, policies, company files).
**Never matched:** pay, Aadhaar, PAN, bank, phone, personal e-mail, reasons, messages, file contents. Approval titles are matched as written.
**Weak:** leave and correction results open the list, not the one request. A candidate with no board position (very old data) is not found. Typed words are in the request address, so in server access logs. No index: names are scanned, fine at this size.
**Not checked here:** the browser tests (GitHub runs them) and how it looks, light or dark.
