import { describe, expect, it } from 'vitest';
import { applicationToHire, journeyOf, stageConversion } from './conversion';
import { costPerHire } from './cost';
import { daysBetween, median, type ApplicationFact, type RequisitionFact } from './model';
import { offerAcceptance, outcomeOf } from './offers';
import { buildReport, listOf, type ReportFacts } from './report';
import { sourceQuality } from './sources';
import { heldDays, hireOf, timeToFill, timeToJoin } from './time';

/* The definitions of REC-14, one case per decision. Invented data, plain days. */

const year = { from: '2026-01-01', to: '2026-12-31' };

const req = (over: Partial<RequisitionFact> = {}): RequisitionFact => ({
  id: 'r1',
  state: 'approved',
  approvedOn: '2026-03-01',
  holds: [],
  ...over,
});

const offer = (over: Partial<NonNullable<ApplicationFact['offer']>> = {}) => ({
  state: 'sent',
  sentOn: '2026-03-20',
  acceptedOn: null,
  declinedOn: null,
  lapsedOn: null,
  withdrawnOn: null,
  ...over,
});

const accepted = (on: string, state = 'accepted') => offer({ state, acceptedOn: on });

const app = (over: Partial<ApplicationFact> = {}): ApplicationFact => ({
  id: 'a1',
  requisitionId: 'r1',
  sourceId: 'career',
  receivedOn: '2026-03-05',
  steps: [],
  firstInterviewOn: null,
  offer: null,
  joining: null,
  ...over,
});

/** Moves as `[kind, day]`, in order. */
const moves = (...list: [string, string][]) => list.map(([kind, on], at) => ({ kind, on, at }));

describe('dates and medians', () => {
  it('counts calendar days and takes the middle value', () => {
    expect(daysBetween('2026-02-27', '2026-03-02')).toBe(3);
    expect(median([])).toBeNull();
    expect(median([9, 1, 5])).toBe(5);
    expect(median([1, 4])).toBe(2.5);
  });
});

describe('time to fill', () => {
  it('runs from approval to the accepted offer, and time to join separately', () => {
    const a = app({
      offer: accepted('2026-03-31'),
      joining: { joinedOn: '2026-05-04', didNotJoin: false },
    });
    expect(timeToFill([req()], [a], year).rows).toMatchObject([
      { days: 30, heldDays: 0, approvedOn: '2026-03-01', endedOn: '2026-03-31' },
    ]);
    expect(timeToJoin([req()], [a], year).rows).toMatchObject([{ days: 64 }]);
  });

  it('pauses the clock while on hold, only for the part between approval and the end', () => {
    const holds = [
      { from: '2026-03-05', to: '2026-03-15' },
      { from: '2026-03-29', to: null },
    ];
    expect(heldDays(holds, '2026-03-01', '2026-03-31')).toBe(12);
    const measured = timeToFill([req({ holds })], [app({ offer: accepted('2026-03-31') })], year);
    expect(measured).toMatchObject({ medianDays: 18, rows: [{ heldDays: 12, days: 18 }] });
  });

  it('counts a requisition with several accepted offers once, at the earliest standing one', () => {
    const apps = [
      app({ id: 'late', offer: accepted('2026-04-20') }),
      app({ id: 'early', offer: accepted('2026-04-10') }),
    ];
    expect(timeToFill([req()], apps, year).rows).toMatchObject([
      { applicationId: 'early', days: 40 },
    ]);
  });

  it('keeps the first clock when an acceptance falls through and a later one stands', () => {
    const didNotJoin = app({
      id: 'first',
      offer: accepted('2026-03-21'),
      joining: { joinedOn: null, didNotJoin: true },
    });
    const withdrawn = app({ id: 'second', offer: accepted('2026-03-25', 'withdrawn') });
    expect(hireOf(req(), [didNotJoin, withdrawn])).toBeNull();
    const third = app({ id: 'third', offer: accepted('2026-04-30') });
    expect(timeToFill([req()], [didNotJoin, withdrawn, third], year).rows).toMatchObject([
      { applicationId: 'third', approvedOn: '2026-03-01', days: 60 },
    ]);
  });

  it('treats a seat hired again as a new requisition with its own clock', () => {
    const second = req({ id: 'r2', approvedOn: '2026-06-01' });
    const rows = timeToFill(
      [req({ state: 'filled' }), second],
      [
        app({ offer: accepted('2026-03-11') }),
        app({ id: 'a2', requisitionId: 'r2', offer: accepted('2026-06-21') }),
      ],
      year,
    ).rows;
    expect(rows.map((r) => [r.requisitionId, r.days])).toEqual([
      ['r2', 20],
      ['r1', 10],
    ]);
  });

  it('never counts a cancelled or closed requisition unless the person joined', () => {
    for (const state of ['cancelled', 'closed']) {
      const unjoined = app({ offer: accepted('2026-03-31') });
      expect(timeToFill([req({ state })], [unjoined], year)).toEqual({
        medianDays: null,
        rows: [],
      });
      const joined = app({
        offer: accepted('2026-03-31'),
        joining: { joinedOn: '2026-04-15', didNotJoin: false },
      });
      expect(timeToFill([req({ state })], [joined], year).rows).toHaveLength(1);
    }
  });

  it('takes the period from the acceptance day (join: the joining day), both ends included', () => {
    const a = app({
      offer: accepted('2026-03-31'),
      joining: { joinedOn: '2026-05-04', didNotJoin: false },
    });
    const march = { from: '2026-03-31', to: '2026-03-31' };
    expect(timeToFill([req()], [a], march).rows).toHaveLength(1);
    expect(timeToJoin([req()], [a], march).rows).toHaveLength(0);
    expect(timeToFill([req()], [a], { from: '2026-04-01', to: '2026-12-31' }).rows).toHaveLength(0);
  });

  it('ignores a requisition that was never approved', () => {
    const a = app({ offer: accepted('2026-03-31') });
    expect(timeToFill([req({ approvedOn: null })], [a], year).rows).toEqual([]);
  });
});

describe('stage conversion', () => {
  const stage = (apps: ApplicationFact[], kind: string, period = year) =>
    stageConversion(apps, period).find((s) => s.kind === kind)!;

  it('counts skipped stages as passed and says the median days of those who left', () => {
    const skipped = app({
      id: 'skip',
      steps: moves(['new', '2026-03-05'], ['interview', '2026-03-09']),
    });
    const waiting = app({ id: 'wait', steps: moves(['screening', '2026-03-07']) });
    const fresh = app({ id: 'fresh' });
    const all = [skipped, waiting, fresh];
    expect(stage(all, 'new')).toMatchObject({
      entered: ['skip', 'wait', 'fresh'],
      advanced: ['skip', 'wait'],
      medianDays: 3,
    });
    expect(stage(all, 'screening')).toMatchObject({
      entered: ['skip', 'wait'],
      advanced: ['skip'],
      conversion: 0.5,
      // The skipper never stood in screening, and the other one is still there.
      medianDays: null,
    });
  });

  it('is not changed by moving someone back, and adds up the days of both visits', () => {
    const a = app({
      receivedOn: '2026-03-01',
      steps: moves(
        ['screening', '2026-03-03'],
        ['interview', '2026-03-06'],
        ['screening', '2026-03-08'],
        ['interview', '2026-03-12'],
      ),
    });
    const journey = journeyOf(a);
    expect(journey.furthest).toBe(2);
    expect(journey.reachedOn).toEqual(['2026-03-01', '2026-03-03', '2026-03-06']);
    expect(stage([a], 'screening')).toMatchObject({
      entered: ['a1'],
      advanced: ['a1'],
      medianDays: 7,
    });
  });

  it('counts a rejected then revived application once, at the furthest stage ever reached', () => {
    const a = app({
      steps: moves(
        ['screening', '2026-03-07'],
        ['rejected', '2026-03-09'],
        ['screening', '2026-03-20'],
        ['interview', '2026-03-21'],
      ),
    });
    const screening = stage([a], 'screening');
    expect(screening).toMatchObject({ entered: ['a1'], advanced: ['a1'] });
    // Two days before the rejection, one after the revival; the eleven rejected days are not counted.
    expect(screening.medianDays).toBe(3);
    expect(stage([a], 'interview').entered).toEqual(['a1']);
  });

  it('counts one person on two requisitions as two applications', () => {
    const one = app({ id: 'one', steps: moves(['screening', '2026-03-07']) });
    const two = app({ id: 'two', requisitionId: 'r2' });
    expect(stage([one, two], 'new')).toMatchObject({ entered: ['one', 'two'], advanced: ['one'] });
  });

  it('takes the period from the day the stage was entered', () => {
    const a = app({ receivedOn: '2026-03-05', steps: moves(['screening', '2026-04-02']) });
    const april = { from: '2026-04-01', to: '2026-04-30' };
    expect(stage([a], 'new', april).entered).toEqual([]);
    expect(stage([a], 'screening', april).entered).toEqual(['a1']);
  });

  it('treats a person who joined as hired, and says how many applications were hired', () => {
    const hired = app({ joining: { joinedOn: '2026-05-01', didNotJoin: false } });
    const open = app({ id: 'a2' });
    expect(stage([hired, open], 'hired').entered).toEqual(['a1']);
    expect(applicationToHire([hired, open], year)).toEqual({
      received: ['a1', 'a2'],
      hired: ['a1'],
      rate: 0.5,
    });
  });
});

describe('offer acceptance', () => {
  const decided = [
    app({ id: 'yes', offer: accepted('2026-04-01') }),
    app({ id: 'no', offer: offer({ state: 'declined', declinedOn: '2026-04-02' }) }),
    app({ id: 'late', offer: offer({ state: 'expired', lapsedOn: '2026-04-03' }) }),
    app({ id: 'ours', offer: offer({ state: 'withdrawn', withdrawnOn: '2026-04-04' }) }),
    app({ id: 'open', offer: offer() }),
    app({
      id: 'never',
      offer: offer({ state: 'withdrawn', sentOn: null, withdrawnOn: '2026-04-04' }),
    }),
  ];

  it('is accepted of accepted, declined and lapsed; our own withdrawals are only listed', () => {
    expect(offerAcceptance(decided, year)).toEqual({
      rate: 1 / 3,
      accepted: ['yes'],
      declined: ['no'],
      lapsed: ['late'],
      withdrawn: ['ours'],
    });
  });

  it('keeps an offer lapsed when it is withdrawn afterwards, on the lapse day', () => {
    const tidied = offer({ state: 'withdrawn', lapsedOn: '2026-04-03', withdrawnOn: '2026-05-10' });
    expect(outcomeOf(tidied)).toEqual({ outcome: 'lapsed', on: '2026-04-03' });
  });

  it('keeps an offer withdrawn after acceptance as accepted', () => {
    expect(outcomeOf(accepted('2026-04-01', 'withdrawn'))).toEqual({
      outcome: 'accepted',
      on: '2026-04-01',
    });
  });

  it('takes the period from the decision day, and has no rate with nothing decided', () => {
    const second = { from: '2026-04-02', to: '2026-04-02' };
    expect(offerAcceptance(decided, second)).toMatchObject({ rate: 0, declined: ['no'] });
    expect(offerAcceptance(decided, { from: '2027-01-01', to: '2027-01-31' }).rate).toBeNull();
  });
});

describe('source quality', () => {
  it('counts each column by its own day, per source', () => {
    const apps = [
      app({
        id: 'a',
        receivedOn: '2026-03-05',
        firstInterviewOn: '2026-04-02',
        offer: accepted('2026-04-20'),
      }),
      app({ id: 'b', sourceId: 'agency', receivedOn: '2026-04-06' }),
    ];
    const april = sourceQuality(apps, { from: '2026-04-01', to: '2026-04-30' });
    expect(april).toMatchObject([
      { sourceId: 'agency', applications: ['b'], interviews: [], joiners: [] },
      {
        sourceId: 'career',
        applications: [],
        interviews: ['a'],
        offers: [],
        acceptance: { accepted: ['a'], rate: 1 },
      },
    ]);
    expect(sourceQuality(apps, { from: '2027-01-01', to: '2027-01-31' })).toEqual([]);
  });
});

describe('cost per hire', () => {
  const hires = timeToFill(
    [req(), req({ id: 'r2' })],
    [
      app({ offer: accepted('2026-03-31') }),
      app({ id: 'a2', requisitionId: 'r2', offer: accepted('2026-03-21') }),
    ],
    year,
  ).rows;

  it('divides the costs of the filled requisitions by the hires, in whole paise', () => {
    const measure = costPerHire(hires, [
      { requisitionId: 'r1', kind: 'job_board', amountPaise: 1_000_00n },
      { requisitionId: 'r1', kind: 'agency_fee', amountPaise: 1n },
      // Spent on a requisition nobody was hired into: not counted.
      { requisitionId: 'r3', kind: 'job_board', amountPaise: 9_999_00n },
    ]);
    expect(measure).toMatchObject({
      totalPaise: 100001n,
      perHirePaise: 50001n,
      withoutCost: 1,
      byKind: [
        { kind: 'agency_fee', totalPaise: 1n },
        { kind: 'job_board', totalPaise: 100000n },
        { kind: 'referral_bonus', totalPaise: 0n },
      ],
    });
  });

  it('has no average without a hire', () => {
    expect(costPerHire([], []).perHirePaise).toBeNull();
  });
});

describe('the lists behind the figures', () => {
  const facts: ReportFacts = {
    requisitions: [
      { ...req(), number: 'REQ/1', title: 'Engineer', departmentId: 'd1', department: 'Design' },
      {
        ...req({ id: 'r2' }),
        number: 'REQ/2',
        title: 'Planner',
        departmentId: 'd2',
        department: 'Sites',
      },
    ],
    applications: [
      app({ offer: accepted('2026-03-31') }),
      app({ id: 'a2', requisitionId: 'r2', offer: accepted('2026-03-21') }),
    ].map((a) => ({ ...a, number: a.id, name: a.id, candidateId: null, source: 'Career page' })),
    costs: [
      { requisitionId: 'r1', kind: 'job_board', amountPaise: 500n },
      { requisitionId: 'r1', kind: 'agency_fee', amountPaise: 4500n },
    ],
  };
  const report = buildReport(facts, year);
  const count = (pick: string) => listOf(report, pick)?.rows.length;

  it('lists exactly the rows each figure counted', () => {
    expect(count('timeToFill')).toBe(report.timeToFill.rows.length);
    expect(count('timeToFill:d2')).toBe(1);
    expect(count('cost')).toBe(2);
    expect(count('cost:job_board')).toBe(1);
    expect(count('cost:referral_bonus')).toBe(0);
    expect(listOf(report, 'cost:agency_fee')?.rows).toMatchObject([{ costPaise: '4500' }]);
    expect(count('cost:none')).toBe(report.cost.withoutCost);
    expect(count('stage:new:entered')).toBe(2);
    expect(count('acceptance:accepted')).toBe(2);
    expect(count('source:career:offers')).toBe(2);
    expect(listOf(report, 'stage:new:nothing')).toBeNull();
    expect(listOf(report, 'source:elsewhere:applications')).toBeNull();
  });

  it('is plain JSON with money as strings and no contact details', () => {
    const text = JSON.stringify(report);
    expect(JSON.parse(text)).toEqual(report);
    expect(report.cost.totalPaise).toBe('5000');
    expect(text).not.toMatch(/phone|email/i);
  });
});
