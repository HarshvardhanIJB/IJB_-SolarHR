# Demo story: what limits its size

**Why not seconds.** The story once had to finish in 180 s. On 25 December 2026 it took 129 to 187 s depending on the GitHub machine, and main failed at 186.6 s with nothing found wrong. The owner agreed that day to print the seconds only. The real limit is ten minutes: the release then stops the story, the site still goes live, and the next deploy continues it (docs/DEPLOY.md).

**What fails a build now**
- Statements: no chapter may send more than its `statementBudget`, counted on a first release on the fixed day 23 December 2026 (`story-dates.int.test.ts`, notice "Demo story statements"). Two runs sent the same 104,597 in all 24 chapters.
- Ratio: `pay` and `time` may each take at most five times as long as `people` in the same run (`story.int.test.ts`, notice "Demo story time"). It sees slow work that sends no statements.

**Adding a chapter.** The package that adds it declares its own `statementBudget` beside its key: the count the notice prints for the fixed day, plus about ten percent. Until then it is printed as "no budget yet". Making another chapter send more means raising that chapter's budget in the same commit and saying why.

**The same story in every database.** Pick by name or by date, never by id: ids are new in every database. The late, long and home days were once picked by person id, so the overtime, and the count of `time`, changed from run to run.

**Where `pay` spends its time.** A first reading of the code said it was mostly people read one at a time. The figures say otherwise: 38.8 s for 12,457 statements is about 3 ms each, against about 1 ms in `people` and `joiners`, so most of it is work that sends no statements (probably encryption and the pay engine; not profiled). Its slowest steps: lock 8.5 s, compute 8.5, outputs 6.2, send 5.4, verify 3.6.

**Dropped for now.** Reading a run's pay in one batch: it would save a few seconds at most. Profile lock, compute and outputs first.
