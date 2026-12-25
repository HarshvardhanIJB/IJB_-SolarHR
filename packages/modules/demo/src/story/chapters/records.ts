import { and, eq, inArray } from '@solarhr/db/orm';
import {
  assetHandovers,
  assetReports,
  assets,
  grades,
  locations,
  movements,
  personChangeRequests,
} from '@solarhr/db';
import { issueHandover, myAssets, reportProblem, signHandover } from '@solarhr/module-assets';
import { proposeMovement } from '@solarhr/module-movements';
import { requestMyChange } from '@solarhr/module-people';
import { businessDate } from '@solarhr/core';
import { addDays, addMonths, atStoryTime } from '../clock';
import { realTimeStore } from './joiners';
import type { StoryContext, Tally } from '../context';
import { HR, part, personByName, type Chapter } from './shared';

/*
 * Things and records: equipment issued through handovers (signed by the holder, and one still waiting
 * for a signature) and one item the holder reported damaged; a promotion applied today (its letter is
 * drawn by the worker) and a transfer from the rooftop site to the head office waiting for HR; a change to someone's own record
 * waiting for HR and one already approved. Everything through the services the screens use.
 */

interface Handover {
  holder: string;
  holderName: string;
  by: string;
  tags: string[];
  daysAgo: number;
  sign: boolean;
}

const HANDOVERS: Handover[] = [
  {
    holder: 'employee',
    holderName: 'Sameer Demo-Patil',
    by: 'itsupport',
    tags: ['DHE-LT-001'],
    daysAgo: 70,
    sign: true,
  },
  {
    holder: 'itsupport',
    holderName: 'Kiran Demo-Shetty',
    by: 'officeadmin',
    tags: ['DHE-PH-001', 'DHE-SIM-001'],
    daysAgo: 60,
    sign: true,
  },
  {
    holder: 'interviewer',
    holderName: 'Lakshmi Demo-Menon',
    by: 'itsupport',
    tags: ['DHE-LT-002'],
    daysAgo: 2,
    sign: false,
  },
];

async function handovers(ctx: StoryContext, tally: Tally) {
  // Documents are stored with requests signed at the real time (the story clock may be shifted).
  const store = realTimeStore();
  for (const plan of HANDOVERS) {
    if (!(await ctx.hasUser(plan.holder)) || !(await ctx.hasUser(plan.by))) continue;
    const person = await personByName(ctx, plan.holderName);
    if (!person) continue;
    const [done] = await ctx.db
      .select({ id: assetHandovers.id })
      .from(assetHandovers)
      .where(
        and(eq(assetHandovers.orgId, ctx.orgId), eq(assetHandovers.personId, person.personId)),
      );
    if (done) {
      tally.add('handovers kept');
      continue;
    }
    await part(tally, `the handover to ${plan.holderName}`, async () => {
      const items = await ctx.db
        .select({ id: assets.id, typeId: assets.typeId, status: assets.status, tag: assets.tag })
        .from(assets)
        .where(and(eq(assets.orgId, ctx.orgId), inArray(assets.tag, plan.tags)));
      const free = items.filter((i) => i.status === 'in_stock');
      if (free.length !== plan.tags.length) {
        tally.skip(
          `the handover to ${plan.holderName}: ${plan.tags.join(', ')} is no longer in stock`,
        );
        return;
      }
      const issuedOn = addDays(ctx.today, -plan.daysAgo);
      const made = await ctx.as(plan.by, (s) =>
        issueHandover(
          s,
          {
            personId: person.personId,
            issuedOn,
            note: 'Issued at joining of the project.',
            items: free.map((i) => ({
              typeId: i.typeId,
              assetId: i.id,
              condition: 'good' as const,
            })),
          },
          { store },
        ),
      );
      tally.add('handovers issued');
      if (!plan.sign) return;
      await ctx.as(plan.holder, (s) =>
        signHandover(
          s,
          { handoverId: made.id, method: 'typed', typedName: plan.holderName },
          { store },
        ),
      );
    });
  }
  // The phone of the IT support engineer was dropped on site last week.
  if (await ctx.hasUser('itsupport')) {
    const kiran = await personByName(ctx, 'Kiran Demo-Shetty');
    const [reported] = kiran
      ? await ctx.db
          .select({ id: assetReports.id })
          .from(assetReports)
          .where(eq(assetReports.personId, kiran.personId))
      : [];
    if (kiran && !reported) {
      await part(tally, 'the damaged phone report', async () => {
        const mine = await ctx.as('itsupport', (s) => myAssets(s));
        const phone = mine.held.find((h) => h.tag === 'DHE-PH-001');
        if (!phone) return;
        await ctx.as('itsupport', (s) =>
          reportProblem(s, {
            holdingId: phone.id,
            kind: 'damaged',
            occurredOn: addDays(ctx.today, -4),
            description: 'The screen cracked when the phone fell from the inverter platform.',
          }),
        );
        tally.add('problems reported');
      });
    }
  }
}

async function moves(ctx: StoryContext, tally: Tally) {
  const plans = [
    {
      who: 'Divya Demo-Pillai',
      by: 'hrexec',
      approver: HR,
      kind: 'promotion' as const,
      effectiveOn: ctx.today,
      grade: 'L4',
      title: 'Senior Electrical Design Engineer',
      location: null as string | null,
      reason: 'Led the electrical design of the Rajasthan plant and mentors the new engineers.',
    },
    {
      who: 'Vivek Demo-Jadhav',
      by: 'hrexec',
      approver: null,
      kind: 'transfer' as const,
      effectiveOn: `${addMonths(ctx.clock.month, 1)}-01`,
      grade: null,
      title: null,
      location: 'PUN-HO',
      reason: 'Joins the Pune design office to support the rooftop designs from there.',
    },
  ];
  for (const plan of plans) {
    const person = await personByName(ctx, plan.who);
    if (!person) continue;
    const [existing] = await ctx.db
      .select({ id: movements.id })
      .from(movements)
      .where(and(eq(movements.personId, person.personId), eq(movements.kind, plan.kind)));
    if (existing) {
      tally.add('moves kept');
      continue;
    }
    await part(tally, `the ${plan.kind} of ${plan.who}`, async () => {
      const [grade] = plan.grade
        ? await ctx.db
            .select({ id: grades.id })
            .from(grades)
            .where(and(eq(grades.orgId, ctx.orgId), eq(grades.code, plan.grade)))
        : [];
      const [location] = plan.location
        ? await ctx.db
            .select({ id: locations.id })
            .from(locations)
            .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, plan.location)))
        : [];
      ctx.clock.pin(ctx.clock.now);
      const proposed = await ctx.as(plan.by, (s) =>
        proposeMovement(s, {
          personId: person.personId,
          kind: plan.kind,
          effectiveOn: plan.effectiveOn,
          changes: {
            ...(grade ? { gradeId: grade.id } : {}),
            ...(plan.title ? { title: plan.title } : {}),
            ...(location ? { locationId: location.id } : {}),
          },
          payRevision: plan.kind === 'promotion',
          reason: plan.reason,
        }),
      );
      tally.add(plan.approver ? 'moves applied' : 'moves waiting');
      if (plan.approver)
        await ctx.approve(proposed.approvalRequestId, plan.approver, ctx.clock.now);
    });
  }
}

async function recordChanges(ctx: StoryContext, tally: Tally) {
  const plans = [
    {
      who: 'itsupport',
      name: 'Kiran Demo-Shetty',
      section: 'emergency' as const,
      values: {
        fullName: 'Shalini Demo-Shetty',
        relation: 'Sister',
        phone: '+919000021901',
        priority: 1,
      },
      note: 'Adding my sister as the first person to call.',
      decide: true,
    },
    {
      who: 'employee',
      name: 'Sameer Demo-Patil',
      section: 'address' as const,
      values: {
        kind: 'current',
        line1: '17 Example Enclave, Demo Baner Road',
        city: 'Pune',
        stateCode: 'MH',
        pincode: '411045',
      },
      note: 'Moved to a new flat this month.',
      decide: false,
    },
  ];
  for (const plan of plans) {
    if (!(await ctx.hasUser(plan.who))) continue;
    const person = await personByName(ctx, plan.name);
    if (!person) continue;
    const [existing] = await ctx.db
      .select({ id: personChangeRequests.id })
      .from(personChangeRequests)
      .where(
        and(
          eq(personChangeRequests.personId, person.personId),
          eq(personChangeRequests.section, plan.section),
        ),
      );
    if (existing) {
      tally.add('record changes kept');
      continue;
    }
    await part(tally, `the ${plan.section} change of ${plan.name}`, async () => {
      const made = await ctx.as(plan.who, (s) =>
        requestMyChange(s, {
          section: plan.section,
          values: plan.values,
          note: plan.note,
          ...(plan.section === 'address' ? { effectiveFrom: ctx.today } : {}),
        }),
      );
      tally.add(plan.decide ? 'record changes approved' : 'record changes waiting');
      if (plan.decide) await ctx.approve(made.approvalRequestId, HR, ctx.clock.now);
    });
  }
}

export const recordsChapter: Chapter = {
  key: 'records',
  statementBudget: 590,
  dependsOn: ['people'],
  order: ['handovers issued', 'moves applied', 'moves waiting'],
  async run(ctx, tally) {
    // These services take today from the JS clock: they run at the story's today (the same instant
    // on a release, a later day in the tests that move the story clock on).
    const work = async () => {
      await handovers(ctx, tally);
      await moves(ctx, tally);
      await recordChanges(ctx, tally);
    };
    // Shifted only when the story's today is not the real one (tests that move the clock on).
    if (ctx.today === businessDate(ctx.clock.timeZone)) await work();
    else await atStoryTime(ctx.clock.at(ctx.today, '12:00'), work);
  },
};
