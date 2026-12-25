# Demo story: what limits its size

**Why not seconds.** The story once had to finish in 180 s. On 25 December 2026 it took 111 to 187 s depending on the GitHub machine, and main failed at 186.6 s with nothing found wrong. The owner agreed that day to print the seconds only. The real limit is ten minutes: the release then stops the story, the site still goes live, and the next deploy continues it (docs/DEPLOY.md).

**What fails a build now**
- Statements: no chapter may send more than its `statementBudget`, counted on a first release on the fixed day 23 December 2026 (`story-dates.int.test.ts`, notice "Demo story statements"). Three runs sent the same 104,597 in all 24 chapters.
- Ratio: `pay` and `time` may each take at most five times as long as `people` in the same run (`story.int.test.ts`, notice "Demo story time"). It sees slow work that sends no statements.

**Your chapter's budget, at your final merge**
1. Push the merged branch without a budget. When its test job has finished, read the count (two of the machine's sixty GitHub reads an hour; put your commit's full SHA in place of `SHA`):

```bash
A=https://api.github.com/repos/HarshvardhanIJB/IJB_-SolarHR; ID=$(curl -s "$A/commits/SHA/check-runs?per_page=100" | jq '[.check_runs[] | select(.name == "Tests: demo" or .name == "Fresh database and tests")][0].id'); curl -s "$A/check-runs/$ID/annotations?per_page=50" | jq -r '.[] | select(.title // "" | startswith("Demo story statements")) | .message'
```

2. It prints every chapter, yours as `leave 1234 (no budget yet)`. Take that count plus ten percent (ten statements at least), rounded up to the next ten, and write it under the chapter's `key` in `packages/modules/demo/src/story/chapters/<yours>.ts`; from 10,000 up, write it as `12_350`:

```ts
  key: 'leave',
  statementBudget: 1360,
```

3. No chapter of your own, because your work runs inside another (as `late.ts` does in `time`)? If that chapter now prints `(OVER)`, raise its line the same way in the same commit and say why. Your push fails until you do.

Already set: `tax` 820, `muster` 320. Still to come: leave, opening pay, the joining kit, the pay layouts. In a laptop slot the same line is printed by `pnpm --filter @solarhr/module-demo exec vitest run src/story/story-dates.int.test.ts -t "one site released"`.

**The same story in every database.** Pick by name or by date, never by id: ids are new in every database. The late, long and home days were once picked by person id, so the overtime, and the count of `time`, changed from run to run.

**Where `pay` spends its time.** A first reading of the code said it was mostly people read one at a time. The figures say otherwise: 38.8 s for 12,457 statements is about 3 ms each, against about 1 ms in `people` and `joiners`, so most of it is work that sends no statements (probably encryption and the pay engine; not profiled). Its slowest steps: lock 8.5 s, compute 8.5, outputs 6.2, send 5.4, verify 3.6. Reading a run's pay in one batch is dropped for now: it would save a few seconds at most. Profile lock, compute and outputs first.
