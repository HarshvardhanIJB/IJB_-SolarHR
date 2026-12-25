import { and, eq, inArray, isNull } from '@solarhr/db/orm';
import { employments, people, positions } from '@solarhr/db';
import type { StoryContext, Tally } from '../context';

/** One chapter of the demo story. */
export interface Chapter {
  key: string;
  /** Chapters that must have finished in this run for this one to make sense. */
  dependsOn: string[];
  /**
   * The most database statements the chapter may send on a first release on 23 December 2026, the day
   * story-dates.int.test.ts counts them. Set to the count it prints plus about ten percent (ten
   * statements at least). A chapter without one is printed there as "no budget yet".
   */
  statementBudget?: number;
  /** The counts named first in the chapter's line, in this order. */
  order?: string[];
  run(ctx: StoryContext, tally: Tally): Promise<void>;
}

/** The HR administrator who prepares most records (the maker). */
export const HR = 'hradmin';
/** The second HR administrator (the compensation seed's reviewer) who checks what HR made. */
export const HR_CHECKER = 'comp.reviewer';

export interface PersonRef {
  personId: string;
  employmentId: string;
  name: string;
  userId: string | null;
  startDate: string;
}

/** The current holder of a seat, by seat code. */
export async function personBySeat(ctx: StoryContext, code: string): Promise<PersonRef | null> {
  const [row] = await ctx.db
    .select({
      personId: people.id,
      employmentId: employments.id,
      name: people.fullName,
      userId: people.userId,
      startDate: employments.startDate,
    })
    .from(employments)
    .innerJoin(positions, eq(positions.id, employments.positionId))
    .innerJoin(people, eq(people.id, employments.personId))
    .where(
      and(eq(positions.orgId, ctx.orgId), eq(positions.code, code), isNull(employments.endDate)),
    );
  return row ?? null;
}

/** A person by full name, with their latest employment. */
export async function personByName(ctx: StoryContext, name: string): Promise<PersonRef | null> {
  const [row] = await ctx.db
    .select({
      personId: people.id,
      employmentId: employments.id,
      name: people.fullName,
      userId: people.userId,
      startDate: employments.startDate,
    })
    .from(people)
    .innerJoin(employments, eq(employments.personId, people.id))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.fullName, name)))
    .orderBy(employments.startDate);
  return row ?? null;
}

/** Runs a part of a chapter; a refusal by a service is reported as a skipped part, not a failure. */
export async function part(tally: Tally, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    const message = (error as Error).message ?? String(error);
    // An offer whose joining day the demo rule packs do not cover (they end on 31 March 2027) is
    // where the story stops, said plainly: no rule is invented.
    if ((error as { code?: string }).code === 'errors.offers.wageRule') {
      tally.note(`${what} waits: the demo rule packs do not cover its joining day yet`);
      return;
    }
    tally.skip(`${what} (${message.slice(0, 160)})`);
  }
}

/** The ten people of the core seed (their names, as the seed writes them). */
export const SEEDED_NAMES: readonly string[] = [
  'Ananya Demo-Sen',
  'Kavita Demo-Rao',
  'Rohan Demo-Iyer',
  'Farhan Demo-Sheikh',
  'Sameer Demo-Patil',
  'Lakshmi Demo-Menon',
  'Isha Demo-Banerjee',
  'Vikram Demo-Bose',
  'Tarun Demo-Joshi',
  'Neha Demo-Kapoor',
];

/**
 * The people the story acts on: the core seed's, the cast and the story's joiners. Anyone a visitor
 * adds on the site is theirs: the story never punches, closes, pays or decides for them.
 */
export async function storyPersonIds(ctx: StoryContext, extraNames: readonly string[]) {
  const names = [...SEEDED_NAMES, ...extraNames];
  const rows = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), inArray(people.fullName, names)));
  return new Set(rows.map((r) => r.id));
}
