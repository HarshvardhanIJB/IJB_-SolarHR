import { z } from 'zod';
import { AccessDeniedError, listInbox, type ScopedSession } from '@solarhr/core';
import { findRegularisations } from '@solarhr/module-attendance';
import { findClaims } from '@solarhr/module-expenses';
import { findCases } from '@solarhr/module-helpdesk';
import { findLeaveRequests } from '@solarhr/module-leave';
import { findPeople, findPersonDocuments } from '@solarhr/module-people';
import { findCandidates } from '@solarhr/module-recruitment';
import { findTrips } from '@solarhr/module-travel';
import { authedProcedure, router } from '../trpc';

/*
 * Global search (UI-07), for the command palette. Each group is one module's own finder, which
 * applies the rules of the screen it links to and returns nothing to a person without them, so a
 * group that is empty and a group that is not allowed look the same. Pages and actions are matched
 * in the browser, from what the server already offered the person (`home.nav`).
 *
 * Only names, titles, numbers, dates and statuses leave this file: no amounts, no identifiers, no
 * phone or personal e-mail, no file content and no message text. Confidential matters are not
 * searched at all.
 */

/** Matches per group. */
export const SEARCH_LIMIT = 5;
/** Fewer typed characters than this find nothing. */
export const SEARCH_MIN_LENGTH = 2;
/** Approvals waiting are matched on their title among this many, oldest first (as the inbox lists). */
const INBOX_SCAN = 200;

export type SearchGroupKind =
  | 'people'
  | 'candidates'
  | 'documents'
  | 'leave'
  | 'corrections'
  | 'expenses'
  | 'travel'
  | 'helpdesk'
  | 'approvals';

export interface SearchHit {
  id: string;
  href: string;
  title: string;
  /** Plain pieces of the context line, as recorded. */
  details: string[];
  /** Dates of the context line, formatted by the screen. */
  from?: string;
  to?: string;
  /** A status the screen puts into words. */
  status?: string;
}

export interface SearchGroup {
  kind: SearchGroupKind;
  items: SearchHit[];
}

const present = (parts: (string | null | undefined)[]): string[] =>
  parts.filter((part): part is string => !!part);

/** The words to find: lower case, at most five. */
export function searchWords(q: string): string[] {
  const text = q.trim().toLowerCase();
  return text.length < SEARCH_MIN_LENGTH ? [] : text.split(/\s+/).slice(0, 5);
}

/** One after another: everything reads on the session's one connection. */
export async function globalSearch(s: ScopedSession, q: string): Promise<SearchGroup[]> {
  if (s.actor.userType !== 'staff') throw new AccessDeniedError();
  const words = searchWords(q);
  if (words.length === 0) return [];
  const groups: SearchGroup[] = [];
  const add = (kind: SearchGroupKind, items: SearchHit[]) => {
    if (items.length > 0) groups.push({ kind, items });
  };

  add(
    'people',
    (await findPeople(s, words, SEARCH_LIMIT)).map((p) => ({
      id: p.personId,
      href: `/staff/people/${p.personId}`,
      title: p.fullName,
      details: present([p.employeeCode, p.title, p.department]),
    })),
  );
  add(
    'candidates',
    (await findCandidates(s, words, SEARCH_LIMIT)).map((c) => ({
      id: c.id,
      href: `/staff/hiring/candidates/${c.id}`,
      title: c.fullName,
      details: present([c.openingTitle, c.stageName]),
    })),
  );
  add(
    'documents',
    (await findPersonDocuments(s, words, SEARCH_LIMIT)).map((d) => ({
      id: d.id,
      href: `/staff/people/${d.personId}?tab=documents`,
      title: d.title,
      details: [d.typeName, d.personName],
    })),
  );
  add(
    'leave',
    (await findLeaveRequests(s, words, SEARCH_LIMIT)).map((r) => ({
      id: r.id,
      href: r.mine ? '/staff/leave' : '/staff/leave/requests',
      title: r.personName,
      details: [r.typeName],
      from: r.fromDate,
      to: r.toDate,
      status: r.status,
    })),
  );
  add(
    'corrections',
    (await findRegularisations(s, words, SEARCH_LIMIT)).map((r) => ({
      id: r.id,
      href: r.mine ? '/staff/attendance' : '/staff/attendance/regularisations',
      title: r.personName,
      details: [],
      from: r.workDate,
      status: r.status,
    })),
  );
  add(
    'expenses',
    (await findClaims(s, words, SEARCH_LIMIT)).map((c) => ({
      id: c.id,
      href: c.mine ? `/staff/me/claims/${c.id}` : `/staff/expenses/claims/${c.id}`,
      title: present([c.serial, c.purpose]).join(' · '),
      details: [c.personName],
      status: c.status,
    })),
  );
  add(
    'travel',
    (await findTrips(s, words, SEARCH_LIMIT)).map((t) => ({
      id: t.id,
      href: t.mine ? `/staff/me/trips/${t.id}` : `/staff/travel/${t.id}`,
      title: present([t.serial, t.purpose]).join(' · '),
      details: [t.personName],
      ...(t.startsOn ? { from: t.startsOn } : {}),
      status: t.status,
    })),
  );
  add(
    'helpdesk',
    (await findCases(s, words, SEARCH_LIMIT)).map((c) => ({
      id: c.id,
      href: `/staff/help/${c.id}`,
      title: `${c.reference} · ${c.subject}`,
      details: [c.categoryName],
      status: c.status,
    })),
  );

  // The engine's own inbox: only what waits for this person, directly or by delegation.
  const waiting = await listInbox(s, { limit: INBOX_SCAN });
  const matched = new Map(
    waiting
      .filter((item) => words.every((word) => item.title.toLowerCase().includes(word)))
      .map((item) => [item.requestId, item]),
  );
  add(
    'approvals',
    [...matched.values()].slice(0, SEARCH_LIMIT).map((item) => ({
      id: item.requestId,
      href: `/staff/approvals?request=${item.requestId}`,
      title: item.title,
      details: [item.stepName],
    })),
  );
  return groups;
}

export const search = router({
  /** What the palette shows as the person types. */
  query: authedProcedure
    .input(z.object({ q: z.string().max(100) }))
    .query(({ ctx, input }) => ctx.scope((s) => globalSearch(s, input.q))),
});
