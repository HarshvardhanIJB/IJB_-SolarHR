import { and, eq } from '@solarhr/db/orm';
import { stampPng, storedUpload } from '@solarhr/module-expenses';
import { locations, pettyCashFloats, people } from '@solarhr/db';
import {
  CANCEL_ENTITY,
  FLOAT_CHANGE_ENTITY,
  REPLENISHMENT_ENTITY,
  VARIANCE_ENTITY,
  VOUCHER_ENTITY,
  closeDay,
  completeBillUpload,
  postDraft,
  proposeFloat,
  proposeTopUp,
  receiveCash,
  receiveReplenishment,
  requestBillUpload,
  requestCancel,
  requestReplenishment,
  saveDraft,
  type VoucherType,
} from '@solarhr/module-petty-cash';
import { addDays } from '../clock';
import type { StoryContext, Tally } from '../context';
import { receiptPng } from './expenses';
import { part, type Chapter } from './shared';

/*
 * Cash at two site offices: each float opened by accounts and approved by the director, vouchers
 * written by the custodian over the last week or so with a bill on some, days closed against a
 * count (one fifty rupees short, made good by the next count; one short enough for accounts to
 * review), a voucher entered twice and cancelled and a replenishment received. Left waiting: a
 * replenishment for one custodian to receive, a draft, and a top-up for the director. Nothing is
 * left in accounts' inbox: every package shares that demo login and its few places. Today is left
 * open, so the cash book has a day.
 */

const ACCOUNTS = 'payroll';
const DIRECTOR = 'director';

interface Entry {
  type?: VoucherType;
  party: string;
  purpose: string;
  category: string;
  paise: bigint;
  bill?: boolean;
}

const rupee = (amount: number) => BigInt(amount) * 100n;

/** The count that matches `paise`: rupees as one-rupee coins and the rest loose. */
const count = (paise: bigint) => ({ '100': Number(paise / 100n), '1': Number(paise % 100n) });

async function personIdOf(ctx: StoryContext, key: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.userId, await ctx.userId(key))));
  return row?.id ?? null;
}

async function balanceOf(ctx: StoryContext, floatId: string): Promise<bigint> {
  const [row] = await ctx.db
    .select({ balance: pettyCashFloats.balancePaise })
    .from(pettyCashFloats)
    .where(eq(pettyCashFloats.id, floatId));
  return row!.balance;
}

async function draftOf(
  ctx: StoryContext,
  who: string,
  floatId: string,
  day: string,
  entry: Entry,
): Promise<string> {
  const draft = await ctx.as(who, (s) =>
    saveDraft(s, {
      floatId,
      type: entry.type ?? 'payment',
      txnDate: day,
      party: entry.party,
      purpose: entry.purpose,
      categoryCode: entry.category,
      amountPaise: entry.paise,
    }),
  );
  if (entry.bill) {
    // Bytes of its own: the same picture as an expense claim's receipt would read as a paid bill.
    const bytes = stampPng(
      receiptPng(Number(entry.paise % 97n)),
      `petty ${day} ${entry.party} ${entry.paise}`,
    );
    const ticket = await ctx.as(who, (s) =>
      requestBillUpload(s, draft.id, {
        fileName: 'bill.png',
        mediaType: 'image/png',
        sizeBytes: bytes.length,
      }),
    );
    const response = await fetch(ticket.url, {
      method: 'PUT',
      headers: ticket.headers,
      body: new Uint8Array(bytes),
    });
    if (!response.ok) throw new Error(`bill upload refused by the storage (${response.status})`);
    storedUpload(await ctx.as(who, (s) => completeBillUpload(s, draft.id, ticket.intentId)));
  }
  return draft.id;
}

/** A voucher posted at once, or after accounts approves it when it needs that. */
async function voucher(
  ctx: StoryContext,
  tally: Tally,
  who: string,
  floatId: string,
  day: string,
  entry: Entry,
): Promise<string> {
  const draftId = await draftOf(ctx, who, floatId, day, entry);
  let result = await ctx.as(who, (s) => postDraft(s, draftId));
  if (result.status !== 'posted') {
    await ctx.approveAll(VOUCHER_ENTITY, draftId, [ACCOUNTS], ctx.clock.at(day, '11:30'));
    result = await ctx.as(who, (s) => postDraft(s, draftId));
  }
  if (result.status !== 'posted') throw new Error(`the voucher to ${entry.party} was not posted`);
  tally.add('vouchers');
  return result.voucherId;
}

async function close(
  ctx: StoryContext,
  tally: Tally,
  who: string,
  floatId: string,
  day: string,
  short: bigint = 0n,
  reason: string | null = null,
) {
  const balance = await balanceOf(ctx, floatId);
  const row = await ctx.as(who, (s) =>
    closeDay(s, { floatId, day, denominations: count(balance - short), reason }),
  );
  tally.add('days closed');
  return row;
}

interface FloatPlan {
  code: string;
  name: string;
  location: string;
  custodian: string;
  limit: bigint;
  opening: bigint;
  /** How many days before today the float opens. */
  firstDay: number;
  run(ctx: StoryContext, tally: Tally, floatId: string, custodian: string): Promise<void>;
}

/** The story's day `back` days before today, pinned as the module's clock. */
function on(ctx: StoryContext, back: number): string {
  const day = addDays(ctx.today, -back);
  ctx.clock.pin(back === 0 ? ctx.clock.now : ctx.clock.at(day, '11:00'));
  return day;
}

async function replenish(
  ctx: StoryContext,
  tally: Tally,
  who: string,
  floatId: string,
  day: string,
) {
  const request = await ctx.as(who, (s) => requestReplenishment(s, floatId));
  await ctx.approveAll(REPLENISHMENT_ENTITY, request.id, [ACCOUNTS], ctx.clock.at(day, '15:00'));
  await ctx.as(who, (s) => receiveReplenishment(s, request.id));
  tally.add('replenishments received');
}

const PLANS: FloatPlan[] = [
  {
    code: 'PUN1',
    name: 'Pune head office cash',
    location: 'PUN-HO',
    custodian: 'officeadmin',
    limit: rupee(20_000),
    opening: rupee(15_000),
    firstDay: 8,
    async run(ctx, tally, floatId, who) {
      let day = on(ctx, 8);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Stationers',
        purpose: 'Registers and printer paper',
        category: 'OFFICE',
        paise: rupee(850),
        bill: true,
      });
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Couriers',
        purpose: 'Courier of signed drawings',
        category: 'OFFICE',
        paise: rupee(240),
      });
      await close(ctx, tally, who, floatId, day);

      day = on(ctx, 5);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Cafe',
        purpose: 'Tea and snacks for the review meeting',
        category: 'MEALS',
        paise: rupee(1_200),
        bill: true,
      });
      const cab: Entry = {
        party: 'Demo Cabs',
        purpose: 'Cab to the bank',
        category: 'LOCAL_TRAVEL',
        paise: rupee(460),
      };
      await voucher(ctx, tally, who, floatId, day, cab);
      const twice = await voucher(ctx, tally, who, floatId, day, cab);
      const { changeId } = await ctx.as(who, (s) =>
        requestCancel(s, twice, 'The same cab fare was entered twice'),
      );
      await ctx.approveAll(CANCEL_ENTITY, changeId, [ACCOUNTS], ctx.clock.at(day, '16:00'));
      tally.add('vouchers cancelled');
      await close(ctx, tally, who, floatId, day, rupee(50), 'A fifty rupee note is missing');

      day = on(ctx, 2);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Electricals',
        purpose: 'Cables and switches for the office',
        category: 'OFFICE',
        paise: rupee(7_800),
        bill: true,
      });
      await replenish(ctx, tally, who, floatId, day);
      await close(ctx, tally, who, floatId, day);

      day = on(ctx, 0);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Water Supply',
        purpose: 'Drinking water cans',
        category: 'OFFICE',
        paise: rupee(300),
      });
      // Kept as a draft: posting it would send it to accounts, whose inbox the demo keeps short.
      await draftOf(ctx, who, floatId, day, {
        party: 'Demo Furniture',
        purpose: 'Two chairs for the site room',
        category: 'OFFICE',
        paise: rupee(6_200),
      });
      const asked = await ctx.as(who, (s) => requestReplenishment(s, floatId));
      await ctx.approveAll(REPLENISHMENT_ENTITY, asked.id, [ACCOUNTS], ctx.clock.now);
      tally.add('waiting for the custodian');
    },
  },
  {
    code: 'MH1',
    name: 'Maharashtra rooftop site cash',
    location: 'MH-SITE-01',
    custodian: 'employee',
    limit: rupee(15_000),
    opening: rupee(10_000),
    firstDay: 7,
    async run(ctx, tally, floatId, who) {
      let day = on(ctx, 7);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Cabs',
        purpose: 'Cab from the station to the site',
        category: 'LOCAL_TRAVEL',
        paise: rupee(600),
      });
      await close(ctx, tally, who, floatId, day);

      day = on(ctx, 3);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Hardware',
        purpose: 'Fasteners and cable ties',
        category: 'OFFICE',
        paise: rupee(2_500),
        bill: true,
      });
      const short = await close(
        ctx,
        tally,
        who,
        floatId,
        day,
        rupee(250),
        'Two hundred and fifty rupees could not be traced after the site purchase',
      );
      if (short.reviewStatus === 'pending') {
        await ctx.approveAll(VARIANCE_ENTITY, short.id, [ACCOUNTS], ctx.clock.at(day, '17:00'));
        tally.add('differences reviewed');
      }

      day = on(ctx, 0);
      await voucher(ctx, tally, who, floatId, day, {
        party: 'Demo Cafe',
        purpose: 'Refreshments for the crew',
        category: 'MEALS',
        paise: rupee(180),
      });
      await ctx.as(ACCOUNTS, (s) =>
        proposeTopUp(s, {
          floatId,
          amountPaise: rupee(4_000),
          reason: 'Monsoon purchases ahead',
        }),
      );
      tally.add('waiting for the director');
    },
  },
];

async function open(ctx: StoryContext, tally: Tally, plan: FloatPlan) {
  const personId = await personIdOf(ctx, plan.custodian);
  const [location] = await ctx.db
    .select({ id: locations.id, legalEntityId: locations.legalEntityId })
    .from(locations)
    .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, plan.location)));
  if (!personId || !location) {
    tally.skip(`float ${plan.code} (its custodian or site is missing)`);
    return;
  }
  // The opening cash arrives on the first day of vouchers: a day with cash is closed like any other.
  const day = on(ctx, plan.firstDay);
  const made = await ctx.as(ACCOUNTS, (s) =>
    proposeFloat(s, {
      code: plan.code,
      name: plan.name,
      legalEntityId: location.legalEntityId,
      locationId: location.id,
      custodianPersonId: personId,
      limitPaise: plan.limit,
      openingPaise: plan.opening,
    }),
  );
  await ctx.approveAll(FLOAT_CHANGE_ENTITY, made.changeId, [DIRECTOR], ctx.clock.at(day, '12:00'));
  await ctx.as(plan.custodian, (s) => receiveCash(s, made.changeId));
  tally.add('floats opened');
  await plan.run(ctx, tally, made.floatId, plan.custodian);
}

export const pettyCashChapter: Chapter = {
  key: 'petty cash',
  statementBudget: 1490,
  dependsOn: ['people'],
  order: ['floats opened', 'floats kept', 'vouchers', 'days closed'],
  async run(ctx, tally) {
    try {
      for (const plan of PLANS) {
        if (!(await ctx.hasUser(plan.custodian))) continue;
        const [existing] = await ctx.db
          .select({ id: pettyCashFloats.id })
          .from(pettyCashFloats)
          .where(and(eq(pettyCashFloats.orgId, ctx.orgId), eq(pettyCashFloats.code, plan.code)));
        if (existing) {
          tally.add('floats kept');
          continue;
        }
        await part(tally, `the float ${plan.code}`, () => open(ctx, tally, plan));
      }
    } finally {
      ctx.clock.pin(null);
    }
  },
};
