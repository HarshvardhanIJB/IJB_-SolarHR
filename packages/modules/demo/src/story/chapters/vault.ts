import { eq } from '@solarhr/db/orm';
import { fileChecklistItems, legalHolds, vaultExports } from '@solarhr/db';
import { placeHold, requestExport, saveChecklistItem } from '@solarhr/module-vault';
import { HR, part, personByName, type Chapter } from './shared';

/*
 * The records vault: what a permanent employee's file should hold (nobody's holds all of it, so the
 * overview has gaps to show), a legal hold on one invented person in a dispute, and one person's
 * file asked for by HR and approved by the director; the worker makes the bundle. Nothing is filed
 * here and no signature policy is set: the story's own people sign by typed name. Each of the three
 * is left alone when there is one already.
 */

const HELD = 'Suresh Demo-Reddy';
const EXPORTED = 'Nandini Demo-Shah';

const CHECKLIST = [
  { sourceKey: 'identity_proof', label: 'Identity proof' },
  { sourceKey: 'education_certificate', label: 'Highest qualification' },
  { sourceKey: 'professional_licence', label: 'Trade licence or permit' },
];

export const vaultChapter: Chapter = {
  key: 'vault',
  // 116 on the fixed day, plus about ten percent.
  statementBudget: 130,
  dependsOn: ['people'],
  order: ['checklist lines', 'holds placed', 'exports approved'],
  async run(ctx, tally) {
    await part(tally, 'the file checklist', async () => {
      const [line] = await ctx.db
        .select({ id: fileChecklistItems.id })
        .from(fileChecklistItems)
        .where(eq(fileChecklistItems.orgId, ctx.orgId))
        .limit(1);
      if (line) return;
      for (const item of CHECKLIST) {
        await ctx.as(HR, (s) =>
          saveChecklistItem(s, {
            employmentType: 'permanent',
            sourceKind: 'document_type',
            sourceKey: item.sourceKey,
            label: item.label,
            needsSignature: false,
            needsVerification: false,
          }),
        );
        tally.add('checklist lines');
      }
    });
    await part(tally, 'the legal hold', async () => {
      const person = await personByName(ctx, HELD);
      if (!person) return;
      const [hold] = await ctx.db
        .select({ id: legalHolds.id })
        .from(legalHolds)
        .where(eq(legalHolds.orgId, ctx.orgId))
        .limit(1);
      if (hold) return;
      await ctx.as(HR, (s) =>
        placeHold(s, {
          targetKind: 'person',
          targetId: person.personId,
          reason: 'A dispute about overtime paid for the rooftop project is open.',
        }),
      );
      tally.add('holds placed');
    });
    await part(tally, 'the export', async () => {
      const person = await personByName(ctx, EXPORTED);
      if (!person || !(await ctx.hasUser('director'))) return;
      const [asked] = await ctx.db
        .select({ id: vaultExports.id })
        .from(vaultExports)
        .where(eq(vaultExports.orgId, ctx.orgId))
        .limit(1);
      if (asked) return;
      const { approvalRequestId } = await ctx.as(HR, (s) =>
        requestExport(s, {
          kind: 'person',
          personId: person.personId,
          inFull: false,
          reason: 'The yearly audit asked for this file.',
        }),
      );
      await ctx.approve(approvalRequestId, 'director', ctx.clock.at(ctx.today, '12:00'));
      tally.add('exports approved');
    });
  },
};
