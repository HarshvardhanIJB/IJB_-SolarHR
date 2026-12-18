# Small product fixes 3: pay, access and records

One commit and one integration test per item. No migration so far.

**Access.** (1) `listScreeningQuestions`: the knock-out rule is `null` without `recruitment.interview.settings`. (2) A seat-move letter has no subject until the person signs it (`signMovementLetter` sets it); with no sign-in it is theirs at once; team-scope readers also see it only once signed; letters made earlier keep their subject. (3) Period close: a confirmer needs an active login and `period.verify.team` today, else is passed over like a vacant seat.
**Money.**
- (4) `approveBonusRun` / `sendBackBonusRun` read the run without a lock: request, then run, as in the inbox. `sendBonusRun` still takes the run first; its request is then sent back or new, and no handler that holds a request waits for a draft run.
- (5) A second hold chosen onto a row that already releases one is refused (`releaseRowTaken`); the same hold again changes nothing.
- (6) A release slip shows the title, department, grade and location of the seat held on the held month's last day (else its first; else today's, for someone who joined and left inside the month).
- (8) Settlement references: the id is drawn again until its first six digits are free in the organisation (advisory lock per digits). The printed form is unchanged; two equal references made earlier would stay.
- (9) `runOrdinal`: a run with no file whose place another run has used takes the lowest unused ordinal, one at a time (advisory lock per organisation, kind and month, held until the file commits).
- (10) `cancelRun` calls a waiting compute off (`queued` to `idle`, then cancelled) and still refuses a running one. This replaces "`cancelRun` now refuses a queued compute too" in `payroll-release-races.md`.
- (11) A held run is read once per pass, however many of its people are released.
**Records.** (13) `issueHandover` for someone who has left: only dated on or before their last day and with a reason (`assets.handover.record_after_exit`); no signature asked; refused when someone else held the equipment since (`heldSince`) or its value was already recovered from them (`alreadyRecovered`). The usual clearance and second person follow. Screen: "Record a missing item" on the person's exit clearance. Issue items and accesses carry no identity, so the two refusals cover equipment only. (12) `openClearance` with no date, after a rehire: the last day of the latest earlier employment whose things are still held. (15) `publicOpeningsOn(tx, orgId)`: the company page reads openings on its own transaction; `loadOrganisation` no longer takes `db`.

**Waiting for a decision:** (7) reopening a leaver's sign-in for released held pay (decided; needs a setting column, a core mode and a seam in offboarding); (14) contract ends for people who did not come through joining: the end date is stored on `joining_conversions` only, so it needs a column and somewhere to enter it.
**Seen, not fixed:** a run left `running` by a worker that died can be neither computed nor cancelled (`payroll-run/src/compute.ts`, `runComputeSweep` claims `queued` only).
