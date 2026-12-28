import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { payrollOutputFiles, payrollOutputs, payrollRuns } from '@solarhr/db';
import {
  bankLedgerNeeds,
  exportJournal,
  listMappings,
  mappingNeeds,
  saveMapping,
  type KeyNeed,
} from '@solarhr/module-payroll-outputs';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { CHECKER } from './pay';
import { part, type Chapter } from './shared';

/*
 * An invented chart of ledgers for the demo company's salary journal, and one Tally file taken from
 * its oldest run so the history has an entry. Told once: a company that has made a journal file
 * keeps its ledgers as they are.
 */

const PROVISIONS: KeyNeed[] = [
  {
    key: 'provision:gratuity',
    label: 'Gratuity provision (expense)',
    side: 'debit',
    kind: 'employer',
  },
  {
    key: 'provision_payable:gratuity',
    label: 'Gratuity provision (liability)',
    side: 'credit',
    kind: 'employer_payable',
  },
];

/** The demo company's ledger for a line: invented names, none of a real chart of accounts. */
function ledgerFor(need: KeyNeed): string {
  if (need.key === 'provision:gratuity') return 'Demo gratuity expense';
  if (need.key === 'provision_payable:gratuity') return 'Demo gratuity provision';
  if (need.kind === 'net') return 'Demo salary payable';
  if (need.kind === 'bank') return 'Demo current account';
  if (need.kind === 'earning') return 'Demo salaries and wages';
  if (need.kind === 'employer') return 'Demo employer contributions';
  if (need.kind === 'employer_payable') return 'Demo statutory dues payable';
  if (need.kind === 'held_release') return 'Demo held salary';
  if (need.key === 'tds') return 'Demo tax deducted at source';
  if (need.key.startsWith('pf.')) return 'Demo provident fund payable';
  return 'Demo deductions payable';
}

export const ledgersChapter: Chapter = {
  key: 'ledgers',
  dependsOn: ['pay'],
  // A guess (the needs of every locked run, some forty ledgers, one file), to be set from GitHub's
  // printed count.
  statementBudget: 900,
  order: ['ledgers mapped', 'journal files'],
  async run(ctx: StoryContext, tally: Tally) {
    const [made] = await ctx.db
      .select({ id: payrollOutputFiles.id })
      .from(payrollOutputFiles)
      .where(
        and(
          eq(payrollOutputFiles.orgId, ctx.orgId),
          inArray(payrollOutputFiles.kind, ['journal_tally', 'journal_csv']),
        ),
      )
      .limit(1);
    if (made) return;
    const runs = await ctx.db
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .innerJoin(payrollOutputs, eq(payrollOutputs.runId, payrollRuns.id))
      .where(and(eq(payrollRuns.orgId, ctx.orgId), eq(payrollOutputs.status, 'ready')))
      .orderBy(asc(payrollRuns.periodFrom), asc(payrollRuns.createdAt));
    if (runs.length === 0) {
      tally.note('the ledgers wait for a locked run');
      return;
    }
    const line = await timeline(ctx);
    const from = `${line.start}-01`;
    await part(tally, 'the salary journal’s ledgers', async () => {
      await ctx.as(CHECKER, async (s) => {
        const have = new Set((await listMappings(s)).map((m) => m.key));
        const needs = new Map<string, KeyNeed>(PROVISIONS.map((n) => [n.key, n]));
        for (const run of runs)
          for (const need of [
            ...(await mappingNeeds(s, { runId: run.id })),
            ...(await bankLedgerNeeds(s, { runId: run.id })),
          ])
            needs.set(need.key, need);
        for (const need of needs.values()) {
          if (have.has(need.key)) continue;
          await saveMapping(s, {
            key: need.key,
            label: need.label,
            ledger: ledgerFor(need),
            splitDepartment: need.kind === 'earning' || need.kind === 'employer',
            splitCostCentre: need.kind === 'earning',
            effectiveFrom: from,
          });
          tally.add('ledgers mapped');
        }
      });
    });
    await part(tally, 'the first Tally file', async () => {
      await ctx.as(CHECKER, (s) => exportJournal(s, { runId: runs[0]!.id, format: 'tally' }));
      tally.add('journal files');
    });
  },
};
