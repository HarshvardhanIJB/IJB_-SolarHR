import { and, eq } from '@solarhr/db/orm';
import { expenseBills, expenseClaims } from '@solarhr/db';
import {
  SAMPLE_MARK,
  addBill,
  askReaderOn,
  storedUpload,
  completeBillPhoto,
  createClaim,
  createStandInReader,
  decideLine,
  finishVerification,
  offered,
  pendingPhotos,
  readerSwitchedOn,
  requestBillPhoto,
  runBillReadSweep,
  setDuplicateReason,
  submitClaim,
  switchReaderOff,
  type BillInput,
  type PositionInput,
  type SampleBill,
  stampPng,
} from '@solarhr/module-expenses';
import { addDays } from '../clock';
import type { StoryContext } from '../context';
import { receiptPng } from './expenses';
import { HR, part, type Chapter } from './shared';

/*
 * Bills read from their photos (row 41), with invented bills and the stand-in reader: no key, and
 * nothing leaves the site. The HR administrator asks to switch reading on and the administrator
 * approves; one claim is read and submitted; a second is read, one misread vendor is corrected by
 * the claimant, and it carries the first claim's meal bill again, with the reason given. Reading is
 * switched off again at the end, as a real site starts.
 */

const FIRST = 'Lunch with the rooftop client';
const SECOND = 'Two days at the Nashik rooftop';
const APPROVER = 'admin';
const VERIFIER = 'hrexec';

/** Invented places: a street in Pune, and one in Nashik. */
const PUNE: PositionInput = { state: 'recorded', lat: 18.5211, lng: 73.8574, accuracyM: 25 };
const NASHIK: PositionInput = { state: 'recorded', lat: 19.9975, lng: 73.7898, accuracyM: 18 };
const REFUSED: PositionInput = { state: 'none', reason: 'refused' };

interface Photo {
  sample: SampleBill;
  seed: number;
  position: PositionInput;
  description: string;
  /** What the claimant types instead of what was read. */
  typed?: Partial<BillInput>;
}

const meal: Photo = {
  sample: 'meal',
  seed: 301,
  position: PUNE,
  description: 'Lunch for two with the client',
};

/** Upload a photo, have it read, and save the line from what was offered. */
async function photoBill(
  ctx: StoryContext,
  who: string,
  claimId: string,
  billDate: string,
  photo: Photo,
): Promise<string> {
  const bytes = stampPng(receiptPng(photo.seed), `${SAMPLE_MARK}${photo.sample} `);
  const { billId, ticket } = await ctx.as(who, (s) =>
    requestBillPhoto(s, claimId, {
      fileName: `${photo.sample}.png`,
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
  storedUpload(
    await ctx.as(who, (s) =>
      completeBillPhoto(
        s,
        { claimId, billId, intentId: ticket.intentId, position: photo.position },
        {},
        // The stand-in reads it: the key named here is never used.
        { apiKey: 'stand-in', model: 'stand-in' },
      ),
    ),
  );
  await runBillReadSweep(ctx.db, {
    reader: createStandInReader({ date: billDate }),
    now: () => ctx.clock.now,
  });
  const waiting = await ctx.as(who, (s) => pendingPhotos(s, claimId));
  const mine = waiting.find((w) => w.billId === billId);
  if (mine?.reading?.state !== 'done') throw new Error(`the ${photo.sample} bill was not read`);
  const read = offered(mine.reading.proposed);
  await ctx.as(who, (s) =>
    addBill(s, claimId, {
      billDate: read.billDate ?? billDate,
      categoryCode: read.categoryCode ?? 'MEALS',
      vendor: read.vendor ?? '',
      billNumber: read.billNumber ?? null,
      description: photo.description,
      amountPaise: BigInt(read.amountPaise ?? '0'),
      gstin: read.gstin ?? null,
      taxableValuePaise: read.taxableValuePaise ? BigInt(read.taxableValuePaise) : null,
      cgstPaise: read.cgstPaise ? BigInt(read.cgstPaise) : null,
      sgstPaise: read.sgstPaise ? BigInt(read.sgstPaise) : null,
      captureId: mine.captureId,
      ...photo.typed,
    }),
  );
  return billId;
}

async function claimOf(ctx: StoryContext, who: string, purpose: string) {
  const [row] = await ctx.db
    .select({ id: expenseClaims.id })
    .from(expenseClaims)
    .where(
      and(
        eq(expenseClaims.orgId, ctx.orgId),
        eq(expenseClaims.purpose, purpose),
        eq(expenseClaims.createdBy, await ctx.userId(who)),
      ),
    );
  return row;
}

export const billPhotosChapter: Chapter = {
  key: 'bill-photos',
  statementBudget: 670,
  dependsOn: ['people', 'expenses'],
  order: ['bills read', 'claims kept'],
  async run(ctx, tally) {
    if (!(await ctx.hasUser('employee')) || !(await ctx.hasUser('officeadmin'))) return;
    if (await claimOf(ctx, 'officeadmin', SECOND)) {
      tally.add('claims kept');
      return;
    }
    const billDate = addDays(ctx.today, -2);
    ctx.clock.pin(ctx.clock.now);
    await part(tally, 'reading bill photos', async () => {
      const request = await ctx.as(HR, (s) => askReaderOn(s));
      await ctx.approve(request.approvalRequestId, APPROVER, ctx.clock.now);
      const on = await ctx.as(HR, (s) => readerSwitchedOn(s.tx, ctx.orgId));
      if (!on) throw new Error('reading was not switched on');

      const first = await ctx.as('employee', (s) => createClaim(s, { purpose: FIRST }));
      await photoBill(ctx, 'employee', first.id, billDate, meal);
      tally.add('bills read');
      await ctx.as('employee', (s) => submitClaim(s, first.id, { now: ctx.clock.now }));

      const second = await ctx.as('officeadmin', (s) => createClaim(s, { purpose: SECOND }));
      await photoBill(ctx, 'officeadmin', second.id, billDate, {
        sample: 'hotel',
        seed: 302,
        position: NASHIK,
        description: 'One night near the site',
      });
      await photoBill(ctx, 'officeadmin', second.id, billDate, {
        sample: 'taxi',
        seed: 303,
        position: REFUSED,
        description: 'Cab from the station to the site',
        typed: { vendor: 'Shree Sai Travels' },
      });
      // The same meal bill as the first claim: flagged, and sent on with its reason.
      const again = await photoBill(ctx, 'officeadmin', second.id, billDate, {
        ...meal,
        position: NASHIK,
        description: 'Lunch with the client',
      });
      tally.add('bills read', 3);
      await ctx.as('officeadmin', (s) =>
        setDuplicateReason(s, again, 'We shared one bill; this is my half of the lunch.'),
      );
      await ctx.as('officeadmin', (s) => submitClaim(s, second.id, { now: ctx.clock.now }));
      // Checked at the desk, so the approver finds it waiting with the flag on it.
      const lines = await ctx.db
        .select({ id: expenseBills.id })
        .from(expenseBills)
        .where(eq(expenseBills.claimId, second.id));
      for (const { id } of lines) {
        await ctx.as(VERIFIER, (s) => decideLine(s, id, { decision: 'accept' }));
      }
      await ctx.as(VERIFIER, (s) => finishVerification(s, second.id, { now: ctx.clock.now }));
      await ctx.as(HR, (s) => switchReaderOff(s));
    });
  },
};
