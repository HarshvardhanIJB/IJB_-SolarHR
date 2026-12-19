import { createHash } from 'node:crypto';
import {
  approveRequest,
  loadActor,
  rejectRequest,
  systemActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalAssignments, approvalRequests, users, type Database } from '@solarhr/db';
import type { StoryClock } from './clock';

/*
 * What every chapter of the demo story works with: the database, the organisation, the clock, and
 * the invented people acting in it. Every write goes through a module service run as a named demo
 * login (`as`), and every approval is decided by a second person through the approval engine.
 */

export const DEMO_DOMAIN = 'demo.solarhr.test';

/** Stable uuid (v5-style layout) for a story row, so a second run finds the same one. */
export function storyId(name: string): string {
  const hex = createHash('sha1').update(`solarhr-demo:story:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}

/** The engine's refusals of a person for a step (not theirs, their own, about them, done twice). */
const REFUSALS = new Set([
  'errors.approvals.notAnApprover',
  'errors.approvals.makerChecker',
  'errors.approvals.subjectChecker',
  'errors.approvals.alreadyApproved',
  'errors.core.makerChecker',
  'errors.core.accessDenied',
  'errors.core.notFound',
]);
export const isRefusal = (error: unknown): boolean =>
  REFUSALS.has(String((error as { code?: string }).code ?? ''));

/** A chapter's own account of what it did: counts, and the parts it skipped with the reason. */
export class Tally {
  private readonly counts = new Map<string, number>();
  readonly skipped: string[] = [];

  /** Where the chapter's time went, in milliseconds (its slower steps are logged on a line of their own). */
  readonly spent = new Map<string, number>();
  async timed<R>(step: string, work: () => Promise<R>): Promise<R> {
    const from = performance.now();
    try {
      return await work();
    } finally {
      this.spent.set(step, (this.spent.get(step) ?? 0) + performance.now() - from);
    }
  }

  add(what: string, n = 1): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + n);
  }

  get(what: string): number {
    return this.counts.get(what) ?? 0;
  }

  skip(reason: string): void {
    this.skipped.push(reason);
  }

  /** Something the chapter is waiting for, said in plain words on its line (not a skip, not a failure). */
  readonly notes: string[] = [];
  note(text: string): void {
    if (!this.notes.includes(text)) this.notes.push(text);
  }

  /** "3 periods kept, 12 days added" in the order the counts were first made. */
  line(order: string[] = []): string {
    const keys = [...new Set([...order, ...this.counts.keys()])];
    const parts = keys.map((k) => `${this.counts.get(k) ?? 0} ${k}`);
    const counts = parts.length > 0 ? parts.join(', ') : 'nothing to do';
    return this.notes.length > 0 ? `${counts}; ${this.notes.join('; ')}` : counts;
  }
}

export class StoryContext {
  private readonly actors = new Map<string, Actor>();
  private readonly actorsById = new Map<string, Actor>();
  private readonly userIds = new Map<string, string>();
  /** Values chapters hand to later chapters within one run (ids found or made). */
  readonly shared = new Map<string, unknown>();

  constructor(
    readonly db: Database,
    readonly orgId: string,
    readonly clock: StoryClock,
  ) {}

  get today(): string {
    return this.clock.today;
  }

  /** The user id of a demo login by the local part of its address (`hradmin`, `comp.reviewer`). */
  async userId(key: string): Promise<string> {
    const known = this.userIds.get(key);
    if (known) return known;
    const [row] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, this.orgId), eq(users.email, `${key}@${DEMO_DOMAIN}`)));
    if (!row) throw new Error(`demo login ${key} is missing`);
    this.userIds.set(key, row.id);
    return row.id;
  }

  async hasUser(key: string): Promise<boolean> {
    try {
      await this.userId(key);
      return true;
    } catch {
      return false;
    }
  }

  /** The actor of a demo login, with its roles as of today. */
  async actor(key: string): Promise<Actor> {
    const known = this.actors.get(key);
    if (known) return known;
    const actor = await loadActor(this.db, {
      orgId: this.orgId,
      userId: await this.userId(key),
      on: this.today,
    });
    this.actors.set(key, actor);
    return actor;
  }

  /** Forgets cached actors (after a chapter gives a login a new role). */
  forgetActors(): void {
    this.actors.clear();
    this.actorsById.clear();
  }

  as<R>(key: string, work: (s: ScopedSession) => Promise<R>): Promise<R> {
    return this.actor(key).then((actor) => withScope(this.db, actor, work));
  }

  /** Acts as a login known by its user id (a manager found through the reporting line). */
  async asUser<R>(userId: string, work: (s: ScopedSession) => Promise<R>): Promise<R> {
    let actor = this.actorsById.get(userId);
    if (!actor) {
      actor = await loadActor(this.db, { orgId: this.orgId, userId, on: this.today });
      this.actorsById.set(userId, actor);
    }
    return withScope(this.db, actor, work);
  }

  /** The system session the modules' own jobs use (recomputing days, accrual). */
  asSystem<R>(work: (s: ScopedSession) => Promise<R>): Promise<R> {
    return withScope(this.db, systemActor(this.orgId), work);
  }

  /** The latest approval request of a record. */
  async requestOf(
    entityType: string,
    entityId: string,
  ): Promise<{ id: string; status: string } | undefined> {
    const [row] = await this.db
      .select({ id: approvalRequests.id, status: approvalRequests.status })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.orgId, this.orgId),
          eq(approvalRequests.entityType, entityType),
          eq(approvalRequests.entityId, entityId),
        ),
      )
      .orderBy(desc(approvalRequests.createdAt))
      .limit(1);
    return row;
  }

  async approve(requestId: string, by: string, now: Date, comment: string | null = null) {
    await this.as(by, (s) => approveRequest(s, requestId, { comment }, { now }));
  }

  async reject(requestId: string, by: string, now: Date, comment: string) {
    await this.as(by, (s) => rejectRequest(s, requestId, { comment }, { now }));
  }

  /**
   * Approves every pending step of a record's request in turn, each by the first of `by` that may
   * act on it (the engine refuses the maker and repeat approvers; the next name is tried). Those the
   * engine assigned to the step are asked first: anyone else is refused, unless a delegation covers
   * them, and a refusal costs as much time as an approval.
   */
  async approveAll(entityType: string, entityId: string, by: string[], now: Date) {
    for (let round = 0; round < 6; round += 1) {
      const request = await this.requestOf(entityType, entityId);
      if (!request || request.status !== 'pending') return request?.status ?? 'none';
      const assigned = await this.db
        .select({ approverId: approvalAssignments.approverId })
        .from(approvalAssignments)
        .where(
          and(
            eq(approvalAssignments.requestId, request.id),
            eq(approvalAssignments.status, 'pending'),
          ),
        );
      const named: string[] = [];
      for (const key of by) if (await this.hasUser(key)) named.push(await this.userId(key));
      const holds = new Set(assigned.map((a) => a.approverId));
      const order = [...new Set([...named.filter((id) => holds.has(id)), ...holds, ...named])];
      const refusals = new Set<string>();
      let decided = false;
      for (const userId of order) {
        try {
          await this.asUser(userId, (s) =>
            approveRequest(s, request.id, { comment: null }, { now }),
          );
          decided = true;
          break;
        } catch (error) {
          // Not this person's step (or refused as maker, subject or repeat approver): the next.
          if (!isRefusal(error)) throw error;
          refusals.add(String((error as { code?: string }).code));
        }
      }
      if (!decided)
        throw new Error(
          `nobody of ${by.join(', ')} could approve ${entityType} (${[...refusals].join(', ')})`,
        );
    }
    return (await this.requestOf(entityType, entityId))?.status ?? 'none';
  }
}
