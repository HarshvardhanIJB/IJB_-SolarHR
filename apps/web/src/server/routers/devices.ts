import { z } from 'zod';
import {
  DEVICE_LOG_FORMATS,
  LOG_LIMITS,
  clearStaleReads,
  confirmationOutcome,
  deviceImports,
  deviceOnlyDays,
  deviceSettings,
  deviceSites,
  deviceUsers,
  getDevice,
  listDevices,
  logFormatSchema,
  mapDeviceUser,
  mappablePeople,
  pendingConfirmations,
  previewConfirmation,
  releaseWorseDays,
  previewDeviceImport,
  punchOrigin,
  rejectedReads,
  releaseRejectedReads,
  requestPunchedDaysRule,
  runDeviceImport,
  saveDevice,
  saveDeviceSettings,
} from '@solarhr/module-attendance';
import { permissionProcedure, router } from '../trpc';

/*
 * Biometric devices and their log imports (WP-63a). Every procedure goes through the module's
 * services, which apply permission, the device's legal entity and the person scope. A log file
 * travels as its bytes, is read in memory and is never stored.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const read = permissionProcedure('attendance.device.read');
const manage = permissionProcedure('attendance.device.manage');
const bring = permissionProcedure('attendance.device.import');
const records = permissionProcedure('attendance.record.read');

const importInput = z.object({
  deviceId: id,
  /** Absent: the reads already kept and waiting are run again. The bytes travel, not text. */
  file: z
    .object({
      name: z.string().min(1).max(200),
      base64: z
        .string()
        .min(1)
        .max(Math.ceil(LOG_LIMITS.bytes / 3) * 4),
    })
    .optional(),
  holdOpenDays: z.boolean().optional(),
  /** The dry run's fingerprint: the import is refused when its plan would now differ. */
  expect: z.string().length(64).optional(),
});

const withBytes = (input: z.infer<typeof importInput>) => ({
  ...input,
  file: input.file && {
    name: input.file.name,
    bytes: Buffer.from(input.file.base64, 'base64'),
  },
});

export const devices = router({
  formats: read.query(() => DEVICE_LOG_FORMATS),
  list: read.query(({ ctx }) => ctx.scope((s) => listDevices(s))),
  get: read
    .input(z.object({ deviceId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getDevice(s, input.deviceId))),
  sites: manage.query(({ ctx }) => ctx.scope((s) => deviceSites(s))),
  save: manage
    .input(
      z.object({
        id: id.optional(),
        name: z.string().max(80),
        locationId: id,
        timeZone: z.string().max(60),
        format: z.string().max(40),
        definition: logFormatSchema,
        directionRule: z.enum(['file', 'alternate', 'first_last']),
        repeatSeconds: z.number().int().min(0).max(3600),
        otherPunchSeconds: z.number().int().min(0).max(3600).optional(),
        active: z.boolean(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveDevice(s, input))),
  people: manage.query(({ ctx }) => ctx.scope((s) => mappablePeople(s))),
  users: read
    .input(z.object({ deviceId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => deviceUsers(s, input.deviceId))),
  mapUser: manage
    .input(
      z.object({
        deviceId: id,
        deviceUserId: z.string().min(1).max(32),
        personId: id,
        effectiveFrom: date.optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => mapDeviceUser(s, input))),
  imports: read
    .input(z.object({ deviceId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => deviceImports(s, input.deviceId))),
  preview: bring
    .input(importInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => previewDeviceImport(s, withBytes(input)))),
  run: bring
    .input(importInput)
    .mutation(({ ctx, input }) => ctx.scope((s) => runDeviceImport(s, withBytes(input)))),
  onlyDays: read
    .input(z.object({ from: date, to: date }))
    .query(({ ctx, input }) => ctx.scope((s) => deviceOnlyDays(s, input))),
  pending: bring.query(({ ctx }) => ctx.scope((s) => pendingConfirmations(s))),
  confirmation: bring
    .input(z.object({ deviceId: id, confirmationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => previewConfirmation(s, input))),
  confirmed: read
    .input(z.object({ deviceId: id, confirmationId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => confirmationOutcome(s, input))),
  rejected: read
    .input(z.object({ deviceId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => rejectedReads(s, input.deviceId))),
  releaseRejected: bring
    .input(z.object({ deviceId: id, confirmationId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => releaseRejectedReads(s, input))),
  clearStale: manage
    .input(z.object({ deviceId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => clearStaleReads(s, input.deviceId))),
  worseDays: read.query(({ ctx }) => ctx.scope((s) => releaseWorseDays(s))),
  settings: read.query(({ ctx }) => ctx.scope((s) => deviceSettings(s))),
  saveSettings: manage
    .input(z.object({ confirmOlderThanDays: z.number().int().min(1).max(3650) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => saveDeviceSettings(s, input))),
  requestRule: manage
    .input(z.object({ confirmPunchedDays: z.boolean() }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestPunchedDaysRule(s, input))),
  origin: records
    .input(z.object({ punchId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => punchOrigin(s, input.punchId))),
});
