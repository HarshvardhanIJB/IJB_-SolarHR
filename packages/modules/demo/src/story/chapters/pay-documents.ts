import { and, eq } from '@solarhr/db/orm';
import { legalEntities, payrollDocumentLayouts } from '@solarhr/db';
import { proposeBrandingChange } from '@solarhr/core';
import { LAYOUT_ENTITY, proposeLayout } from '@solarhr/module-payroll-outputs';
import {
  boxedExample,
  columnsExample,
  sheetExample,
  type DocumentLayout,
} from '@solarhr/module-payroll-outputs/pure';
import { timeline } from '../timeline';
import { HR, part, type Chapter } from './shared';

/*
 * The company's own papers: one of the demo's two entities has a logo and its own payslip, salary
 * register (one A3 sheet) and settlement sheet, proposed by payroll and approved by HR, from the
 * start of the demo's history. The other keeps the standard payslip and statement, so both can be seen
 * side by side, with a register of its own carried onto A4 sheets.
 * Every word and picture is invented. Runs before pay, so the month's register is written in the
 * layout.
 */

/** An invented mark: an orange disc and three bars (PNG, 180 by 48). */
const LOGO =
  'iVBORw0KGgoAAAANSUhEUgAAALQAAAAwCAIAAAA3jserAAAA6ElEQVR42u3bwQ2DMAxAURZB3a/739NrpaotCcaA8748AXlCsghLk760eASCQ3AIDsEhOFQcx5MzON41/B5Nh+OvCUomxTEgg48pcAzL4KMyjp0sRoms68OEDBwmH0egjE4fDvXaOMJl9PhwqBfGcZCMzT4cKhy647YCBxwnyOADDjjggAOOdBy2jP0bBxxwZOJIkLHBBxDeHHDAAQccthXbChxwwAGHbyuCQ1Vw2FDO3YPcBDPDOJo7pHCk+ejJscEBx61xhBBRqW0l0Ifq42j+socjRInmxfFpRXAIDsEhwSE4BIeO7wVMw9BvS4TF1gAAAABJRU5ErkJggg==';

export const payDocumentsChapter: Chapter = {
  key: 'pay-documents',
  statementBudget: 340,
  dependsOn: [],
  order: ['pictures sent', 'layouts approved'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    const first = line.entities.find((e) => e.code === 'DHE');
    if (!first) return;
    // From the first month the demo pays, as a company that has issued the same papers for years.
    const from = `${line.months[0]}-01`;

    await part(tally, 'the logo', async () => {
      const [entity] = await ctx.db
        .select({ logo: legalEntities.logoFileKey })
        .from(legalEntities)
        .where(eq(legalEntities.id, first.id));
      if (entity?.logo) return;
      const sent = await ctx.as(HR, (s) =>
        proposeBrandingChange(s, {
          entityId: first.id,
          logo: {
            fileName: 'demo-logo.png',
            mediaType: 'image/png',
            bytes: Buffer.from(LOGO, 'base64'),
          },
        }),
      );
      // Company set-up is approved by the administrator.
      await ctx.approve(sent.approvalRequestId, 'admin', ctx.clock.now);
      tally.add('pictures sent');
    });

    const second = line.entities.find((e) => e.code === 'DHP');
    const papers: { entityId: string; layout: DocumentLayout }[] = [
      ...[boxedExample(), columnsExample(), sheetExample()].map((layout) => ({
        entityId: first.id,
        layout,
      })),
      ...(second
        ? [
            {
              entityId: second.id,
              layout: { ...columnsExample(), page: 'A4' as const, fit: 'split' as const },
            },
          ]
        : []),
    ];
    for (const { entityId, layout } of papers)
      await part(tally, `the ${layout.document} layout`, async () => {
        const [existing] = await ctx.db
          .select({ id: payrollDocumentLayouts.id })
          .from(payrollDocumentLayouts)
          .where(
            and(
              eq(payrollDocumentLayouts.orgId, ctx.orgId),
              eq(payrollDocumentLayouts.document, layout.document),
              eq(payrollDocumentLayouts.legalEntityId, entityId),
            ),
          )
          .limit(1);
        if (existing) return;
        const { id } = await ctx.as('payroll', (s) =>
          proposeLayout(s, {
            document: layout.document,
            legalEntityId: entityId,
            effectiveFrom: from,
            layout,
          }),
        );
        const request = await ctx.requestOf(LAYOUT_ENTITY, id);
        if (request?.status === 'pending') await ctx.approve(request.id, HR, ctx.clock.now);
        tally.add('layouts approved');
      });
  },
};
