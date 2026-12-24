import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { benefitEnrolments, benefitEsiCover, benefitWindows } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import type { LifeEvent, WindowReason } from './constants';
import type { PersonFacts } from './context';
import { periodOf, type PolicyRow, type PolicyTerms, type WindowDays } from './policies';
import { inRange, joiningWindow, rateFor, renewalWindow } from './pure';

/* Who may enrol in a policy, and when a window is open for them. All from the policy's data. */

export type EligibilityProblem = 'not_active' | 'ended' | 'entity' | 'type' | 'grade' | 'esi';

/** Covered by ESI: what the person's last locked payroll run said (none yet counts as not covered). */
export async function esiCovered(s: ScopedSession, personId: string): Promise<boolean> {
  const [row] = await s.tx
    .select({ covered: benefitEsiCover.covered })
    .from(benefitEsiCover)
    .where(and(eq(benefitEsiCover.orgId, s.actor.orgId), eq(benefitEsiCover.personId, personId)));
  return row?.covered ?? false;
}

export function eligibility(
  policy: PolicyRow,
  facts: PersonFacts,
  terms: PolicyTerms | null,
  esi: boolean,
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
  if (policy.excludesEsi && esi) return 'esi';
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

/** The windows open today for a person and a policy, the most specific first. */
export async function openWindows(
  s: ScopedSession,
  facts: PersonFacts,
  policy: PolicyRow,
  days: WindowDays,
  today: string,
): Promise<OpenWindow[]> {
  const period = periodOf(policy);
  const out: OpenWindow[] = [];
  const computed = (reason: 'joining' | 'renewal', range: { from: string; to: string } | null) => {
    if (range && inRange(today, range))
      out.push({ reason, windowId: null, ...range, event: null, eventDate: null });
  };
  computed('joining', joiningWindow(facts.joinedOn, period, days.joinWindowDays));
  if (facts.joinedOn < period.from)
    computed('renewal', renewalWindow(period, days.renewalWindowDays));

  const stored = await s.tx
    .select()
    .from(benefitWindows)
    .where(
      and(
        eq(benefitWindows.orgId, s.actor.orgId),
        eq(benefitWindows.personId, facts.personId),
        or(isNull(benefitWindows.policyId), eq(benefitWindows.policyId, policy.id)),
        lte(benefitWindows.opensOn, today),
        gte(benefitWindows.closesOn, today),
      ),
    );
  if (stored.length > 0) {
    // A window of its own (a life event, or HR's) is used once per policy.
    const used = await s.tx
      .select({ windowId: benefitEnrolments.windowId })
      .from(benefitEnrolments)
      .where(
        and(
          eq(benefitEnrolments.orgId, s.actor.orgId),
          eq(benefitEnrolments.policyId, policy.id),
          inArray(
            benefitEnrolments.windowId,
            stored.map((w) => w.id),
          ),
          inArray(benefitEnrolments.status, ['pending', 'approved']),
        ),
      );
    const taken = new Set(used.map((u) => u.windowId));
    for (const w of stored)
      if (!taken.has(w.id))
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
