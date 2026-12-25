import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { taxDeclarationSettings, taxWindows } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  hasPermission,
  submitForApproval,
  type ApprovalOutcomeHandler,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT, WINDOW_ENTITY } from './constants';
import { requirePermission, today } from './context';
import { ruleBook, taxYearRulesOn, type TaxYearRules } from './pack';
import { addDays } from './pure';

/*
 * The dates of each tax year: when declaring opens and closes, the proof window and the month from
 * which runs count verified amounts only. They move tax, so one user proposes them and another
 * approves. The joiner's window (days from the joining date) is a plain setting.
 */

export type TaxWindow = typeof taxWindows.$inferSelect;

/** The approved dates of a tax year, or null. */
export async function activeWindow(s: ScopedSession, taxYear: string): Promise<TaxWindow | null> {
  const [row] = await s.tx
    .select()
    .from(taxWindows)
    .where(
      and(
        eq(taxWindows.orgId, s.actor.orgId),
        eq(taxWindows.taxYear, taxYear),
        eq(taxWindows.status, 'active'),
      ),
    );
  return row ?? null;
}

export interface Settings {
  joinerDays: number;
  onboardingHeads: Record<string, string>;
}

export async function readSettings(s: ScopedSession): Promise<Settings> {
  const [row] = await s.tx
    .select()
    .from(taxDeclarationSettings)
    .where(eq(taxDeclarationSettings.orgId, s.actor.orgId));
  return { joinerDays: row?.joinerDays ?? 30, onboardingHeads: row?.onboardingHeads ?? {} };
}

export async function saveJoinerDays(s: ScopedSession, joinerDays: number): Promise<void> {
  requirePermission(s, 'tax.window.manage');
  if (!Number.isInteger(joinerDays) || joinerDays < 0 || joinerDays > 366)
    throw new ValidationError('errors.tax.badDays');
  await s.tx
    .insert(taxDeclarationSettings)
    .values({ orgId: s.actor.orgId, joinerDays, updatedBy: s.actor.userId })
    .onConflictDoUpdate({
      target: taxDeclarationSettings.orgId,
      set: { joinerDays, updatedBy: s.actor.userId, updatedAt: sql`now()` },
    });
  await s.audit({
    action: 'update',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    metadata: { joinerDays },
  });
}

/** The tax years a date can concern: the one it falls in and the next, where the pack has them. */
export async function yearsAround(s: ScopedSession, date: string): Promise<TaxYearRules[]> {
  const book = await ruleBook(s);
  const current = taxYearRulesOn(book, date);
  if (!current) return [];
  const next = taxYearRulesOn(book, addDays(current.end, 1));
  return next ? [current, next] : [current];
}

export interface WindowYear {
  taxYear: string;
  start: string;
  end: string;
  active: TaxWindow | null;
  pending: TaxWindow | null;
}

export interface WindowSettings {
  today: string;
  years: WindowYear[];
  joinerDays: number;
  canManage: boolean;
}

export async function getWindowSettings(s: ScopedSession): Promise<WindowSettings> {
  if (!hasPermission(s.actor, 'tax.window.manage')) requirePermission(s, 'tax.window.read');
  const on = await today(s);
  const years = await yearsAround(s, on);
  const rows = years.length
    ? await s.tx
        .select()
        .from(taxWindows)
        .where(
          and(
            eq(taxWindows.orgId, s.actor.orgId),
            inArray(
              taxWindows.taxYear,
              years.map((y) => y.label),
            ),
            inArray(taxWindows.status, ['active', 'pending']),
          ),
        )
        .orderBy(asc(taxWindows.createdAt))
    : [];
  return {
    today: on,
    years: years.map((y) => ({
      taxYear: y.label,
      start: y.start,
      end: y.end,
      active: rows.find((r) => r.taxYear === y.label && r.status === 'active') ?? null,
      pending: rows.find((r) => r.taxYear === y.label && r.status === 'pending') ?? null,
    })),
    joinerDays: (await readSettings(s)).joinerDays,
    canManage: hasPermission(s.actor, 'tax.window.manage'),
  };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'errors.tax.badDate');
export const windowInput = z.strictObject({
  taxYear: z.string().min(1).max(20),
  declareOpens: date,
  declareCloses: date,
  proofOpens: date,
  proofCloses: date,
  /** YYYY-MM of the first pay month that counts verified amounts only. */
  verifiedOnlyFrom: z.string().regex(/^\d{4}-\d{2}$/, 'errors.tax.badDate'),
});
export type WindowInput = z.input<typeof windowInput>;

const shortDate = (value: string) => {
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y, m - 1, d)));
};

export async function proposeWindow(s: ScopedSession, input: WindowInput): Promise<{ id: string }> {
  requirePermission(s, 'tax.window.manage');
  const value = windowInput.parse(input);
  const year = (await yearsAround(s, await today(s))).find((y) => y.label === value.taxYear);
  if (!year) throw new ValidationError('errors.tax.unknownYear');
  const cutoff = `${value.verifiedOnlyFrom}-01`;
  if (
    value.declareOpens > value.declareCloses ||
    value.proofOpens > value.proofCloses ||
    cutoff < year.start ||
    cutoff > year.end ||
    value.proofOpens > cutoff
  )
    throw new ValidationError('errors.tax.badDates');
  const [waiting] = await s.tx
    .select({ id: taxWindows.id })
    .from(taxWindows)
    .where(
      and(
        eq(taxWindows.orgId, s.actor.orgId),
        eq(taxWindows.taxYear, year.label),
        eq(taxWindows.status, 'pending'),
      ),
    );
  if (waiting) throw new ConflictError('errors.tax.windowWaiting');
  const [row] = await s.tx
    .insert(taxWindows)
    .values({
      orgId: s.actor.orgId,
      taxYear: year.label,
      yearStart: year.start,
      yearEnd: year.end,
      declareOpens: value.declareOpens,
      declareCloses: value.declareCloses,
      proofOpens: value.proofOpens,
      proofCloses: value.proofCloses,
      verifiedOnlyFrom: cutoff,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'propose',
    entityType: AUDIT.window,
    entityId: row!.id,
    metadata: {
      taxYear: year.label,
      declareOpens: value.declareOpens,
      declareCloses: value.declareCloses,
      proofOpens: value.proofOpens,
      proofCloses: value.proofCloses,
      verifiedOnlyFrom: cutoff,
    },
  });
  await submitForApproval(s, {
    entityType: WINDOW_ENTITY,
    entityId: row!.id,
    makerId: s.actor.userId!,
    title: `Tax declaration dates ${year.label}: declare ${shortDate(value.declareOpens)} to ${shortDate(value.declareCloses)}, proofs ${shortDate(value.proofOpens)} to ${shortDate(value.proofCloses)}, verified amounts only from ${shortDate(cutoff)}`,
    facts: {},
  });
  return { id: row!.id };
}

async function pendingWindow(s: ScopedSession, id: string): Promise<TaxWindow> {
  const [row] = await s.tx
    .select()
    .from(taxWindows)
    .where(and(eq(taxWindows.orgId, s.actor.orgId), eq(taxWindows.id, id)))
    .for('update');
  if (!row) throw new NotFoundError();
  if (row.status !== 'pending') throw new ConflictError('errors.tax.alreadyDecided');
  return row;
}

export const onWindowApproved: ApprovalOutcomeHandler = async ({ session, trusted, request }) => {
  const row = await pendingWindow(trusted, request.entityId);
  await trusted.tx
    .update(taxWindows)
    .set({ status: 'superseded', updatedBy: session.actor.userId })
    .where(
      and(
        eq(taxWindows.orgId, trusted.actor.orgId),
        eq(taxWindows.taxYear, row.taxYear),
        eq(taxWindows.status, 'active'),
      ),
    );
  await trusted.tx
    .update(taxWindows)
    .set({ status: 'active', updatedBy: session.actor.userId })
    .where(eq(taxWindows.id, row.id));
};

export const onWindowRejected: ApprovalOutcomeHandler = async ({ session, trusted, request }) => {
  const row = await pendingWindow(trusted, request.entityId);
  await trusted.tx
    .update(taxWindows)
    .set({ status: 'rejected', updatedBy: session.actor.userId })
    .where(eq(taxWindows.id, row.id));
};

/** A tax year by its label among the last, the current and the next. */
export async function yearByLabel(s: ScopedSession, label: string): Promise<TaxYearRules | null> {
  const on = await today(s);
  const around = await yearsAround(s, on);
  const found = around.find((y) => y.label === label);
  if (found) return found;
  const current = around[0];
  if (!current) return null;
  const previous = taxYearRulesOn(await ruleBook(s), addDays(current.start, -1));
  return previous?.label === label ? previous : null;
}
