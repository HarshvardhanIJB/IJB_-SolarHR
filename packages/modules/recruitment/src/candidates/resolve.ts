import { and, eq, inArray, ne, or, sql } from '@solarhr/db/orm';
import { candidateDuplicates, candidates, type Executor } from '@solarhr/db';
import type { ApplicationRow } from '../applications/hooks';
import {
  DUPLICATE_MIN_SCORE,
  duplicateSuggestion,
  normalizeEmail,
  orderedPair,
  type MatchSubject,
} from './matching';

type CandidateRow = typeof candidates.$inferSelect;

/** Follows "merged into" links to the candidate that stands for the person now. */
export async function rootCandidate(
  ex: Executor,
  orgId: string,
  candidate: CandidateRow,
): Promise<CandidateRow> {
  let current = candidate;
  for (let hops = 0; hops < 10 && current.mergedIntoId; hops += 1) {
    const [next] = await ex
      .select()
      .from(candidates)
      .where(and(eq(candidates.orgId, orgId), eq(candidates.id, current.mergedIntoId)));
    if (!next) break;
    current = next;
  }
  return current;
}

/** All candidate ids that stand for one person: the survivor and everything merged into it. */
export async function familyIds(ex: Executor, orgId: string, rootId: string): Promise<string[]> {
  const ids = new Set([rootId]);
  let frontier = [rootId];
  for (let depth = 0; depth < 10 && frontier.length > 0; depth += 1) {
    const rows = await ex
      .select({ id: candidates.id })
      .from(candidates)
      .where(and(eq(candidates.orgId, orgId), inArray(candidates.mergedIntoId, frontier)));
    frontier = rows.map((r) => r.id).filter((id) => !ids.has(id));
    for (const id of frontier) ids.add(id);
  }
  return [...ids];
}

/**
 * The candidate an application belongs to: the candidate's account, else an exact phone or
 * e-mail match, else a new candidate. A new candidate is compared with the others and near
 * matches are stored as suggestions (never merged here).
 */
export async function resolveCandidate(
  ex: Executor,
  orgId: string,
  application: ApplicationRow,
): Promise<string> {
  const phoneKey = application.phone || null;
  const emailKey = normalizeEmail(application.email);
  const clauses = [
    application.candidateUserId ? eq(candidates.userId, application.candidateUserId) : undefined,
    phoneKey ? eq(candidates.phoneKey, phoneKey) : undefined,
    emailKey ? eq(candidates.emailKey, emailKey) : undefined,
  ].filter((c) => c !== undefined);
  if (clauses.length > 0) {
    const found = await ex
      .select()
      .from(candidates)
      .where(and(eq(candidates.orgId, orgId), or(...clauses)))
      .orderBy(candidates.createdAt)
      .limit(1);
    if (found[0]) {
      const root = await rootCandidate(ex, orgId, found[0]);
      await ex
        .update(candidates)
        .set({
          lastActivityAt: sql`now()`,
          // A candidate who signs in later is linked to their account.
          ...(application.candidateUserId && !root.userId
            ? { userId: application.candidateUserId }
            : {}),
          // Newer contact details win; the old ones stay matchable through the merged rows.
          ...(application.email && !root.email ? { email: application.email, emailKey } : {}),
        })
        .where(eq(candidates.id, root.id));
      return root.id;
    }
  }
  const [created] = await ex
    .insert(candidates)
    .values({
      orgId,
      userId: application.candidateUserId,
      fullName: application.fullName,
      phone: application.phone,
      email: application.email,
      phoneKey,
      emailKey,
      location: application.currentLocation,
      // What the candidate stated on the form seeds the searchable fields; later confirmation or
      // editing replaces them. Skills, education and the rest stay empty until a person confirms.
      totalExperienceYears: application.totalExperienceYears,
      solarExperience: application.solarExperience,
      solarExperienceYears: application.solarExperienceYears,
      createdBy: application.createdBy,
      updatedBy: application.createdBy,
    })
    .returning();
  await suggestDuplicates(ex, orgId, created!, application.currentLocation);
  return created!.id;
}

/** Compares a new candidate with the active ones and stores the near matches. */
export async function suggestDuplicates(
  ex: Executor,
  orgId: string,
  candidate: CandidateRow,
  location: string | null,
): Promise<number> {
  const others = await ex
    .select({
      id: candidates.id,
      fullName: candidates.fullName,
      phone: candidates.phoneKey,
      email: candidates.emailKey,
      location: candidates.location,
    })
    .from(candidates)
    .where(
      and(
        eq(candidates.orgId, orgId),
        eq(candidates.status, 'active'),
        ne(candidates.id, candidate.id),
      ),
    )
    .limit(5000);
  const subject: MatchSubject = {
    fullName: candidate.fullName,
    phone: candidate.phoneKey,
    email: candidate.emailKey,
    location: location ?? candidate.location,
  };
  const rows: (typeof candidateDuplicates.$inferInsert)[] = [];
  for (const other of others) {
    const hit = duplicateSuggestion(subject, other);
    if (!hit || hit.score < DUPLICATE_MIN_SCORE) continue;
    const [a, b] = orderedPair(candidate.id, other.id);
    rows.push({ orgId, candidateAId: a, candidateBId: b, reason: hit.reason, score: hit.score });
  }
  if (rows.length > 0) await ex.insert(candidateDuplicates).values(rows).onConflictDoNothing();
  return rows.length;
}
