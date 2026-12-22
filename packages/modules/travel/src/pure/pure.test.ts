import { describe, expect, it } from 'vitest';
import {
  advanceLimit,
  allowanceLines,
  entitlementFlags,
  estimateTrip,
  isStale,
  normCity,
  positionOf,
  refusePayment,
  routeIssues,
  settle,
  stays,
  type ActualBill,
  type Entitlement,
  type Leg,
} from './index';

const rupees = (n: number) => BigInt(n) * 100n;

/** INVENTED entitlement: hotel and allowance by city class, train up to AC 3-tier, no air. */
const ent: Entitlement = {
  classAllowed: (mode, cls) =>
    (mode === 'train' && ['sleeper', 'ac_3'].includes(cls)) || (mode === 'bus' && cls === 'seater'),
  hotelCapPaise: (c) => rupees(c === 'A' ? 4000 : c === 'B' ? 3000 : 2000),
  allowancePaise: (c) => rupees(c === 'A' ? 1000 : c === 'B' ? 800 : 600),
};

const leg = (n: number, over: Partial<Leg>): Leg => ({
  legNo: n,
  fromCity: 'Pune',
  toCity: 'Jaipur',
  departOn: '2026-10-10',
  mode: 'train',
  travelClass: 'ac_3',
  isReturn: false,
  fareEstimatePaise: rupees(2000),
  hotelPerNightPaise: 0n,
  cityClass: 'B',
  ...over,
});

/** Pune → Jaipur (10 Oct), Jaipur → Delhi (12 Oct), Delhi → Pune (13 Oct, the way back). */
const route: Leg[] = [
  leg(1, { hotelPerNightPaise: rupees(2800) }),
  leg(2, {
    fromCity: 'Jaipur',
    toCity: 'Delhi',
    departOn: '2026-10-12',
    cityClass: 'A',
    hotelPerNightPaise: rupees(4500),
    fareEstimatePaise: rupees(1500),
  }),
  leg(3, {
    fromCity: 'Delhi',
    toCity: 'Pune',
    departOn: '2026-10-13',
    isReturn: true,
    cityClass: 'B',
    fareEstimatePaise: rupees(2500),
  }),
];

describe('stays and allowance', () => {
  it('counts nights and days from the dates, the day of the way back with the last stay', () => {
    const list = stays(route);
    expect(list.map((s) => [s.legNo, s.nights, s.days])).toEqual([
      [1, 2, 2],
      [2, 1, 2],
    ]);
  });

  it('prices the allowance by city class, to the paisa', () => {
    const lines = allowanceLines(stays(route), ent);
    expect(lines.map((l) => l.amountPaise)).toEqual([rupees(800) * 2n, rupees(1000) * 2n]);
  });

  it('follows the days actually travelled', () => {
    const list = stays(route, { startOn: '2026-10-11', returnOn: '2026-10-14' });
    expect(list.map((s) => [s.from, s.until, s.nights, s.days])).toEqual([
      ['2026-10-11', '2026-10-12', 1, 1],
      ['2026-10-12', '2026-10-14', 2, 3],
    ]);
  });

  it('is the same for any city spelling', () => {
    expect(normCity('  New   Delhi ')).toBe('new delhi');
  });
});

describe('the estimate', () => {
  it('adds fares, hotel nights and allowance', () => {
    const e = estimateTrip(route, ent);
    expect(e.faresPaise).toBe(rupees(2000 + 1500 + 2500));
    expect(e.hotelPaise).toBe(rupees(2800) * 2n + rupees(4500));
    expect(e.allowancePaise).toBe(rupees(1600 + 2000));
    expect(e.totalPaise).toBe(e.faresPaise + e.hotelPaise + e.allowancePaise);
  });

  it('flags a mode, a class and a hotel above the entitlement, with the amount over', () => {
    const flags = entitlementFlags(
      [
        leg(1, { mode: 'air', travelClass: 'economy', hotelPerNightPaise: rupees(3500) }),
        leg(2, { fromCity: 'Jaipur', toCity: 'Pune', departOn: '2026-10-12', isReturn: true }),
      ],
      ent,
    );
    expect(flags).toEqual([
      { code: 'mode_class', legNo: 1 },
      { code: 'hotel_cap', legNo: 1, overPaise: rupees(500) * 2n },
    ]);
  });

  it('flags nothing inside the entitlement', () => {
    expect(
      entitlementFlags(
        route.map((l) => ({ ...l, hotelPerNightPaise: 0n })),
        ent,
      ),
    ).toEqual([]);
  });
});

describe('route checks', () => {
  it('wants a way back, last, once, in date order', () => {
    // The legs are taken in the order of their numbers, so a test reorders by renumbering.
    const inOrder = (list: Leg[]) => list.map((l, i) => ({ ...l, legNo: i + 1 }));
    expect(routeIssues(route, 12)).toEqual([]);
    expect(routeIssues(route.slice(0, 2), 12).map((i) => i.code)).toEqual(['noReturn']);
    expect(routeIssues(inOrder([route[2]!, route[0]!]), 12).map((i) => i.code)).toContain(
      'returnNotLast',
    );
    expect(
      routeIssues(inOrder([route[1]!, route[0]!, route[2]!]), 12).map((i) => i.code),
    ).toContain('dateOrder');
    expect(routeIssues([], 12)).toEqual([{ code: 'noLegs' }]);
  });
});

describe('the advance', () => {
  it('is a whole-number percent of the estimate, rounded down to the paisa', () => {
    expect(advanceLimit(1_234_567n, 80)).toBe(987_653n);
    expect(advanceLimit(1_000_000n, 100)).toBe(1_000_000n);
    expect(advanceLimit(1_000_000n, 0)).toBe(0n);
  });

  it('goes stale after the limit', () => {
    expect(isStale('2026-09-01', '2026-10-01', 30)).toBe(false);
    expect(isStale('2026-09-01', '2026-10-02', 30)).toBe(true);
    expect(isStale('2026-01-01', '2026-10-02', 0)).toBe(false);
  });
});

const bill = (n: number, over: Partial<ActualBill>): ActualBill => ({
  billId: `bill-${n}`,
  lineNo: n,
  categoryKind: 'other',
  claimedPaise: rupees(100),
  acceptedPaise: rupees(100),
  facts: null,
  ...over,
});

const base = {
  legs: route,
  approvedFlags: [],
  ent,
  actual: {},
  cancelled: false,
};

describe('settlement: paid to the person', () => {
  it('counts approved bills and the allowance against the advance', () => {
    const z = settle({
      ...base,
      advancePaise: rupees(5000),
      bills: [
        bill(1, {
          categoryKind: 'fare',
          claimedPaise: rupees(2100),
          acceptedPaise: rupees(2000),
          facts: { kind: 'fare', mode: 'train', travelClass: 'ac_3' },
        }),
        bill(2, {
          categoryKind: 'stay',
          claimedPaise: rupees(5000),
          acceptedPaise: rupees(5000),
          facts: {
            kind: 'stay',
            city: 'Jaipur',
            checkIn: '2026-10-10',
            checkOut: '2026-10-12',
            cityClass: 'B',
          },
        }),
        bill(3, { claimedPaise: rupees(300), acceptedPaise: rupees(300) }),
      ],
    });
    // The hotel is capped at 2 nights × 3000 = 6000: 5000 is within it.
    expect(z.billsPaise).toBe(rupees(2000 + 5000 + 300));
    expect(z.allowancePaise).toBe(rupees(3600));
    expect(z.actualsPaise).toBe(rupees(10_900));
    expect(z.balancePaise).toBe(rupees(5900));
    expect(z.actualsPaise).toBe(z.billsPaise + z.allowancePaise);
    expect(z.balancePaise).toBe(z.actualsPaise - z.advancePaise);
  });
});

describe('settlement: recovered from the person', () => {
  it('goes negative when the advance was more than was spent', () => {
    const z = settle({
      ...base,
      advancePaise: rupees(9000),
      bills: [bill(1, { claimedPaise: rupees(1234), acceptedPaise: rupees(1234) })],
    });
    expect(z.actualsPaise).toBe(rupees(1234) + rupees(3600));
    expect(z.balancePaise).toBe(rupees(1234) + rupees(3600) - rupees(9000));
    expect(z.balancePaise < 0n).toBe(true);
  });

  it('a cancelled trip earns no allowance: the whole advance comes back', () => {
    const z = settle({ ...base, cancelled: true, advancePaise: rupees(4000), bills: [] });
    expect(z.allowancePaise).toBe(0n);
    expect(z.balancePaise).toBe(-rupees(4000));
  });
});

describe('settlement: entitlement line by line', () => {
  it('caps a hotel at the cap of the city class times the nights', () => {
    const z = settle({
      ...base,
      advancePaise: 0n,
      bills: [
        bill(1, {
          categoryKind: 'stay',
          claimedPaise: rupees(9000),
          acceptedPaise: rupees(9000),
          facts: {
            kind: 'stay',
            city: 'Jaipur',
            checkIn: '2026-10-10',
            checkOut: '2026-10-12',
            cityClass: 'B',
          },
        }),
      ],
    });
    expect(z.lines[0]).toMatchObject({
      result: 'capped',
      limitPaise: rupees(6000),
      payablePaise: rupees(6000),
    });
  });

  it('counts a hotel above the cap up to what the approved exception said', () => {
    const z = settle({
      ...base,
      approvedFlags: [{ code: 'hotel_cap', legNo: 2, overPaise: rupees(500) }],
      advancePaise: 0n,
      bills: [
        bill(1, {
          categoryKind: 'stay',
          claimedPaise: rupees(5000),
          acceptedPaise: rupees(5000),
          facts: {
            kind: 'stay',
            city: 'delhi',
            checkIn: '2026-10-12',
            checkOut: '2026-10-13',
            cityClass: 'A',
          },
        }),
      ],
    });
    // Approved at 4500 a night for Delhi; one night; the bill is 5000.
    expect(z.lines[0]).toMatchObject({ result: 'capped', payablePaise: rupees(4500) });
  });

  it('counts nothing for a fare of a class the grade may not use, unless the request had that exception', () => {
    const fare = bill(1, {
      categoryKind: 'fare',
      claimedPaise: rupees(7000),
      acceptedPaise: rupees(7000),
      facts: { kind: 'fare', mode: 'air', travelClass: 'economy' },
    });
    expect(settle({ ...base, advancePaise: 0n, bills: [fare] }).lines[0]).toMatchObject({
      result: 'not_entitled',
      payablePaise: 0n,
    });
    const airRoute = route.map((l) =>
      l.legNo === 1
        ? { ...l, mode: 'air', travelClass: 'economy', fareEstimatePaise: rupees(6000) }
        : l,
    );
    const covered = settle({
      ...base,
      legs: airRoute,
      approvedFlags: [{ code: 'mode_class', legNo: 1 }],
      advancePaise: 0n,
      bills: [fare],
    });
    expect(covered.lines[0]).toMatchObject({ result: 'capped', payablePaise: rupees(6000) });
  });

  it('counts a fare or a hotel with no facts for nothing until it has them', () => {
    const z = settle({
      ...base,
      advancePaise: 0n,
      bills: [
        bill(1, { categoryKind: 'stay', claimedPaise: rupees(900), acceptedPaise: rupees(900) }),
      ],
    });
    expect(z.lines[0]).toMatchObject({ result: 'facts_missing', payablePaise: 0n });
  });

  it('counts only nights the route spent in the city, and each night once, whatever the bill claims', () => {
    const stay = (n: number, checkIn: string, checkOut: string) =>
      bill(n, {
        categoryKind: 'stay',
        claimedPaise: rupees(40_000),
        acceptedPaise: rupees(40_000),
        facts: { kind: 'stay', city: 'Jaipur', checkIn, checkOut, cityClass: 'B' },
      });
    // Fourteen nights typed for a trip with two nights in Jaipur: two nights of cap, not fourteen.
    const long = settle({
      ...base,
      advancePaise: 0n,
      bills: [stay(1, '2026-10-10', '2026-10-24')],
    });
    expect(long.lines[0]).toMatchObject({ result: 'capped', payablePaise: rupees(6000) });
    // The same nights in three bills: the first takes them, the others count for nothing.
    const split = settle({
      ...base,
      advancePaise: 0n,
      bills: [1, 2, 3].map((n) => stay(n, '2026-10-10', '2026-10-12')),
    });
    expect(split.billsPaise).toBe(rupees(6000));
  });

  it('counts a rejected bill as nothing', () => {
    const z = settle({
      ...base,
      advancePaise: 0n,
      bills: [bill(1, { claimedPaise: rupees(900), acceptedPaise: 0n })],
    });
    expect(z.billsPaise).toBe(0n);
  });
});

describe('a bill moved to another category after it was described', () => {
  it('counts for nothing until its facts fit the category', () => {
    const z = settle({
      ...base,
      advancePaise: 0n,
      bills: [bill(1, { categoryKind: 'stay', facts: { kind: 'other' } })],
    });
    expect(z.lines[0]).toMatchObject({ result: 'facts_missing', payablePaise: 0n });
  });
});

describe('payments reconcile to the paisa', () => {
  it('is settled exactly at zero, after a balance paid in parts', () => {
    let position = positionOf(rupees(5900), []);
    expect(position.outstandingPaise).toBe(rupees(5900));
    position = positionOf(rupees(5900), [{ kind: 'balance', amountPaise: rupees(5000) }]);
    expect(position.outstandingPaise).toBe(rupees(900));
    position = positionOf(rupees(5900), [
      { kind: 'balance', amountPaise: rupees(5000) },
      { kind: 'balance', amountPaise: rupees(900) },
    ]);
    expect(position.outstandingPaise).toBe(0n);
  });

  it('recovers a negative balance by repayment and payroll together', () => {
    const balance = -rupees(4165);
    const position = positionOf(balance, [
      { kind: 'repayment', amountPaise: rupees(1000) },
      { kind: 'payroll', amountPaise: rupees(3165) },
    ]);
    expect(position.outstandingPaise).toBe(-rupees(0) + 0n);
    expect(position.recoveredPaise).toBe(rupees(4165));
  });

  it('refuses a payment that is too much, nothing, or goes the wrong way', () => {
    expect(refusePayment('balance', rupees(100), rupees(99))).toBe('tooMuch');
    expect(refusePayment('balance', 0n, rupees(99))).toBe('nothing');
    expect(refusePayment('balance', rupees(1), -rupees(99))).toBe('wrongWay');
    expect(refusePayment('repayment', rupees(1), rupees(99))).toBe('wrongWay');
    expect(refusePayment('repayment', rupees(100), -rupees(99))).toBe('tooMuch');
    expect(refusePayment('payroll', rupees(99), -rupees(99))).toBeNull();
    expect(refusePayment('balance', rupees(99), rupees(99))).toBeNull();
  });
});
