import { and, eq, inArray } from '@solarhr/db/orm';
import { openingPayRecords, people } from '@solarhr/db';
import { AccessDeniedError, grantsFor, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  entitySpans,
  firstPaidMonths,
  openingStanding,
  payrollRunToday,
  policyBook,
} from '@solarhr/module-payroll-run';
import { RulesError } from '@solarhr/rules';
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

/** The tax year opening figures are brought in for: today's; null without rules for it. */
export async function openingTaxYear(s: ScopedSession): Promise<TaxYear | null> {
  try {
    return taxYearOn(await policyBook(s), await payrollRunToday(s));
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
    canOpen: hasPermission(s.actor, 'opening_pay.read'),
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
  const [covers, spans, paid] = [
    await coverage(s, { personIds: ids, taxYear }),
    await entitySpans(s, ids),
    await firstPaidMonths(s, ids, taxYear),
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
    });
    if (standing.state !== 'complete') out.missing.push({ personId: person.id, name: person.name });
    else if (mine.length > 0) out.done += 1;
  }
  out.needed = out.done + out.missing.length;
  if (out.missing.length > 0) {
    // Told by what the caller may see of the waiting records (none for who may not read them).
    const waiting = await s.tx
      .select({ id: openingPayRecords.id })
      .from(openingPayRecords)
      .where(
        and(
          eq(openingPayRecords.orgId, s.actor.orgId),
          eq(openingPayRecords.status, 'pending'),
          inArray(
            openingPayRecords.personId,
            out.missing.map((x) => x.personId),
          ),
        ),
      )
      .limit(1);
    out.waiting = waiting.length > 0;
  }
  return out;
}
