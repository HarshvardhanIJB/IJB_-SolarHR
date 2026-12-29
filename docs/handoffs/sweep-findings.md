# Sweep findings: the sixteen lines of the built-app sweep

Branch `claude/sweep-findings`, cut from `claude/sweep-built-app`. Lines: [sweep-built-app-findings.md](sweep-built-app-findings.md).

- **Two product faults, fixed with a test each.** The offer view hands out its approval request only to someone who may open it (`offers/src/views.ts`). An opening's Applications tab needs `recruitment.application.read` (`components/hiring/opening-tabs.ts`).
- **Demo data:** Hema has a technical interview ahead, confirmed details and an HR note (`hiring.ts`); Rohit's opening has a job-board link (`joiners.ts`); the CEO seat has a job description (`people.ts`).
- **The hosted demo will not show the link:** its opening is already closed, and a closed opening takes none. A freshly seeded demo does.
- **Allow-list:** every other line, tied to its record (and tab) with the reason (`sweep-allowed.ts`).
- **Probation reviews:** none was recorded. Any approved review confirms or extends the probation, which would end the demo's "confirmation falls due" for Mahesh and Swati.
