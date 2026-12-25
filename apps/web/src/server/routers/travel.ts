import { readFileSync } from 'node:fs';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { hasPermission } from '@solarhr/core';
import {
  BILL_KINDS,
  MODES,
  PAYMENT_MODES,
  RECOVERY_ROUTES,
  TRIP_STATUSES,
  VISIT_KINDS,
  addActualBill,
  cancelOnBehalf,
  cancelTrip,
  chooseRecovery,
  confirmSettlement,
  describeEntitlement,
  getTrip,
  handInOnBehalf,
  listMyTrips,
  listTrips,
  markTravelled,
  previewTrip,
  recordAdvance,
  recordSettlementPayment,
  removeActualBill,
  saveTrip,
  setTravelClockOverride,
  startActuals,
  submitActuals,
  submitTrip,
  travelNow,
  travelledOnBehalf,
  updateActualBill,
} from '@solarhr/module-travel';
import { orgToday } from '@solarhr/module-expenses';
import { authedProcedure, permissionProcedure, router } from '../trpc';

/*
 * Travel (WP-42). Every procedure goes through the module's services, which apply permission and scope;
 * this file validates the shape of the input and picks the clock. Amounts that travel in are text
 * paise; amounts that come out are text paise too (no float ever). Browser tests may point
 * TRAVEL_TEST_CLOCK_FILE at a file holding an instant (ignored in production), so the story can be
 * told on fixed days.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => BigInt(v));
const optionalPaise = paise.nullish();
const text = (max: number) => z.string().max(max);
const optionalText = (max: number) => z.string().max(max).nullish();

function readTestClock(): Date {
  const file = process.env.TRAVEL_TEST_CLOCK_FILE;
  if (file) {
    try {
      const at = new Date(readFileSync(file, 'utf8').trim());
      if (!Number.isNaN(at.getTime())) return at;
    } catch {
      // No fixed time: the real clock applies.
    }
  }
  return new Date();
}
if (process.env.TRAVEL_TEST_CLOCK_FILE && process.env.NODE_ENV !== 'production') {
  setTravelClockOverride(readTestClock);
}

const anyOf = (...permissions: string[]) =>
  authedProcedure.meta({ permissions }).use(({ ctx, next }) => {
    if (!permissions.some((p) => hasPermission(ctx.actor, p)))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'errors.core.accessDenied' });
    return next();
  });

const create = permissionProcedure('travel.trip.create');
const read = anyOf('travel.trip.create', 'travel.trip.read');
const readStaff = permissionProcedure('travel.trip.read');
const record = permissionProcedure('travel.payment.record');

const legInput = z.object({
  fromCity: text(60),
  toCity: text(60),
  departOn: date,
  mode: z.enum(MODES),
  travelClass: z.string().min(2).max(30),
  isReturn: z.boolean(),
  fareEstimatePaise: paise,
  hotelPerNightPaise: paise,
});

const tripInput = z.object({
  purpose: text(200),
  visitKind: z.enum(VISIT_KINDS),
  legs: z.array(legInput).min(1).max(12),
  advanceRequestedPaise: paise,
  exceptionReason: optionalText(400),
});

const billInput = z.object({
  billDate: date,
  categoryCode: z.string().min(2).max(32),
  vendor: text(120),
  billNumber: optionalText(60),
  description: text(300),
  amountPaise: paise,
  projectCode: optionalText(32),
  costCentreCode: optionalText(32),
  gstin: optionalText(15),
  taxableValuePaise: optionalPaise,
  cgstPaise: optionalPaise,
  sgstPaise: optionalPaise,
  igstPaise: optionalPaise,
  cessPaise: optionalPaise,
});

const factsInput = z.object({
  kind: z.enum(BILL_KINDS),
  mode: z.enum(MODES).nullish(),
  travelClass: z.string().max(30).nullish(),
  city: optionalText(60),
  checkIn: date.nullish(),
  checkOut: date.nullish(),
});

const payInput = z.object({
  amountPaise: paise,
  paidOn: date,
  mode: z.enum(PAYMENT_MODES),
  reference: text(60),
});

const trips = router({
  today: read.query(({ ctx }) =>
    ctx.scope(async (s) => ({ today: await orgToday(s, travelNow()) })),
  ),
  mine: create.query(({ ctx }) =>
    ctx.scope(async (s) => ({
      today: await orgToday(s, travelNow()),
      trips: await listMyTrips(s),
    })),
  ),
  list: readStaff
    .input(
      z
        .object({
          status: z.array(z.enum(TRIP_STATUSES)).max(9).optional(),
          personId: id.optional(),
        })
        .optional(),
    )
    .query(({ ctx, input }) =>
      ctx.scope(async (s) => ({
        today: await orgToday(s, travelNow()),
        trips: await listTrips(s, { status: input?.status, personId: input?.personId }),
      })),
    ),
  get: read
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => getTrip(s, input.id, travelNow()))),
  entitlement: create
    .input(z.object({ date: date.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => describeEntitlement(s, { date: input?.date }))),
  preview: create
    .input(tripInput)
    .query(({ ctx, input }) => ctx.scope((s) => previewTrip(s, input))),
  save: create
    .input(z.object({ id: id.optional(), trip: tripInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => saveTrip(s, input.id ?? null, input.trip).then((t) => ({ id: t.id }))),
    ),
  submit: create.input(z.object({ id })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const t = await submitTrip(s, input.id, { now: travelNow() });
      return { id: t.id, serial: t.serial, status: t.status };
    }),
  ),
  cancel: create.input(z.object({ id, reason: optionalText(400) })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const t = await cancelTrip(s, input.id, { reason: input.reason }, { now: travelNow() });
      return { id: t.id, status: t.status };
    }),
  ),
  travelled: create
    .input(z.object({ id, startOn: date, returnOn: date, reason: optionalText(400) }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const t = await markTravelled(
          s,
          input.id,
          { startOn: input.startOn, returnOn: input.returnOn, reason: input.reason },
          { now: travelNow() },
        );
        return { id: t.id, status: t.status };
      }),
    ),
});

const advance = router({
  record: record.input(z.object({ tripId: id, payment: payInput })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const t = await recordAdvance(s, input.tripId, input.payment, { now: travelNow() });
      return { id: t.id, status: t.status };
    }),
  ),
});

const settlement = router({
  start: create
    .input(z.object({ tripId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => startActuals(s, input.tripId).then((c) => ({ claimId: c.id }))),
    ),
  addBill: create
    .input(
      z.object({
        tripId: id,
        bill: billInput.extend({ captureId: id.nullish() }),
        facts: factsInput,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => addActualBill(s, input.tripId, input.bill, input.facts)),
    ),
  updateBill: create
    .input(z.object({ tripId: id, billId: id, bill: billInput, facts: factsInput }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => updateActualBill(s, input.tripId, input.billId, input.bill, input.facts)),
    ),
  removeBill: create
    .input(z.object({ tripId: id, billId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        removeActualBill(s, input.tripId, input.billId).then(() => ({ ok: true as const })),
      ),
    ),
  submit: create
    .input(z.object({ tripId: id, reason: optionalText(400) }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const t = await submitActuals(
          s,
          input.tripId,
          { reason: input.reason },
          { now: travelNow() },
        );
        return { id: t.id, status: t.status };
      }),
    ),
  confirm: record
    .input(z.object({ tripId: id }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) => confirmSettlement(s, input.tripId, { now: travelNow() })),
    ),
  pay: record
    .input(
      z.object({
        tripId: id,
        kind: z.enum(['balance', 'repayment']),
        payment: payInput,
      }),
    )
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        recordSettlementPayment(
          s,
          input.tripId,
          { kind: input.kind, ...input.payment },
          { now: travelNow() },
        ),
      ),
    ),
  recovery: record
    .input(z.object({ tripId: id, route: z.enum(RECOVERY_ROUTES) }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        chooseRecovery(s, input.tripId, input.route).then(() => ({ ok: true as const })),
      ),
    ),
});

// What finance does for a traveller who has left or let an advance go stale.
const behalf = router({
  cancel: record.input(z.object({ tripId: id, reason: text(400) })).mutation(({ ctx, input }) =>
    ctx.scope(async (s) => {
      const t = await cancelOnBehalf(
        s,
        input.tripId,
        { reason: input.reason },
        { now: travelNow() },
      );
      return { id: t.id, status: t.status };
    }),
  ),
  travelled: record
    .input(z.object({ tripId: id, startOn: date, returnOn: date, reason: text(400) }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const t = await travelledOnBehalf(
          s,
          input.tripId,
          { startOn: input.startOn, returnOn: input.returnOn, reason: input.reason },
          { now: travelNow() },
        );
        return { id: t.id, status: t.status };
      }),
    ),
  handIn: record
    .input(z.object({ tripId: id, reason: text(400), leaveOutBills: z.boolean().optional() }))
    .mutation(({ ctx, input }) =>
      ctx.scope(async (s) => {
        const t = await handInOnBehalf(
          s,
          input.tripId,
          { reason: input.reason, leaveOutBills: input.leaveOutBills },
          { now: travelNow() },
        );
        return { id: t.id, status: t.status };
      }),
    ),
});

export const travel = router({ trips, advance, settlement, behalf });
