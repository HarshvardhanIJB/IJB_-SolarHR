import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, lte, sql } from '@solarhr/db/orm';
import {
  automationRules,
  automationRuns,
  automationWebhookDeliveries,
  automationWebhookEndpoints,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  assertNoSensitiveText,
  getFieldCipher,
  hasPermission,
  notify,
  NotFoundError,
  systemActor,
  ValidationError,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import { codeOf } from '../errors';
import { automationEvents } from '../events';
import { AUDIT, automationPermissions as p, SECRET_PURPOSE } from '../permissions';
import { LIMITS } from '../pure';
import { checkWebhookUrl } from './address';
import { publicNet, sendSigned, type WebhookNet } from './send';

/*
 * Webhook endpoints and the delivery log. An endpoint's address and secret never change. The worker
 * sends what is queued and retries with a longer wait each time; the log keeps the status, the number
 * of tries and the last error as a code, never a body or a secret.
 */

/** Minutes to wait after the first, second, … failed try; after the last one the delivery fails. */
export const BACKOFF_MINUTES = [1, 5, 30, 120, 360] as const;
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;
/** A delivery left "sending" this long was lost with its worker and is tried again. */
const LEASE_MINUTES = 10;
/** A batch starts nothing new after this long: the job runs again within a minute. */
const BATCH_MS = 45_000;

function requireManage(s: ScopedSession): void {
  if (!hasPermission(s.actor, p['automation.webhook.manage'])) throw new AccessDeniedError();
}

function requireRead(s: ScopedSession): void {
  if (
    !hasPermission(s.actor, p['automation.rule.read']) &&
    !hasPermission(s.actor, p['automation.webhook.manage'])
  ) {
    throw new AccessDeniedError();
  }
}

export async function createEndpoint(
  s: ScopedSession,
  input: { name: string; url: string },
): Promise<{ id: string; secret: string }> {
  requireManage(s);
  const name = input.name.trim();
  if (!name || name.length > LIMITS.name) throw new ValidationError('errors.automation.name');
  // The name goes into a notice if the address stops answering.
  assertNoSensitiveText('name', name);
  const url = input.url.trim();
  if (url.length > 500) throw new ValidationError('errors.automation.url.invalid');
  const checked = checkWebhookUrl(url);
  if ('problem' in checked) {
    throw new ValidationError(`errors.automation.url.${checked.problem}`);
  }
  const secret = `whsec_${randomBytes(32).toString('base64url')}`;
  const secretEnc = await getFieldCipher().encrypt(secret, {
    orgId: s.actor.orgId,
    purpose: SECRET_PURPOSE,
  });
  const [row] = await s.tx
    .insert(automationWebhookEndpoints)
    .values({
      orgId: s.actor.orgId,
      name,
      url: checked.url.href,
      secretEnc,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: automationWebhookEndpoints.id });
  await s.audit({
    action: 'automation.webhook_endpoint.create',
    entityType: AUDIT.endpoint,
    entityId: row!.id,
    // The host only: a path or query often carries the receiver's token.
    after: { name, host: checked.url.host },
  });
  // The only time the secret leaves the database.
  return { id: row!.id, secret };
}

export interface EndpointView {
  id: string;
  name: string;
  url: string;
  active: boolean;
  createdAt: string;
}

export async function listEndpoints(s: ScopedSession): Promise<EndpointView[]> {
  requireRead(s);
  const whole = hasPermission(s.actor, p['automation.webhook.manage']);
  const rows = await s.tx
    .select()
    .from(automationWebhookEndpoints)
    .where(eq(automationWebhookEndpoints.orgId, s.actor.orgId))
    .orderBy(asc(automationWebhookEndpoints.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    // The whole address only for those who manage addresses.
    url: whole ? r.url : `https://${new URL(r.url).host}`,
    active: r.active,
    createdAt: r.createdAt.toISOString(),
  }));
}

async function endpoint(s: ScopedSession, id: string) {
  const [row] = await s.tx
    .select()
    .from(automationWebhookEndpoints)
    .where(
      and(
        eq(automationWebhookEndpoints.orgId, s.actor.orgId),
        eq(automationWebhookEndpoints.id, id),
      ),
    );
  if (!row) throw new NotFoundError('errors.automation.endpointNotFound');
  return row;
}

export async function setEndpointActive(
  s: ScopedSession,
  input: { id: string; active: boolean },
): Promise<void> {
  requireManage(s);
  const row = await endpoint(s, input.id);
  if (row.active === input.active) return;
  await s.tx
    .update(automationWebhookEndpoints)
    .set({ active: input.active, updatedBy: s.actor.userId })
    .where(eq(automationWebhookEndpoints.id, row.id));
  await s.audit({
    action: 'automation.webhook_endpoint.update',
    entityType: AUDIT.endpoint,
    entityId: row.id,
    before: { active: row.active },
    after: { active: input.active },
  });
}

/** Queues a message that carries nothing but its name, so the receiver can check the signature. */
export async function sendTest(
  s: ScopedSession,
  id: string,
  now: Date = new Date(),
): Promise<{ deliveryId: string }> {
  requireManage(s);
  const row = await endpoint(s, id);
  if (!row.active) throw new ValidationError('errors.automation.endpointOff');
  const [delivery] = await s.tx
    .insert(automationWebhookDeliveries)
    .values({
      orgId: s.actor.orgId,
      endpointId: row.id,
      event: 'automation.test',
      payload: { event: 'automation.test', occurredAt: now.toISOString() },
      nextAttemptAt: now,
    })
    .returning({ id: automationWebhookDeliveries.id });
  await s.audit({
    action: 'automation.webhook.test',
    entityType: AUDIT.delivery,
    entityId: delivery!.id,
    after: { endpointId: row.id },
  });
  return { deliveryId: delivery!.id };
}

export interface DeliveryView {
  id: string;
  endpointName: string;
  event: string;
  status: 'queued' | 'sending' | 'delivered' | 'failed' | 'not_sent';
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  createdAt: string;
  deliveredAt: string | null;
  nextAttemptAt: string | null;
}

export async function listDeliveries(
  s: ScopedSession,
  filter: { ruleId?: string | undefined; limit?: number | undefined } = {},
): Promise<DeliveryView[]> {
  requireRead(s);
  const rows = await s.tx
    .select({ d: automationWebhookDeliveries, name: automationWebhookEndpoints.name })
    .from(automationWebhookDeliveries)
    .innerJoin(
      automationWebhookEndpoints,
      eq(automationWebhookEndpoints.id, automationWebhookDeliveries.endpointId),
    )
    .where(
      and(
        eq(automationWebhookDeliveries.orgId, s.actor.orgId),
        filter.ruleId
          ? inArray(
              automationWebhookDeliveries.runId,
              s.tx
                .select({ id: automationRuns.id })
                .from(automationRuns)
                .where(eq(automationRuns.ruleId, filter.ruleId)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(automationWebhookDeliveries.createdAt))
    .limit(filter.limit ?? 50);
  return rows.map(({ d, name }) => ({
    id: d.id,
    endpointName: name,
    event: d.event,
    status: d.status as DeliveryView['status'],
    attempts: d.attempts,
    responseStatus: d.responseStatus,
    lastError: d.lastError,
    createdAt: d.createdAt.toISOString(),
    deliveredAt: d.deliveredAt?.toISOString() ?? null,
    nextAttemptAt: d.status === 'queued' ? d.nextAttemptAt.toISOString() : null,
  }));
}

export interface DeliveryOptions {
  /** A fixed time, for tests. */
  now?: Date;
  /** Read for each delivery, so that none is signed or scheduled with the batch's start time. */
  clock?: () => Date;
  batchMs?: number;
  /** A demo site sends nothing outside: anyone can sign in there as an administrator. */
  demo?: boolean;
  net?: WebhookNet;
  warn?: (line: string) => void;
}

/** The rule behind a delivery; none for a test sent by hand. */
async function ruleOf(db: Database, runId: string | null) {
  if (!runId) return null;
  const [found] = await db
    .select({ rule: automationRules })
    .from(automationRuns)
    .innerJoin(automationRules, eq(automationRules.id, automationRuns.ruleId))
    .where(eq(automationRuns.id, runId));
  return found?.rule ?? null;
}

/** The last try has failed: the rule shows it, and its owner is told. */
async function gaveUp(
  db: Database,
  delivery: { id: string; orgId: string; runId: string | null; endpointId: string },
  now: Date,
  warn: (line: string) => void,
): Promise<void> {
  const rule = await ruleOf(db, delivery.runId);
  if (!rule) return;
  await db
    .update(automationRules)
    .set({ troubleCode: 'webhook_failed', troubleAt: now, updatedAt: rule.updatedAt })
    .where(eq(automationRules.id, rule.id));
  try {
    const [target] = await db
      .select({ name: automationWebhookEndpoints.name })
      .from(automationWebhookEndpoints)
      .where(eq(automationWebhookEndpoints.id, delivery.endpointId));
    await withScope(db, systemActor(delivery.orgId), (s) =>
      notify(s, {
        event: automationEvents.webhookFailed,
        recipients: [rule.ownerUserId],
        vars: { ruleName: rule.name, endpointName: target?.name ?? '' },
        link: { path: `/staff/settings/automation/${rule.id}` },
      }),
    );
  } catch (error) {
    // The rule already shows the failure; a notice that cannot be sent does not undo that.
    warn(`[worker] webhook org=${delivery.orgId} delivery=${delivery.id} notice=${codeOf(error)}`);
  }
}

/** A message got through: an earlier failure shown on its rule is over. */
async function gotThrough(db: Database, runId: string | null): Promise<void> {
  const rule = await ruleOf(db, runId);
  if (rule?.troubleCode !== 'webhook_failed') return;
  await db
    .update(automationRules)
    .set({ troubleCode: null, troubleAt: null, updatedAt: rule.updatedAt })
    .where(eq(automationRules.id, rule.id));
}

export interface DeliveryResult {
  delivered: number;
  retried: number;
  failed: number;
  notSent: number;
}

const minutes = (at: Date, n: number) => new Date(at.getTime() + n * 60_000);

/** Sends what is due, across companies. Each delivery is claimed first, then sent outside any transaction. */
export async function runWebhookDeliveries(
  db: Database,
  options: DeliveryOptions = {},
): Promise<DeliveryResult> {
  const fixed = options.now;
  const clock = options.clock ?? (fixed ? () => fixed : () => new Date());
  const started = clock();
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const t = automationWebhookDeliveries;
  const openAt = (at: Date) =>
    and(inArray(t.status, ['queued', 'sending']), lte(t.nextAttemptAt, at));
  const due = await db
    .select({ id: t.id, orgId: t.orgId, endpointId: t.endpointId })
    .from(t)
    .where(openAt(started))
    .orderBy(asc(t.nextAttemptAt))
    .limit(100);
  // Addresses that did not answer in this batch: their other messages wait for the next one.
  const silent = new Set<string>();
  const result: DeliveryResult = { delivered: 0, retried: 0, failed: 0, notSent: 0 };

  for (const item of due) {
    const now = clock();
    if (now.getTime() - started.getTime() >= (options.batchMs ?? BATCH_MS)) break;
    if (silent.has(item.endpointId)) continue;
    try {
      const [claimed] = await db
        .update(t)
        .set({
          status: 'sending',
          attempts: sql`${t.attempts} + 1`,
          nextAttemptAt: minutes(now, LEASE_MINUTES),
        })
        .where(and(eq(t.id, item.id), openAt(now)))
        .returning();
      if (!claimed) continue;
      // Claimed more often than it may be tried: earlier workers died holding it.
      if (claimed.attempts > MAX_ATTEMPTS) {
        await db
          .update(t)
          .set({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'send_failed' })
          .where(eq(t.id, claimed.id));
        result.failed += 1;
        await gaveUp(db, claimed, now, warn);
        continue;
      }
      const [target] = await db
        .select()
        .from(automationWebhookEndpoints)
        .where(eq(automationWebhookEndpoints.id, claimed.endpointId));

      if (options.demo || !target?.active) {
        await db
          .update(t)
          .set({
            status: 'not_sent',
            attempts: claimed.attempts - 1,
            lastError: options.demo ? 'demo_site' : 'endpoint_off',
          })
          .where(eq(t.id, claimed.id));
        result.notSent += 1;
        continue;
      }

      const secret = await getFieldCipher().decrypt(target.secretEnc, {
        orgId: claimed.orgId,
        purpose: SECRET_PURPOSE,
      });
      const sent = await sendSigned(
        {
          url: target.url,
          secret,
          body: JSON.stringify({ id: claimed.id, ...claimed.payload }),
          deliveryId: claimed.id,
          event: claimed.event,
          at: now,
        },
        options.net ?? publicNet,
      );
      if (sent.ok) {
        await db
          .update(t)
          .set({
            status: 'delivered',
            responseStatus: sent.status,
            lastError: null,
            deliveredAt: now,
          })
          .where(eq(t.id, claimed.id));
        result.delivered += 1;
        await gotThrough(db, claimed.runId);
        continue;
      }
      if (sent.error === 'timeout' || sent.error === 'connection_failed') silent.add(target.id);
      // A refused address is not a passing fault: it is not tried again.
      const final = claimed.attempts >= MAX_ATTEMPTS || sent.error === 'address_refused';
      await db
        .update(t)
        .set({
          status: final ? 'failed' : 'queued',
          responseStatus: sent.status,
          lastError: sent.error,
          nextAttemptAt: minutes(now, BACKOFF_MINUTES[claimed.attempts - 1] ?? 0),
        })
        .where(eq(t.id, claimed.id));
      if (final) {
        result.failed += 1;
        warn(`[worker] webhook org=${claimed.orgId} delivery=${claimed.id} code=${sent.error}`);
        await gaveUp(db, claimed, now, warn);
      } else result.retried += 1;
    } catch (error) {
      // The line names the delivery and the kind of failure only.
      warn(`[worker] webhook org=${item.orgId} delivery=${item.id} code=${codeOf(error)}`);
      try {
        // Still "sending": write the fault down, and count the try like any other.
        const [stuck] = await db
          .select()
          .from(t)
          .where(and(eq(t.id, item.id), eq(t.status, 'sending')));
        if (!stuck) continue;
        const final = stuck.attempts >= MAX_ATTEMPTS;
        await db
          .update(t)
          .set({
            status: final ? 'failed' : 'queued',
            lastError: 'send_failed',
            nextAttemptAt: minutes(now, BACKOFF_MINUTES[stuck.attempts - 1] ?? 0),
          })
          .where(eq(t.id, stuck.id));
        if (final) {
          result.failed += 1;
          await gaveUp(db, stuck, now, warn);
        } else result.retried += 1;
      } catch (second) {
        // The database itself is down: the lease brings the delivery back.
        warn(`[worker] webhook org=${item.orgId} delivery=${item.id} code=${codeOf(second)}`);
      }
    }
  }
  return result;
}
