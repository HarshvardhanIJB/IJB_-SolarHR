# Company page: new joiners are shown to everyone

Branch `claude/company-joiners` (from main a9e1ab2). Code only; nothing was run (prettier and eslint on the named files).

**Fault:** `loadOrganisation` built the joiners from the viewer's own directory scope, so an employee, interviewer, IT support and office administration saw "No joiners this month".
**Fix:** `listNewJoiners` (people module, `joiners.ts`) reads past the directory scope and returns name, job title, department and joining date only, for people whose joining has taken effect (this month up to today) and who are still employed. A login whose employments have all ended (someone who has left) gets nobody. Joiners still to come (next 60 days) stay within the viewer's own directory, as before. `OrgJoiner` is now those four fields (no person id; "Joined / Joining soon" is worked out from the date and `today`).
**Tests:** `home/joiners.int.test.ts` (employee, interviewer, register holder, manager, HR see the joiner with exactly the four fields; a former employee sees nobody; a future joining is not shown to someone who could not see the person), `e2e/home/flow.spec.ts` (an employee reads the joiner's name and date, no contact details, no link).
**Pictures:** none expected to change: the joiners card is hidden in the Company pictures (`data-volatile="list"`).
