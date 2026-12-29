import { crc32, deflateSync } from 'node:zlib';
import { and, eq } from '@solarhr/db/orm';
import { expenseBills, expenseClaims } from '@solarhr/db';
import {
  addBill,
  chooseRoute,
  storedUpload,
  completeBillUpload,
  createClaim,
  decideLine,
  finishVerification,
  paySeparately,
  recordOriginals,
  rejectClaim,
  requestBillUpload,
  sendClaimBack,
  submitClaim,
  type BillInput,
  type PositionInput,
  stampPng,
} from '@solarhr/module-expenses';
import { addDays, addMonths } from '../clock';
import type { StoryContext } from '../context';
import { timeline } from '../timeline';
import { part, type Chapter } from './shared';

/*
 * Money out: expense claims at every stage, each made by the claimant through the claim screens'
 * services (bills typed, a receipt image uploaded through a signed address, submitted), checked at the
 * desk, decided by the reporting manager and paid by payroll. Two claims of the first history month
 * are approved with their originals in before that month's run, which pays them with the salary;
 * one is paid separately by bank transfer; the rest wait at each stage today. Expenses has no
 * advances yet, so the story has none.
 */

const VERIFIER = 'hrexec';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** "December 2026" for "2026-12". */
const monthName = (month: string) =>
  `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
const PAYER = 'payrollexec';

/** A small, plain PNG of a receipt-like page (the expenses browser tests' image): the same bytes each time. */
export function receiptPng(seed = 0): Buffer {
  const w = 240;
  const h = 360;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0xf2);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const line =
        y > 30 && y < 330 && (y - 30) % 18 < 6 && x > 24 && x < 216 - ((y * 7 + seed * 13) % 90);
      const v = line || y === 20 || y === 340 ? 0x2a : 0xf2;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = v;
      raw[o + 1] = v;
      raw[o + 2] = v;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

type Stage =
  | 'with_finance'
  | 'salary_paid'
  | 'paid_separately'
  | 'approved'
  | 'with_manager'
  | 'at_desk'
  | 'sent_back'
  | 'rejected'
  | 'draft';

interface ClaimPlan {
  who: string;
  manager: string;
  purpose: string;
  /**
   * 'first' = the first month of the history (paid with its salary), 'second' = the next, 'now' =
   * this week; 'month' = one claim each month (its purpose names the month), paid by today, so the
   * month's payments are never empty.
   */
  when: 'first' | 'second' | 'now' | 'month';
  stage: Stage;
  bills: Omit<BillInput, 'billDate'>[];
}

const CLAIMS: ClaimPlan[] = [
  // One a month: the manager's client visits, paid by bank transfer within the month.
  {
    who: 'manager',
    manager: 'director',
    purpose: 'Client site visits',
    when: 'month',
    stage: 'paid_separately',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cabs to the client sites',
        amountPaise: 165_000n,
      },
    ],
  },
  // Each sign-in that approves or pays has a claim of their own in the history, paid.
  {
    who: 'hradmin',
    manager: 'director',
    purpose: 'Campus hiring day at the engineering college',
    when: 'second',
    stage: 'paid_separately',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab to the college and back',
        amountPaise: 110_000n,
      },
    ],
  },
  {
    who: 'hrexec',
    manager: 'hradmin',
    purpose: 'Printing of joining kits',
    when: 'second',
    stage: 'paid_separately',
    bills: [
      {
        categoryCode: 'OFFICE',
        vendor: 'Demo Stationers',
        description: 'Joining kit folders and forms',
        amountPaise: 75_000n,
      },
    ],
  },
  {
    who: 'payrollexec',
    manager: 'director',
    purpose: 'Visit to the bank branch for the salary account',
    when: 'second',
    // Approved and waiting to be paid: payroll approved it as finance, and an approver never pays;
    // the payroll executive does not pay their own claim.
    stage: 'approved',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab to the bank branch',
        amountPaise: 55_000n,
      },
    ],
  },
  {
    who: 'director',
    manager: 'payroll',
    purpose: 'Project review at the Jodhpur site',
    when: 'second',
    stage: 'paid_separately',
    bills: [
      {
        categoryCode: 'LODGING',
        vendor: 'Demo Lodge',
        description: 'One night near the site',
        amountPaise: 320_000n,
      },
    ],
  },
  {
    who: 'employee',
    manager: 'manager',
    purpose: 'Site visit to the Nashik rooftop project',
    when: 'first',
    stage: 'salary_paid',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab to the site and back',
        amountPaise: 140_000n,
      },
      {
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Lunch at the site',
        amountPaise: 45_000n,
      },
    ],
  },
  {
    who: 'interviewer',
    manager: 'manager',
    purpose: 'Design review at the Ahmedabad branch',
    when: 'first',
    stage: 'salary_paid',
    bills: [
      {
        categoryCode: 'LODGING',
        vendor: 'Demo Lodge',
        description: 'One night near the branch',
        amountPaise: 260_000n,
      },
      {
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Dinner during the review',
        amountPaise: 60_000n,
      },
    ],
  },
  {
    who: 'itsupport',
    manager: 'director',
    purpose: 'Replacement charger for a site laptop',
    when: 'second',
    stage: 'paid_separately',
    bills: [
      {
        categoryCode: 'OFFICE',
        vendor: 'Demo Electronics',
        description: 'Laptop charger',
        amountPaise: 180_000n,
      },
    ],
  },
  {
    who: 'officeadmin',
    manager: 'director',
    purpose: 'Courier and stationery for the office',
    when: 'now',
    stage: 'approved',
    bills: [
      {
        categoryCode: 'OFFICE',
        vendor: 'Demo Stationers',
        description: 'Files and printer paper',
        amountPaise: 95_000n,
      },
    ],
  },
  {
    who: 'officeadmin',
    manager: 'director',
    purpose: 'Site audit trip to the Nashik rooftop',
    when: 'now',
    stage: 'with_finance',
    bills: [
      {
        categoryCode: 'LODGING',
        vendor: 'Demo Lodge',
        description: 'Two nights near the site',
        amountPaise: 480_000n,
      },
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cabs between the lodge and the site',
        amountPaise: 120_000n,
      },
    ],
  },
  {
    who: 'employee',
    manager: 'manager',
    purpose: 'Cab to the client office in Hinjewadi',
    when: 'now',
    stage: 'with_manager',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab to the client and back',
        amountPaise: 85_000n,
      },
    ],
  },
  {
    who: 'interviewer',
    manager: 'manager',
    purpose: 'Lunch with the module vendor team',
    when: 'now',
    stage: 'at_desk',
    bills: [
      {
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Working lunch',
        amountPaise: 70_000n,
      },
    ],
  },
  {
    who: 'itsupport',
    manager: 'director',
    purpose: 'Meal during the night server move',
    when: 'now',
    stage: 'sent_back',
    bills: [
      {
        categoryCode: 'MEALS',
        vendor: 'Demo Cafe',
        description: 'Dinner during the move',
        amountPaise: 40_000n,
      },
    ],
  },
  {
    who: 'manager',
    manager: 'director',
    purpose: 'Taxi home after the late design review',
    when: 'now',
    stage: 'rejected',
    bills: [
      {
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab home',
        amountPaise: 65_000n,
      },
    ],
  },
  {
    who: 'officeadmin',
    manager: 'director',
    purpose: 'Plants for the reception',
    when: 'now',
    stage: 'draft',
    bills: [
      {
        categoryCode: 'OFFICE',
        vendor: 'Demo Nursery',
        description: 'Two potted plants',
        amountPaise: 120_000n,
      },
    ],
  },
];

/**
 * `own` is what the receipt is of (claim, day, line). It goes into the file: `seed` starts again at
 * every release, and the same file on two bills is a bill claimed twice. The one such bill the story
 * means to show is in `bill-photos.ts`.
 */
/** Invented places in and around Pune where a receipt was photographed. */
const PLACES = [
  { lat: 18.5204, lng: 73.8567 },
  { lat: 18.5912, lng: 73.7389 },
  { lat: 18.5074, lng: 73.8077 },
  { lat: 18.5642, lng: 73.9143 },
];

/** Where the receipt was uploaded from, as a phone would say it. */
const placeOf = (seed: number): PositionInput => ({
  state: 'recorded',
  ...PLACES[seed % PLACES.length]!,
  accuracyM: 12 + (seed % 5) * 4,
});

async function attach(ctx: StoryContext, who: string, billId: string, seed: number, own: string) {
  const bytes = stampPng(receiptPng(seed), own);
  const ticket = await ctx.as(who, (s) =>
    requestBillUpload(s, billId, {
      fileName: 'receipt.png',
      mediaType: 'image/png',
      sizeBytes: bytes.length,
    }),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`receipt upload refused by the storage (${response.status})`);
  storedUpload(
    await ctx.as(who, (s) => completeBillUpload(s, billId, ticket.intentId, {}, placeOf(seed))),
  );
}

async function verifyAll(ctx: StoryContext, claimId: string, verifier: string, at: Date) {
  const bills = await ctx.db
    .select({ id: expenseBills.id })
    .from(expenseBills)
    .where(eq(expenseBills.claimId, claimId));
  for (const bill of bills)
    await ctx.as(verifier, (s) => decideLine(s, bill.id, { decision: 'accept' }));
  await ctx.as(verifier, (s) => finishVerification(s, claimId, { now: at }));
}

export const expensesChapter: Chapter = {
  key: 'expenses',
  statementBudget: 2990,
  dependsOn: ['people'],
  order: ['claims added', 'claims kept'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    let seed = 0;
    for (const planned of CLAIMS) {
      if (!(await ctx.hasUser(planned.who))) continue;
      const plan =
        planned.when === 'month'
          ? { ...planned, purpose: `${planned.purpose}, ${monthName(ctx.clock.month)}` }
          : planned;
      const userId = await ctx.userId(plan.who);
      const [existing] = await ctx.db
        .select({ id: expenseClaims.id })
        .from(expenseClaims)
        .where(
          and(
            eq(expenseClaims.orgId, ctx.orgId),
            eq(expenseClaims.purpose, plan.purpose),
            eq(expenseClaims.createdBy, userId),
          ),
        );
      if (existing) {
        tally.add('claims kept');
        continue;
      }
      const month = plan.when === 'first' ? line.start : addMonths(line.start, 1);
      const recent = plan.when === 'now' || plan.when === 'month';
      const billDate = recent
        ? addDays(ctx.today, -3)
        : `${month}-${plan.when === 'first' ? '06' : '09'}`;
      // This month's claim was sent two days ago and decided yesterday; it is paid today.
      const submitted =
        plan.when === 'now'
          ? ctx.clock.now
          : ctx.clock.at(addDays(billDate, plan.when === 'month' ? 1 : 2), '10:00');
      const decided =
        plan.when === 'now'
          ? ctx.clock.now
          : ctx.clock.at(addDays(billDate, plan.when === 'month' ? 2 : 5), '12:00');
      // Nobody pays their own claim.
      const payer = plan.who === PAYER ? 'payroll' : PAYER;
      const paidOn = plan.when === 'month' ? ctx.today : addDays(billDate, 7);
      ctx.clock.pin(submitted);
      await part(tally, `the claim "${plan.purpose}"`, async () => {
        const claim = await ctx.as(plan.who, (s) => createClaim(s, { purpose: plan.purpose }));
        for (const [line, bill] of plan.bills.entries()) {
          // The claim made every month has a bill number of its month.
          const billNumber = plan.when === 'month' ? `DC-${ctx.clock.month}` : bill.billNumber;
          const view = await ctx.as(plan.who, (s) =>
            addBill(s, claim.id, { ...bill, billDate, ...(billNumber ? { billNumber } : {}) }),
          );
          const own = `${plan.purpose} ${billDate} ${line}`;
          await attach(ctx, plan.who, view.id, (seed += 1), own);
        }
        tally.add('claims added');
        if (plan.stage === 'draft') return;
        await ctx.as(plan.who, (s) => submitClaim(s, claim.id, { now: submitted }));
        const verifier = plan.who === VERIFIER ? 'payroll' : VERIFIER;
        if (plan.stage === 'at_desk') return;
        ctx.clock.pin(decided);
        if (plan.stage === 'sent_back') {
          await ctx.as(verifier, (s) =>
            sendClaimBack(s, claim.id, 'Please add the bill number from the restaurant receipt.'),
          );
          return;
        }
        if (plan.stage === 'rejected') {
          await ctx.as(verifier, (s) =>
            rejectClaim(
              s,
              claim.id,
              'A cab home after work is not a business expense under the policy.',
            ),
          );
          return;
        }
        await verifyAll(ctx, claim.id, verifier, decided);
        if (plan.stage === 'with_manager') return;
        if (plan.stage === 'with_finance') {
          // Above the finance threshold: the manager approves, payroll (finance) still has to.
          const request = await ctx.requestOf('expenses.claim', claim.id);
          if (request) await ctx.approve(request.id, plan.manager, decided);
          return;
        }
        await ctx.approveAll(
          'expenses.claim',
          claim.id,
          [plan.manager, 'payroll', 'director'],
          decided,
        );
        if (plan.stage === 'approved') return;
        // Originals come in by the fifth day; this month's claim, on the day it was decided.
        const received = plan.when === 'month' ? addDays(ctx.today, -1) : addDays(billDate, 5);
        await ctx.as(payer, (s) =>
          recordOriginals(s, claim.id, {
            receivedOn: received > ctx.today ? ctx.today : received,
          }),
        );
        if (plan.stage === 'salary_paid') {
          await ctx.as(payer, (s) => chooseRoute(s, claim.id, 'salary'));
          return;
        }
        await ctx.as(payer, (s) => chooseRoute(s, claim.id, 'separate'));
        const paidAt = plan.when === 'month' ? ctx.clock.now : ctx.clock.at(paidOn, '15:00');
        ctx.clock.pin(paidAt);
        await ctx.as(payer, (s) =>
          paySeparately(
            s,
            {
              claimIds: [claim.id],
              paidOn,
              mode: 'bank_transfer',
              reference: `UTR-DEMO-EXP-${billDate.replaceAll('-', '')}-${seed}`,
            },
            { now: paidAt },
          ),
        );
      });
    }
  },
};
