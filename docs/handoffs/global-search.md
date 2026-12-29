# Global search (UI-07)

**What exists:** ⌘K finds People, Candidates, Documents, Leave requests, Attendance corrections, Expense claims, Business trips, Help requests and Waiting for you; pages as before. Five per group, words of two letters or more, all of which must match.
**How:** `search.query` (`routers/search.ts`), sent by POST. "Waiting for you" is not in it: the palette reads the person's own inbox (`approvals.inbox.list`) once a minute at most and matches titles itself, because that read costs more the more is waiting. Approvals listed for the text before stay until the search answers, and can be selected only then.
**Added to modules** (one query each): `findPeople`, `findPersonDocuments` (people); `findCandidates` (recruitment); `findLeaveRequests` (leave); `findRegularisations` (attendance); `findClaims` (expenses); `findTrips` (travel); `findCases` (helpdesk). Tests are in `routers/search.int.test.ts`, not in each module.
**UI:** `command-palette.tsx` has `CommandSearchContext`; `components/search/` provides it. Offline or failed: says so, with Try again (Tab, Enter). No migration.
**No longer loaded on every page:** every name. That saves one request: 9 statements for HR, 11 for an employee.
**Statements per search:** 11 for HR, with the one that makes its transaction read only (one each for people, candidates, documents, leave, corrections, claims, trips, help cases; today's date; document types), whatever is found or waiting; 15 for an employee (own records: who they are is looked up).
**People now match by department** (also designation and work e-mail), not only name and code as the old palette did. Same people and fields as the Directory screen.
**Who can find what:** nothing a list or record screen would not show. Narrower: confidential matters are never searched; only documents on a person's record (not letters, payslips, policies, company files).
**Never matched:** pay, Aadhaar, PAN, bank, phone, personal e-mail, reasons, messages, file contents. Approval titles are matched as written.
**Typed text is not logged by the app:** it goes in the POST body, not the address, and neither requests nor queries are logged.
**Shared change (`server/trpc.ts`):** a procedure may declare `writesNothing` in its meta; neither wake-up then signals the worker. Only `search.query` does (a test holds that), and the flag is enforced: the procedure's transaction is `read only`, so a write in a finder fails (`ctx.db` and `ScopedSession.db` are outside it), and the role-less sweep judges such a POST as the read it is (`role-less.int.test.ts`). The once-a-minute inbox read still counts as ordinary activity, like opening a page.
**Weak:** leave and correction results open the list, not the one request. A candidate with no board position (very old data) is not found. No index: names are scanned, fine at this size.
**Set-up:** this worktree was first set up with `pnpm install --frozen-lockfile`, which may have fetched from the registry; from then on `--offline`. Lockfile unchanged.
**Not checked here:** the browser tests (GitHub runs them) and how it looks, light or dark.
