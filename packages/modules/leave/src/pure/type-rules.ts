import { z } from 'zod';

/*
 * The rules a company sets on a leave type, beyond the figures of the policy pack. They are stored on
 * the type's effective-dated version, so earlier requests keep the rules they were made under. A rule
 * that is absent does nothing: an empty object behaves as a type always has.
 */

export const NOTICE_UNITS = ['days', 'working_days', 'hours'] as const;
export type NoticeUnit = (typeof NOTICE_UNITS)[number];

const whole = z.number().int().min(0).max(1000);
/** A number of days, in halves. */
const days = z
  .number()
  .min(0)
  .max(1000)
  .refine((v) => Number.isInteger(v * 2));
const code = z.string().regex(/^[A-Z][A-Z0-9_]{0,15}$/);
const hours = z.number().min(0).max(24);

export const typeRulesSchema = z
  .strictObject({
    /** Least notice before the first day; the strictest tier that applies to the length counts. */
    notice: z
      .array(
        z.strictObject({
          /** The tier applies to requests of more than this many days (0 = every request). */
          moreThanDays: days,
          amount: whole,
          unit: z.enum(NOTICE_UNITS),
        }),
      )
      .max(5)
      .optional(),
    /** No notice needed, but the manager must have been told this soon after the shift started. */
    emergency: z.strictObject({ toldWithinHours: hours }).optional(),
    /** The policy's longest request applies to the whole stretch, joined requests included. */
    stretchAcrossRequests: z.boolean().optional(),
    /** Types that may not touch this one, directly or across days off. */
    notWith: z.array(code).max(20).optional(),
    /** Days off strictly inside a continuous stretch of this type count as leave. */
    sandwich: z.boolean().optional(),
    /** These types must be used up before this one is taken. */
    afterExhausted: z.array(code).max(20).optional(),
    twoApprovals: z.boolean().optional(),
    /**
     * The medical certificate, asked once the policy's "document after days" is passed: due this many
     * days after the request (absent or 0 = with it). It holds the approval until it is filed.
     */
    medicalWithinDays: whole.optional(),
    /**
     * A fitness certificate for the same leave, due this many days after the person is back. It holds
     * nothing; absent = none is asked.
     */
    fitnessWithinDays: whole.optional(),
    /** "Document after days" counts the whole stretch, joined requests included. */
    certificateAcrossRequests: z.boolean().optional(),
    confirmedOnly: z.boolean().optional(),
    /** Times in service the type may be taken (each event once). */
    maxOccasions: whole.min(1).optional(),
    daysPerOccasion: days.optional(),
    /** The request must start within this many days of the event, and not before it. */
    eventWithinDays: whole.optional(),
    relations: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
    dayUnit: z.enum(['working', 'calendar']).optional(),
    /** Cases and lengths come from the statutory maternity pack. */
    statutory: z.literal('maternity').optional(),
    yearEnd: z
      .discriminatedUnion('mode', [
        z.strictObject({ mode: z.literal('lapse') }),
        z.strictObject({
          mode: z.literal('carry'),
          /** Null: the policy's balance cap for the grade. 0: no limit. */
          capDays: days.nullable(),
          excess: z.enum(['lapse', 'encash']),
        }),
      ])
      .optional(),
    encashment: z
      .strictObject({
        onRequest: z.boolean(),
        maxDaysPerYear: days,
        /** Days that must stay in the balance after an encashment on request. */
        keepDays: days,
      })
      .optional(),
    /** Instead of the yearly figure: one day for every `perDays` days worked. */
    daysWorked: z.strictObject({ perDays: whole.min(1) }).optional(),
    /** Accrual stops while there are more than this many days of leave without pay. */
    pause: z
      .strictObject({ lwpDays: whole, counting: z.enum(['stretch', 'leave_year']) })
      .optional(),
    compOff: z
      .strictObject({
        bands: z
          .array(
            z.strictObject({
              fromHours: hours,
              /** Inclusive; null = no upper end. */
              toHours: hours.nullable(),
              day: z.union([z.literal(0.5), z.literal(1)]),
            }),
          )
          .max(6),
        validFrom: z.enum(['work_date', 'approval']),
      })
      .optional(),
    /** The payroll catalogue entry (an earning) that pays encashed days: its treatment is data there. */
    payComponent: z.string().trim().min(1).max(60).optional(),
    rotation: z
      .strictObject({
        /** The policy's distance from base; shown beside a posting as a hint, never decides it. */
        distanceKm: whole,
        daysAtSite: whole.min(1),
        leaveDays: days,
        /** Which days count: every day of the posting, or the days attended at the site. */
        count: z.enum(['calendar', 'attended']),
      })
      .optional(),
  })
  .strict();

export type TypeRules = z.infer<typeof typeRulesSchema>;
export type NoticeTier = NonNullable<TypeRules['notice']>[number];

/** The stored object, or no rules at all when it is empty or unreadable. */
export function readTypeRules(value: unknown): TypeRules {
  const parsed = typeRulesSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : {};
}

/**
 * The rules that move balances or money, change the days a request takes, or change who approves it:
 * a second person approves a change to them.
 */
export const MONEY_RULES = [
  'sandwich',
  'dayUnit',
  'daysPerOccasion',
  'statutory',
  'twoApprovals',
  'daysWorked',
  'pause',
  'yearEnd',
  'encashment',
  'payComponent',
  'compOff',
  'rotation',
] as const;

export function moneyRulesChanged(before: TypeRules, after: TypeRules): boolean {
  return MONEY_RULES.some(
    (key) =>
      rulesKey({ [key]: before[key] } as TypeRules) !==
      rulesKey({ [key]: after[key] } as TypeRules),
  );
}

/** A canonical form, for telling whether two sets of rules are the same. */
export function rulesKey(rules: TypeRules): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, sort(v)]),
      );
    }
    return value;
  };
  return JSON.stringify(sort(rules));
}
