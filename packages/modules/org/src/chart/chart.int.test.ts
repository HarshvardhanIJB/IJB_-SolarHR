import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccessDeniedError,
  approveRequest,
  NotFoundError,
  ValidationError,
  withScope,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  endEmployment,
  positionIdsByCode,
  positionsAsOf,
  proposeChange,
  registerOrgModule,
  saveJobDescription,
} from '../index';
import { headcountAsOf, orgChartAsOf, requisitionDraftFromPosition } from './service';
import { buildTree, wouldLoop } from './tree';
import { moveSeat } from '../people';

registerOrgModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('org chart services (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);
  const seat = async (code: string) =>
    (await as('hradmin', (s) => positionIdsByCode(s, [code]))).get(code)!;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  it('gives HR the whole organisation: every seat once, vacancies derived, lines as a forest', async () => {
    const chart = await as('hradmin', (s) => orgChartAsOf(s, { asOf: '2025-01-01' }));
    expect(chart.nodes).toHaveLength(15);
    expect(chart.restricted).toBe(false);
    expect(chart.nodes.every((n) => !n.context)).toBe(true);
    const tree = buildTree(chart.nodes);
    expect(tree.roots).toHaveLength(1);
    expect(tree.cycles).toEqual([]);
    const ceo = chart.nodes.find((n) => n.code === 'POS-0001')!;
    expect(ceo).toMatchObject({ vacant: false, holderName: 'Ananya Demo-Sen' });
    const vacant = chart.nodes.filter((n) => n.vacant);
    expect(vacant.length).toBeGreaterThan(0);
    expect(vacant.every((n) => n.holderName === null && n.status === 'active')).toBe(true);
    expect(chart.nodes.some((n) => n.status === 'frozen')).toBe(true);
    expect(chart.nodes.some((n) => n.status === 'planned')).toBe(true);
    // Grade codes and ranks come with the seats; departments carry a stable tint.
    expect(ceo).toMatchObject({ gradeCode: 'C-SUITE', gradeRank: 0 });
    expect(chart.departments.length).toBeGreaterThan(3);
    expect(chart.departments.every((d) => d.tint >= 1 && d.tint <= 8)).toBe(true);
  });

  it('trims a department-scoped user to their seats and shows the line upward as context only', async () => {
    const chart = await as('manager', (s) => orgChartAsOf(s, { asOf: '2025-01-01' }));
    const mine = chart.nodes
      .filter((n) => !n.context)
      .map((n) => n.code)
      .sort();
    expect(mine).toEqual(['POS-0004', 'POS-0005', 'POS-0006', 'POS-0007']);
    expect(chart.restricted).toBe(true);
    const context = chart.nodes.filter((n) => n.context);
    expect(context.map((n) => n.code)).toEqual(['POS-0001']);
    // The context seat gives no person, and other departments' seats do not appear at all.
    expect(context[0]!.holderName).toBeNull();
    expect(chart.nodes.some((n) => n.code === 'POS-0002')).toBe(false);
    expect(chart.departments.map((d) => d.id)).not.toContain(t.id('department:HR'));
    // It is still one tree: the head's line leads up to the context seat.
    const tree = buildTree(chart.nodes);
    expect(tree.roots).toHaveLength(1);
    // Unrelated users with no organisation permission get nothing.
    expect(await errorOf(as('interviewer', (s) => orgChartAsOf(s)))).toBeInstanceOf(
      AccessDeniedError,
    );
  });

  it('marks a seat whose line change waits for approval, and updates once it is approved', async () => {
    const eng = await seat('POS-0004');
    const designer = await seat('POS-0007');
    const hrHead = await seat('POS-0002');
    expect(
      wouldLoop(
        buildTree((await as('hradmin', (s) => orgChartAsOf(s, { asOf: '2025-03-01' }))).nodes),
        eng,
        designer,
      ),
    ).toBe(true);
    const proposed = await as('hradmin', (s) =>
      proposeChange(s, {
        kind: 'reporting_line',
        positionId: designer,
        effectiveFrom: '2025-04-01',
        reason: 'Dotted into HR for the pilot',
        values: { reportsToPositionId: hrHead },
      }),
    );
    const waiting = await as('hradmin', (s) => orgChartAsOf(s, { asOf: '2025-03-01' }));
    const node = waiting.nodes.find((n) => n.id === designer)!;
    expect(node.parentId).toBe(eng);
    expect(node.pending).toMatchObject({
      requestId: proposed.request.id,
      approvalRequestId: proposed.approvalRequestId,
      kind: 'reporting_line',
      effectiveFrom: '2025-04-01',
      newParentId: hrHead,
    });
    // Nobody can approve their own change.
    expect(
      await errorOf(as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    await as('admin', (s) => approveRequest(s, proposed.approvalRequestId));
    const after = await as('hradmin', (s) => orgChartAsOf(s, { asOf: '2025-04-01' }));
    expect(after.nodes.find((n) => n.id === designer)).toMatchObject({
      parentId: hrHead,
      pending: null,
      inferred: false,
    });
    // As of the day before, the old line still shows.
    const before = await as('hradmin', (s) => orgChartAsOf(s, { asOf: '2025-03-31' }));
    expect(before.nodes.find((n) => n.id === designer)!.parentId).toBe(eng);
  });

  it('refuses a reporting line that would make a seat report to itself through the line', async () => {
    const eng = await seat('POS-0004');
    const junior = await seat('POS-0005');
    const error = await errorOf(
      as('hradmin', (s) =>
        proposeChange(s, {
          kind: 'reporting_line',
          positionId: eng,
          effectiveFrom: '2025-05-01',
          values: { reportsToPositionId: junior },
        }),
      ),
    );
    expect(error).toMatchObject({ code: 'errors.org.reportsToLoop' });
  });

  describe('hire for this seat', () => {
    it('pre-fills a requisition from a vacant seat, as a new seat', async () => {
      const vacant = (await as('hradmin', (s) => positionsAsOf(s, { asOf: '2025-01-01' }))).find(
        (p) => p.vacant,
      )!;
      await as('hradmin', (s) =>
        saveJobDescription(s, vacant.positionId, {
          summary: 'Designs the string layouts.',
          responsibilities: ['Layouts', 'Reviews'],
          requirements: 'B.E. electrical',
        }),
      );
      const draft = await as('hradmin', (s) =>
        requisitionDraftFromPosition(s, vacant.positionId, '2025-02-01'),
      );
      expect(draft).toMatchObject({
        positionId: vacant.positionId,
        code: vacant.code,
        title: vacant.title,
        kind: 'new_seat',
        previousHolderLeftOn: null,
        previousHolderMovedOn: null,
        department: { id: vacant.departmentId },
        grade: { id: vacant.gradeId },
        jobDescription: { summary: 'Designs the string layouts.', version: 1 },
      });
      expect(draft.legalEntity?.id).toBe(vacant.legalEntityId);
      expect(draft.reportsTo?.positionId).toBe(vacant.reportsToPositionId);
      expect(draft.jobDescription?.responsibilities).toEqual(['Layouts', 'Reviews']);
    });

    it('calls a seat a replacement when a previous holder left', async () => {
      const iyer = await seat('POS-0003');
      const [emp] = await t.client.db.query.employments.findMany({
        where: (e, { eq }) => eq(e.positionId, iyer),
      });
      await as('hradmin', (s) =>
        endEmployment(s, emp!.id, { endDate: '2025-06-30', reason: 'resigned' }),
      );
      const draft = await as('hradmin', (s) => requisitionDraftFromPosition(s, iyer, '2025-07-15'));
      expect(draft.kind).toBe('replacement');
      expect(draft.previousHolderLeftOn).toBe('2025-06-30');
      expect(draft.previousHolderMovedOn).toBeNull();
      // Nothing about the person who left.
      expect(JSON.stringify(draft)).not.toContain('Rohan');
    });

    it('refuses a seat somebody holds, a frozen seat, and a seat out of scope', async () => {
      const held = await seat('POS-0004');
      expect(await errorOf(as('hradmin', (s) => requisitionDraftFromPosition(s, held)))).toEqual(
        expect.objectContaining({ code: 'errors.org.chart.notVacant' }),
      );
      const frozen = (await as('hradmin', (s) => positionsAsOf(s, { asOf: '2025-01-01' }))).find(
        (p) => p.status === 'frozen',
      )!;
      expect(
        await errorOf(as('hradmin', (s) => requisitionDraftFromPosition(s, frozen.positionId))),
      ).toBeInstanceOf(ValidationError);
      // A department-scoped manager cannot draft for another department's seat.
      const hrSeat = (await as('hradmin', (s) => positionsAsOf(s, { asOf: '2025-01-01' }))).find(
        (p) => p.vacant && p.departmentId === t.id('department:HR'),
      );
      if (hrSeat) {
        expect(
          await errorOf(as('manager', (s) => requisitionDraftFromPosition(s, hrSeat.positionId))),
        ).toBeInstanceOf(NotFoundError);
      }
    });
  });

  it('adds up the headcount plan from the same seats the chart shows', async () => {
    const asOf = '2025-01-01';
    const seats = await as('hradmin', (s) => positionsAsOf(s, { asOf }));
    const plan = await as('hradmin', (s) => headcountAsOf(s, { asOf }));
    const active = seats.filter((p) => p.status === 'active');
    const planned = seats.filter((p) => p.status === 'planned');
    expect(plan.plan.total.approved).toBe(active.length + planned.length);
    expect(plan.plan.total.filled).toBe([...active, ...planned].filter((p) => p.filled).length);
    expect(plan.plan.total.open).toBe(plan.plan.total.approved - plan.plan.total.filled);
    expect(plan.plan.total.frozen).toBe(seats.filter((p) => p.status === 'frozen').length);
    for (const key of ['approved', 'filled', 'open', 'frozen'] as const) {
      expect(plan.plan.byDepartment.reduce((n, r) => n + r[key], 0)).toBe(plan.plan.total[key]);
      expect(plan.plan.byGrade.reduce((n, r) => n + r[key], 0)).toBe(plan.plan.total[key]);
    }
    // A department-scoped user gets only their department's figures.
    const mine = await as('manager', (s) => headcountAsOf(s, { asOf }));
    expect(mine.departments.map((d) => d.id)).toEqual([t.id('department:ENG')]);
    expect(mine.plan.total.approved).toBe(4);
  });

  // Last: it moves a holder twice, which the tests above would see.
  it('says a holder moved, not left, on the day they left each seat, after two moves', async () => {
    const seats = await as('hradmin', (s) => positionsAsOf(s, { asOf: '2025-01-01' }));
    const first = seats.find((n) => n.code === 'POS-0004')!;
    const vacant = seats.filter(
      (n) =>
        n.vacant &&
        n.status === 'active' &&
        n.legalEntityId === first.legalEntityId &&
        n.code !== 'POS-0003',
    );
    const second = vacant[0];
    expect(second).toBeDefined();
    const [emp] = await t.client.db.query.employments.findMany({
      where: (e, { eq }) => eq(e.positionId, first.positionId),
    });
    const move = (toPositionId: string, onDate: string) =>
      as('hradmin', (s) =>
        moveSeat(s, { employmentId: emp!.id, toPositionId, onDate, reason: 'Promoted' }),
      );
    await move(second!.positionId, '2025-08-01');
    // The next seat: any active seat of the same employer that is empty just before the second move.
    const third = (await as('hradmin', (s) => positionsAsOf(s, { asOf: '2026-02-28' }))).find(
      (n) =>
        n.vacant &&
        n.status === 'active' &&
        n.legalEntityId === first.legalEntityId &&
        n.positionId !== first.positionId &&
        n.positionId !== second!.positionId,
    );
    expect(third).toBeDefined();
    await move(third!.positionId, '2026-03-01');
    // The live row now starts on the second move; the first seat still says the first move.
    const draftFirst = await as('hradmin', (s) =>
      requisitionDraftFromPosition(s, first.positionId, '2026-03-15'),
    );
    expect(draftFirst).toMatchObject({
      kind: 'replacement',
      previousHolderMovedOn: '2025-08-01',
      previousHolderLeftOn: null,
    });
    const draftSecond = await as('hradmin', (s) =>
      requisitionDraftFromPosition(s, second!.positionId, '2026-03-15'),
    );
    expect(draftSecond).toMatchObject({
      kind: 'replacement',
      previousHolderMovedOn: '2026-03-01',
      previousHolderLeftOn: null,
    });
  });
});
