import { and, eq, inArray } from '@solarhr/db/orm';
import { documents, documentTypes, roles, savedReports } from '@solarhr/db';
import { simplePdf } from '@solarhr/module-joining';
import '@solarhr/module-leave/datasets';
import '@solarhr/module-people/datasets';
import {
  createBoard,
  createSaved,
  createSchedule,
  runScheduleSweep,
  shareBoard,
  shareSaved,
  type SaveInput,
} from '@solarhr/module-reports';
import { completePersonUpload, PERSON_OWNER, requestPersonUpload } from '@solarhr/module-people';
import { addDays } from '../clock';
import type { StoryContext, Tally } from '../context';
import { realTimeStore } from './joiners';
import { HR, part, personByName, SEEDED_NAMES, type Chapter, type PersonRef } from './shared';

/*
 * Reports (WP-60): everything they list comes from the other chapters but one list, documents that
 * are about to expire, which nothing else files. Two invented people get a licence that runs out in
 * the coming weeks, and one more in the other company, so neither company's vault overview has
 * nothing coming up. A person who has one already is left alone.
 *
 * The report builder (WP-61a): HR's two saved reports, shared with their colleagues and the
 * director, a dashboard of them, and one weekly delivery that has already arrived once. Made
 * through the module's own services, so it is only what HR could make by hand.
 */

const TYPE = 'professional_licence';
/** The two above go to people of the second company; this one is for the first. */
const FIRST_COMPANY = { name: 'Isha Demo-Banerjee', days: 24, title: 'Certificate of practice' };
const LICENCES = [
  { days: 24, title: 'Electrical supervisor licence' },
  { days: 49, title: 'Wireman permit' },
];

async function holds(ctx: StoryContext, personId: string): Promise<boolean> {
  const [found] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
    .where(
      and(
        eq(documents.orgId, ctx.orgId),
        eq(documents.ownerEntityType, PERSON_OWNER),
        eq(documents.ownerEntityId, personId),
        eq(documentTypes.key, TYPE),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function file(
  ctx: StoryContext,
  tally: Tally,
  person: PersonRef,
  days: number,
  title: string,
) {
  if (await holds(ctx, person.personId)) return;
  const store = realTimeStore();
  const bytes = Buffer.from(
    simplePdf(`Demo document: ${title}`, [
      `Demo document for ${person.name}.`,
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  const ticket = await ctx.as(HR, (s) =>
    requestPersonUpload(
      s,
      person.personId,
      {
        typeKey: TYPE,
        title,
        fileName: 'licence.pdf',
        mediaType: 'application/pdf',
        sizeBytes: bytes.length,
        expiresOn: addDays(ctx.clock.today, days),
      },
      { store },
    ),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
  await ctx.as(HR, (s) => completePersonUpload(s, person.personId, ticket.intentId, { store }));
  tally.add('licences filed');
}

const HEADCOUNT: SaveInput = {
  name: 'Headcount by department',
  datasetId: 'people',
  query: {
    columns: [],
    filters: [{ field: 'status', op: 'not_in', values: ['Exited', 'Joining'] }],
    groups: [{ field: 'department' }],
    sums: [],
    sort: [{ field: '_count', dir: 'desc' }],
  },
};

const LEAVE: SaveInput = {
  name: 'Leave asked for by type, this financial year',
  datasetId: 'leave_requests',
  query: {
    columns: [],
    filters: [{ field: 'from', op: 'within', values: ['this_financial_year'] }],
    groups: [{ field: 'type' }],
    sums: ['days'],
    sort: [],
  },
};

const SHARED_WITH = ['hr_executive', 'director'];
const WEEK = 8 * 86_400_000;

async function builtReports(ctx: StoryContext, tally: Tally): Promise<void> {
  const [made] = await ctx.db
    .select({ id: savedReports.id })
    .from(savedReports)
    .where(and(eq(savedReports.orgId, ctx.orgId), eq(savedReports.name, HEADCOUNT.name)))
    .limit(1);
  if (made) return;
  const found = await ctx.db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.orgId, ctx.orgId), inArray(roles.key, SHARED_WITH)));
  const roleIds = found.map((r) => r.id);
  const save = async (input: SaveInput) => {
    const { id } = await ctx.as(HR, (s) => createSaved(s, input));
    await ctx.as(HR, (s) => shareSaved(s, { id, roleIds, userIds: [] }));
    tally.add('reports saved');
    return id;
  };
  const headcount = await save(HEADCOUNT);
  const leave = await save(LEAVE);

  const board = await ctx.as(HR, (s) =>
    createBoard(s, {
      name: 'People and leave',
      tiles: [
        { key: 'in-service', reportId: headcount, kind: 'number', title: 'People in service' },
        { key: 'by-department', reportId: headcount, kind: 'bar', title: 'By department' },
        { key: 'leave', reportId: leave, kind: 'table', title: 'Leave this financial year' },
      ],
    }),
  );
  await ctx.as(HR, (s) => shareBoard(s, { id: board.id, roleIds, userIds: [] }));
  tally.add('dashboards made');

  // Set up a week ago, so that its first delivery is due now.
  const schedule = await ctx.as(HR, (s) =>
    createSchedule(
      s,
      { reportId: headcount, frequency: 'weekly', at: '09:00', weekDay: 1, format: 'xlsx' },
      { now: new Date(ctx.clock.now.getTime() - WEEK) },
    ),
  );
  tally.add('reports scheduled');
  const sent = await runScheduleSweep(ctx.db, {
    now: ctx.clock.now,
    deps: { store: realTimeStore() },
    scheduleIds: [schedule.id],
  });
  if (sent.delivered > 0) tally.add('reports delivered', sent.delivered);
  else tally.note('the first delivery waits for the worker');
}

export const reportsChapter: Chapter = {
  key: 'reports',
  // GitHub counted 183 (WP-61a, two licences): the licences, then two saved reports, their shares,
  // a dashboard, a schedule and its one delivery. A third licence came with main, which allowed 40
  // for it: (183 + 40) plus ten per cent, rounded up, is a guess to be set from the printed count.
  statementBudget: 250,
  dependsOn: ['people'],
  order: ['licences filed', 'reports saved', 'reports scheduled', 'reports delivered'],
  async run(ctx, tally) {
    await part(tally, 'built reports', () => builtReports(ctx, tally));
    await part(tally, 'expiring licences', async () => {
      // The seed's own people, from the end of its list: none of them is a demo sign-in's maker.
      const names = [...SEEDED_NAMES].reverse();
      let filed = 0;
      for (const name of names) {
        if (filed >= LICENCES.length) break;
        const person = await personByName(ctx, name);
        if (!person) continue;
        const licence = LICENCES[filed]!;
        await file(ctx, tally, person, licence.days, licence.title);
        filed += 1;
      }
      const other = await personByName(ctx, FIRST_COMPANY.name);
      if (other) await file(ctx, tally, other, FIRST_COMPANY.days, FIRST_COMPANY.title);
    });
  },
};
