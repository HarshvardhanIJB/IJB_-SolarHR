import { eq, sql } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { AccessDeniedError, grantsFor, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  entitySpans,
  firstPaidMonths,
  knownNilMonths,
  openingStanding,
  payrollRunToday,
  policyBook,
} from '@solarhr/module-payroll-run';
import { RulesError } from '@solarhr/rules';
import { BATCH_ENTITY } from './constants';
import { taxYearOn, type TaxYear } from './context';
import { coverage } from './source';

/*
 * The go-live checklist's view: how many people who need them have approved figures (or a
 * statement), and who is missing. No amount is read. Importing this registers nothing, so it
 * changes no pay run.
 */

export interface OpeningProgress {
  /** People who worked here in an earlier month of this tax year, outside this product. */
  needed: number;
  done: number;
  /** Whether an import is waiting for its second person. */
  waiting: boolean;
  missing: { personId: string; name: string }[];
  /** Whether the reader may open the Opening pay screens (a link is offered only then). */
  canOpen: boolean;
}

/** The tax year of a date (default today), for opening figures; null without rules for it. */
export async function openingTaxYear(s: ScopedSession, on?: string): Promise<TaxYear | null> {
  try {
    return taxYearOn(await policyBook(s), on ?? (await payrollRunToday(s)));
  } catch (error) {
    // A company with no rule packs yet has no tax year to bring anything into.
    if (error instanceof RulesError) return null;
    throw error;
  }
}

export async function openingPayProgress(s: ScopedSession): Promise<OpeningProgress> {
  if (!grantsFor(s.actor, 'go_live.checklist.read').some((g) => g.scopeType === 'all'))
    throw new AccessDeniedError();
  const none: OpeningProgress = {
    needed: 0,
    done: 0,
    waiting: false,
    missing: [],
    canOpen: hasPermission(s.actor, 'opening_pay.figures.read'),
  };
  const today = await payrollRunToday(s);
  const taxYear = await openingTaxYear(s);
  if (!taxYear) return none;
  const everyone = await s.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(eq(people.orgId, s.actor.orgId))
    .orderBy(people.fullName);
  const ids = everyone.map((x) => x.id);
  if (ids.length === 0) return none;
  const [covers, spans, paid, nil] = [
    await coverage(s, { personIds: ids, taxYear }),
    await entitySpans(s, ids),
    await firstPaidMonths(s, ids, taxYear),
    await knownNilMonths(s, { personIds: ids, taxYear, runMonth: today.slice(0, 7) }),
  ];
  const out: OpeningProgress = { ...none, missing: [] };
  for (const person of everyone) {
    const mine = covers.get(person.id) ?? [];
    const standing = openingStanding({
      spans: spans.get(person.id) ?? [],
      taxYearStart: taxYear.start,
      runMonth: today.slice(0, 7),
      covers: mine,
      firstPaid: paid.get(person.id) ?? new Map(),
      knownNil: nil.get(person.id),
    });
    // A month still to be confirmed as paid elsewhere or not paid is not done either.
    if (standing.state !== 'complete' || standing.confirm)
      out.missing.push({ personId: person.id, name: person.name });
    else if (mine.length > 0) out.done += 1;
  }
  out.needed = out.done + out.missing.length;
  if (out.missing.length > 0) {
    // Told by the open request: who reads the checklist need not read the records themselves.
    const waiting = await s.tx.execute<{ id: string }>(
      sql`select id from approval_requests
          where org_id = ${s.actor.orgId}::uuid and entity_type = ${BATCH_ENTITY}
            and status = 'pending' limit 1`,
    );
    out.waiting = waiting.rows.length > 0;
  }
  return out;
}
