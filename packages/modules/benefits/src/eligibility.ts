import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { benefitEnrolments, benefitWindows } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { EsiAnswer, LifeEvent, WindowReason } from './constants';
import type { PersonFacts } from './context';
import { periodOf, type PolicyRow, type PolicyTerms, type WindowDays } from './policies';
import { inRange, joiningWindow, rateFor, renewalWindow } from './pure';

/* Who may enrol in a policy, and when a window is open for them. All from the policy's data. */

export type EligibilityProblem = 'not_active' | 'ended' | 'entity' | 'type' | 'grade' | 'esi';

export function eligibility(
  policy: PolicyRow,
  facts: PersonFacts,
  terms: PolicyTerms | null,
  esi: EsiAnswer,
  today: string,
): EligibilityProblem | null {
  if (policy.status !== 'active' || !terms) return 'not_active';
  if (policy.periodTo < today) return 'ended';
  if (
    policy.legalEntityIds &&
    (!facts.legalEntityId || !policy.legalEntityIds.includes(facts.legalEntityId))
  )
    return 'entity';
  if (policy.employmentTypes && !policy.employmentTypes.includes(facts.employmentType))
    return 'type';
  if (!rateFor(terms.rates, facts.gradeId, 'self')) return 'grade';
  // Not known is not a refusal: the enrolment is held for HR (see enrolments).
  if (policy.excludesEsi && esi === 'covered') return 'esi';
  return null;
}

export interface OpenWindow {
  reason: WindowReason;
  windowId: string | null;
  from: string;
  to: string;
  event: LifeEvent | null;
  eventDate: string | null;
}

const ORDER: Record<WindowReason, number> = { life_event: 0, hr: 1, joining: 2, renewal: 3 };

type StoredWindow = typeof benefitWindows.$inferSelect;

/**
 * The person's life-event and HR windows that are open today, and which of them an enrolment has
 * already used (per policy: `windowId:policyId`). Two queries at most, however many policies there are.
 */
export async function storedWindows(
  s: ScopedSession,
  personId: string,
  today: string,
): Promise<{ rows: StoredWindow[]; used: Set<string> }> {
  const rows = await s.tx
    .select()
    .from(benefitWindows)
    .where(
      and(
        eq(benefitWindows.orgId, s.actor.orgId),
        eq(benefitWindows.personId, personId),
        lte(benefitWindows.opensOn, today),
        gte(benefitWindows.closesOn, today),
      ),
    );
  if (rows.length === 0) return { rows, used: new Set() };
  const used = await s.tx
    .select({ windowId: benefitEnrolments.windowId, policyId: benefitEnrolments.policyId })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        inArray(
          benefitEnrolments.windowId,
          rows.map((w) => w.id),
        ),
        inArray(benefitEnrolments.status, ['pending', 'approved']),
      ),
    );
  return { rows, used: new Set(used.map((u) => `${u.windowId}:${u.policyId}`)) };
}

/** The windows open today for a person and a policy, the most specific first. */
export function windowsFor(
  facts: PersonFacts,
  policy: PolicyRow,
  days: WindowDays,
  today: string,
  stored: { rows: readonly StoredWindow[]; used: ReadonlySet<string> },
): OpenWindow[] {
  const period = periodOf(policy);
  const out: OpenWindow[] = [];
  const computed = (reason: 'joining' | 'renewal', range: { from: string; to: string } | null) => {
    if (range && inRange(today, range))
      out.push({ reason, windowId: null, ...range, event: null, eventDate: null });
  };
  computed('joining', joiningWindow(facts.joinedOn, period, days.joinWindowDays));
  if (facts.joinedOn < period.from)
    computed('renewal', renewalWindow(period, days.renewalWindowDays));
  // A window of its own (a life event, or HR's) is used once per policy.
  for (const w of stored.rows) {
    if (w.policyId !== null && w.policyId !== policy.id) continue;
    if (stored.used.has(`${w.id}:${policy.id}`)) continue;
    out.push({
      reason: w.reason as WindowReason,
      windowId: w.id,
      from: w.opensOn,
      to: w.closesOn,
      event: w.event as LifeEvent | null,
      eventDate: w.eventDate,
    });
  }
  return out.sort((a, b) => ORDER[a.reason] - ORDER[b.reason]);
}

export async function openWindows(
  s: ScopedSession,
  facts: PersonFacts,
  policy: PolicyRow,
  days: WindowDays,
  today: string,
): Promise<OpenWindow[]> {
  return windowsFor(facts, policy, days, today, await storedWindows(s, facts.personId, today));
}
