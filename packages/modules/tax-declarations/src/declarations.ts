import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import { employments, taxDeclarations, taxRegimeReopens } from '@solarhr/db';
import { ConflictError, ValidationError, maskSensitive, type ScopedSession } from '@solarhr/core';
import { joiningDeclarationYears, joiningTaxDeclaration } from '@solarhr/module-onboarding';
import { hasTaxDeducted } from '@solarhr/module-payroll-run';
import { z } from 'zod';
import { AUDIT } from './constants';
import { delegated, lockDeclaration, orgDates, ownPerson, today } from './context';
import {
  declarationDataSchema,
  emptyData,
  openData,
  sealData,
  type DeclarationData,
  type DeclarationDataInput,
} from './data';
import {
  itemsOf,
  latestDecisions,
  proofsOf,
  acceptedAmount,
  standing,
  type StatementPart,
} from './items';
import { ruleBook, taxYearRulesOn, type TaxYearRules } from './pack';
import {
  addDays,
  between,
  itemStatusOf,
  lastDayOfMonth,
  monthOfTaxYear,
  regimeLocked,
  HOME_LOAN_ITEM,
  type ItemKind,
  type ItemStatus,
} from './pure';
import { activeWindow, readSettings, yearsAround, type TaxWindow } from './windows';

export type Regime = 'new' | 'old';
export type VersionRow = typeof taxDeclarations.$inferSelect;
/** What of a version the declaration in force is read from (the pay engine gets no more). */
export type VersionFacts = Pick<
  VersionRow,
  'id' | 'versionNo' | 'status' | 'regime' | 'dataEnc' | 'reopenId' | 'submittedAt'
>;

/** The declaration in force for a person and a tax year. */
export interface InForce {
  versionId: string | null;
  versionNo: number;
  regime: Regime | null;
  data: DeclarationData;
  /** `onboarding`: the joining declaration, the starting version of the joining year. */
  source: 'declaration' | 'onboarding';
  submittedAt: Date | null;
  /** Payroll reopened the regime for this year and a version used it. */
  regimeReopened: boolean;
  /**
   * Amounts of the joining declaration that no head of the year takes (rent without months or city,
   * a head HR added): paise by the onboarding key. The engine is given them as they are, so the run
   * sheet warns of each; the employee is told until they declare for themselves.
   */
  notCounted: Record<string, bigint>;
}

export async function versionsOf(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: string,
): Promise<Map<string, VersionRow[]>> {
  const out = new Map<string, VersionRow[]>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select()
    .from(taxDeclarations)
    .where(
      and(
        eq(taxDeclarations.orgId, s.actor.orgId),
        inArray(taxDeclarations.personId, [...personIds]),
        eq(taxDeclarations.taxYear, taxYear),
      ),
    )
    .orderBy(asc(taxDeclarations.versionNo));
  for (const row of rows) out.set(row.personId, [...(out.get(row.personId) ?? []), row]);
  return out;
}

/**
 * The joining declaration as the starting version of the joining tax year. Its head keys are the
 * onboarding screen's; the settings say which pack head each prefills (a rent total has no months or
 * city, so rent is declared afresh).
 */
export async function startingDeclaration(
  s: ScopedSession,
  personId: string,
  rules: Pick<TaxYearRules, 'start' | 'end' | 'heads'>,
  options: { unseen?: boolean } = {},
): Promise<InForce | null> {
  // The year first, without any amount: a declaration of another year is not opened (or audited).
  const year = (
    await joiningDeclarationYears(delegated(s, ['onboarding.case.read']), [personId])
  ).get(personId);
  if (!year || year.start !== rules.start || year.end !== rules.end) return null;
  const joining = await joiningTaxDeclaration(
    delegated(s, ['onboarding.case.read', 'sensitive.salary.reveal']),
    personId,
    {
      reason: 'Joining declaration read as the starting tax declaration',
      ...(options.unseen ? { unseen: true } : {}),
    },
  );
  if (!joining) return null;
  const { onboardingHeads } = await readSettings(s);
  const known = new Set(rules.heads.map((h) => h.key));
  const data = emptyData();
  const notCounted: Record<string, bigint> = {};
  let homeLoan = 0n;
  for (const [key, amount] of Object.entries(joining.heads)) {
    const target = onboardingHeads[key] ?? key;
    if (amount === 0n) continue;
    if (target === HOME_LOAN_ITEM) homeLoan += amount;
    else if (known.has(target))
      data.claims[target] = String(BigInt(data.claims[target] ?? '0') + amount);
    else notCounted[key] = amount;
  }
  if (homeLoan > 0n) data.homeLoanInterest = String(homeLoan);
  if (joining.previousEmployer)
    data.previousEmployer = {
      name: joining.previousEmployer.name ?? 'Earlier employer',
      income: String(joining.previousEmployer.incomePaise),
      taxDeducted: String(joining.previousEmployer.taxDeductedPaise),
      exemptions: '0',
      professionalTax: '0',
    };
  return {
    versionId: null,
    versionNo: 0,
    regime: joining.regime === 'old' || joining.regime === 'new' ? joining.regime : null,
    data,
    source: 'onboarding',
    submittedAt: null,
    regimeReopened: false,
    notCounted,
  };
}

/** The latest submitted version, else the joining year's starting version, else null. */
export async function inForceOf(
  s: ScopedSession,
  personId: string,
  rules: Pick<TaxYearRules, 'label' | 'start' | 'end' | 'heads'>,
  versions?: readonly VersionFacts[],
  options: { unseen?: boolean } = {},
): Promise<InForce | null> {
  const rows = versions ?? (await versionsOf(s, [personId], rules.label)).get(personId) ?? [];
  const submitted = rows.filter((r) => r.status === 'submitted');
  const latest = submitted.at(-1);
  if (!latest) return startingDeclaration(s, personId, rules, options);
  return {
    versionId: latest.id,
    versionNo: latest.versionNo,
    regime: latest.regime as Regime | null,
    data: await openData(s, latest.dataEnc),
    source: 'declaration',
    submittedAt: latest.submittedAt,
    regimeReopened: submitted.some((r) => r.reopenId !== null),
    notCounted: {},
  };
}

export async function openReopen(s: ScopedSession, personId: string, taxYear: string) {
  const [row] = await s.tx
    .select()
    .from(taxRegimeReopens)
    .where(
      and(
        eq(taxRegimeReopens.orgId, s.actor.orgId),
        eq(taxRegimeReopens.personId, personId),
        eq(taxRegimeReopens.taxYear, taxYear),
        inArray(taxRegimeReopens.status, ['pending', 'approved']),
      ),
    );
  return row ?? null;
}

export interface YearState {
  window: TaxWindow | null;
  declarationOpen: boolean;
  declarationCloses: string | null;
  proofsOpen: boolean;
  proofsClose: string | null;
  /** The last day of the person's own joiner window, when it is open. */
  joinerUntil: string | null;
}

/**
 * The first day of the person's latest continuous service. A seat move closes a row and opens a new
 * one that the old row names as its continuation: that is not a joining.
 */
async function joinedOn(s: ScopedSession, personId: string): Promise<string | null> {
  const rows = await s.tx
    .select({
      id: employments.id,
      start: employments.startDate,
      continuedBy: employments.continuedByEmploymentId,
    })
    .from(employments)
    .where(and(eq(employments.orgId, s.actor.orgId), eq(employments.personId, personId)))
    .orderBy(desc(employments.startDate));
  const live = rows.find((r) => r.continuedBy === null);
  if (!live) return null;
  return rows.reduce(
    (first, r) => (r.continuedBy === live.id && r.start < first ? r.start : first),
    live.start,
  );
}

/** What is open for a person in a tax year today. */
export async function yearStateOf(
  s: ScopedSession,
  personId: string,
  rules: Pick<TaxYearRules, 'label' | 'start' | 'end'>,
  on: string,
): Promise<YearState> {
  const window = await activeWindow(s, rules.label);
  const job = await joinedOn(s, personId);
  const { joinerDays } = await readSettings(s);
  let joinerUntil: string | null = null;
  if (job && between(job, rules.start, rules.end)) {
    const until = addDays(job, joinerDays);
    if (between(on, job, until)) joinerUntil = until;
  }
  const later = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : (a ?? b));
  const yearOpen = window !== null && between(on, window.declareOpens, window.declareCloses);
  const proofOpen = window !== null && between(on, window.proofOpens, window.proofCloses);
  return {
    window,
    declarationOpen: yearOpen || joinerUntil !== null,
    declarationCloses: later(yearOpen ? window.declareCloses : null, joinerUntil),
    proofsOpen: proofOpen || joinerUntil !== null,
    proofsClose: later(proofOpen ? window.proofCloses : null, joinerUntil),
    joinerUntil,
  };
}

export interface RegimeState {
  inForce: Regime | null;
  effective: Regime;
  locked: boolean;
  reopen: 'none' | 'pending' | 'approved';
  /** Whether the pack's month for a change has not passed. */
  withinChangeMonths: boolean;
}

export async function regimeStateOf(
  s: ScopedSession,
  personId: string,
  rules: TaxYearRules,
  inForce: InForce | null,
  on: string,
): Promise<RegimeState> {
  const reopen = await openReopen(s, personId, rules.label);
  const deducted = await hasTaxDeducted(s, {
    personIds: [personId],
    from: rules.start,
    to: rules.end,
  });
  const monthOfYear = monthOfTaxYear(rules.start, on);
  return {
    inForce: inForce?.regime ?? null,
    effective: inForce?.regime ?? rules.defaultRegime,
    locked: regimeLocked({
      monthOfYear,
      changeUntilMonth: rules.regimeChangeUntilMonth,
      hasChoice: inForce?.regime != null,
      taxDeducted: deducted.has(personId),
      reopened: reopen?.status === 'approved',
    }),
    reopen: reopen ? (reopen.status as 'pending' | 'approved') : 'none',
    withinChangeMonths: monthOfYear >= 1 && monthOfYear <= rules.regimeChangeUntilMonth,
  };
}

/** The year a caller named, among the current and the next. */
export async function requireYear(s: ScopedSession, taxYear: string): Promise<TaxYearRules> {
  const year = (await yearsAround(s, await today(s))).find((y) => y.label === taxYear);
  if (!year) throw new ValidationError('errors.tax.unknownYear');
  return year;
}

const overlapping = (lines: readonly { from: string; to: string }[]) => {
  const sorted = [...lines].sort((a, b) => (a.from < b.from ? -1 : 1));
  return sorted.some((line, i) => i > 0 && line.from <= sorted[i - 1]!.to);
};

/**
 * Checks a declaration against the year's rules and carries over a landlord's PAN the screen was
 * only shown masked (a line with the same months and city).
 */
export function checkData(
  input: DeclarationDataInput,
  rules: TaxYearRules,
  previous: DeclarationData | null,
): DeclarationData {
  const parsed = declarationDataSchema.safeParse(input);
  if (!parsed.success)
    throw new ValidationError(
      parsed.error.issues.find((i) => i.message.startsWith('errors.'))?.message ??
        'errors.tax.badDeclaration',
    );
  const data = parsed.data;
  const heads = new Set(rules.heads.map((h) => h.key));
  for (const key of Object.keys(data.claims)) {
    if (!heads.has(key)) throw new ValidationError('errors.tax.badHead');
    if (data.claims[key] === '0') delete data.claims[key];
  }
  if (data.homeLoanInterest === '0') delete data.homeLoanInterest;
  const rent = data.rent.map((line) => {
    if (
      !line.from.endsWith('-01') ||
      line.to !== lastDayOfMonth(line.to.slice(0, 7)) ||
      line.from > line.to ||
      line.from < rules.start ||
      line.to > rules.end
    )
      throw new ValidationError('errors.tax.badRentMonths');
    if (line.monthlyRent === '0') throw new ValidationError('errors.tax.badAmount');
    if (line.city !== 'other' && !rules.cities.includes(line.city))
      throw new ValidationError('errors.tax.badCity');
    const had = previous?.rent.find(
      (r) => r.from === line.from && r.to === line.to && r.city === line.city,
    );
    const pan = line.landlordPan ?? had?.landlordPan;
    const name = line.landlordName ?? had?.landlordName;
    const { landlordPan: _pan, landlordName: _name, ...rest } = line;
    void _pan;
    void _name;
    return {
      ...rest,
      ...(name ? { landlordName: name } : {}),
      ...(pan ? { landlordPan: pan } : {}),
    };
  });
  if (overlapping(rent)) throw new ValidationError('errors.tax.rentOverlaps');
  if (rules.landlordPanAbove !== null) {
    const months = (l: { from: string; to: string }) => BigInt(monthOfTaxYear(l.from, l.to));
    const total = rent.reduce((sum, l) => sum + BigInt(l.monthlyRent) * months(l), 0n);
    if (total > rules.landlordPanAbove && rent.some((l) => !l.landlordPan))
      throw new ValidationError('errors.tax.landlordPanNeeded');
  }
  return { ...data, rent };
}

/** A declaration as a screen shows it: the landlord's PAN masked. */
export interface DataView {
  claims: Record<string, string>;
  rent: {
    from: string;
    to: string;
    city: string;
    monthlyRent: string;
    landlordName: string | null;
    landlordPanMasked: string | null;
  }[];
  homeLoanInterest: string | null;
  previousEmployer: DeclarationData['previousEmployer'] | null;
  parentsSenior: boolean;
}

export const viewOf = (data: DeclarationData): DataView => ({
  claims: data.claims,
  rent: data.rent.map((l) => ({
    from: l.from,
    to: l.to,
    city: l.city,
    monthlyRent: l.monthlyRent,
    landlordName: l.landlordName ?? null,
    landlordPanMasked: l.landlordPan ? maskSensitive('pan', l.landlordPan.slice(-4)) : null,
  })),
  homeLoanInterest: data.homeLoanInterest ?? null,
  previousEmployer: data.previousEmployer ?? null,
  parentsSenior: data.parentsSenior,
});

const sameData = (a: DeclarationData, b: DeclarationData): boolean => {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .sort(([x], [y]) => (x < y ? -1 : 1))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
};

export const draftInput = z.strictObject({
  taxYear: z.string().min(1).max(20),
  regime: z.enum(['new', 'old']).nullable(),
  data: z.unknown(),
});

/** Saves what the person is filling in (one draft per year); nothing reads a draft but them. */
export async function saveDraft(
  s: ScopedSession,
  input: { taxYear: string; regime: Regime | null; data: DeclarationDataInput },
): Promise<{ versionNo: number }> {
  const me = await ownPerson(s);
  const rules = await requireYear(s, input.taxYear);
  const rows = (await versionsOf(s, [me.personId], rules.label)).get(me.personId) ?? [];
  const draft = rows.find((r) => r.status === 'draft');
  const previous = draft
    ? await openData(s, draft.dataEnc)
    : ((await inForceOf(s, me.personId, rules, rows))?.data ?? null);
  const data = checkData(input.data, rules, previous);
  const dataEnc = await sealData(s, data);
  if (draft) {
    await s.tx
      .update(taxDeclarations)
      .set({ regime: input.regime, dataEnc, updatedBy: me.userId })
      .where(eq(taxDeclarations.id, draft.id));
    return { versionNo: draft.versionNo };
  }
  const versionNo = (rows.at(-1)?.versionNo ?? 0) + 1;
  await s.tx.insert(taxDeclarations).values({
    orgId: s.actor.orgId,
    personId: me.personId,
    taxYear: rules.label,
    versionNo,
    status: 'draft',
    regime: input.regime,
    dataEnc,
    createdBy: me.userId,
  });
  return { versionNo };
}

/**
 * Submits the draft: a new version that the pay run reads from now. A submitted version is never
 * changed. Amounts need the window (the year's or the joiner's own); the regime also follows the
 * pack's month, and payroll's reopening where it is locked.
 */
export async function submitDeclaration(
  s: ScopedSession,
  input: { taxYear: string },
): Promise<{ versionNo: number }> {
  const me = await ownPerson(s);
  const rules = await requireYear(s, input.taxYear);
  await lockDeclaration(s, me.personId, rules.label);
  const rows = (await versionsOf(s, [me.personId], rules.label)).get(me.personId) ?? [];
  const draft = rows.find((r) => r.status === 'draft');
  if (!draft) throw new ConflictError('errors.tax.nothingToSubmit');
  const on = await today(s);
  const inForce = await inForceOf(s, me.personId, rules, rows);
  const data = checkData(await openData(s, draft.dataEnc), rules, inForce?.data ?? null);
  const state = await yearStateOf(s, me.personId, rules, on);
  const regime = await regimeStateOf(s, me.personId, rules, inForce, on);
  // A choice once made is carried forward: a version that names none does not undo it, which would
  // leave the year without a choice and so open to the other regime after the month for changing.
  const chosen = (draft.regime as Regime | null) ?? inForce?.regime ?? null;
  const changesRegime = (chosen ?? rules.defaultRegime) !== regime.effective;
  if (changesRegime && regime.locked) throw new ConflictError('errors.tax.regimeLocked');
  if (!state.declarationOpen) {
    // Outside the window only the regime may change, while the pack or a reopening allows it.
    const allowed = regime.reopen === 'approved' || regime.withinChangeMonths;
    if (!allowed || !changesRegime || !sameData(data, inForce?.data ?? emptyData()))
      throw new ConflictError('errors.tax.windowClosed');
  }
  const reopen = changesRegime ? await openReopen(s, me.personId, rules.label) : null;
  const useReopen = reopen?.status === 'approved' ? reopen : null;
  await s.tx
    .update(taxDeclarations)
    .set({
      status: 'submitted',
      regime: chosen,
      dataEnc: await sealData(s, data),
      submittedAt: new Date(),
      submittedBy: me.userId,
      updatedBy: me.userId,
      reopenId: useReopen?.id ?? null,
    })
    .where(eq(taxDeclarations.id, draft.id));
  if (useReopen)
    await s.tx
      .update(taxRegimeReopens)
      .set({ status: 'used' })
      .where(eq(taxRegimeReopens.id, useReopen.id));
  await s.audit({
    action: 'submit',
    entityType: AUDIT.declaration,
    entityId: draft.id,
    metadata: { taxYear: rules.label, versionNo: draft.versionNo },
  });
  return { versionNo: draft.versionNo };
}

export interface ItemView {
  key: string;
  kind: ItemKind;
  declared: string;
  rent: { from: string; to: string; city: string } | null;
  status: ItemStatus;
  accepted: string | null;
  /** An earlier employer's exemptions and professional tax, each with what was accepted of it. */
  parts: { key: StatementPart; declared: string; accepted: string | null }[];
  reason: string | null;
  proofs: { id: string; fileName: string; uploadedOn: string }[];
}

/** The items of a declaration with where each proof stands. */
export async function itemViews(
  s: ScopedSession,
  personId: string,
  taxYear: string,
  data: DeclarationData,
): Promise<ItemView[]> {
  const proofs = (await proofsOf(s, [personId], taxYear)).get(personId) ?? new Map();
  const decisions = standing(
    data,
    (await latestDecisions(s, [personId], taxYear)).get(personId) ?? new Map(),
  );
  const dateOf = await orgDates(s);
  return itemsOf(data).map((item) => {
    const mine = proofs.get(item.key) ?? [];
    const decision = decisions.get(item.key);
    const status = itemStatusOf(
      mine.map((p: { id: string }) => p.id),
      decision ?? null,
    );
    const accepted = acceptedAmount(decision, item.declared);
    return {
      key: item.key,
      kind: item.kind,
      declared: String(item.declared),
      rent: item.rent ?? null,
      status,
      accepted: accepted === null ? null : String(accepted),
      parts: (item.parts ?? []).map((part) => {
        const of = acceptedAmount(
          decision && { outcome: decision.outcome, amount: decision[part.key] ?? null },
          part.declared,
        );
        return {
          key: part.key,
          declared: String(part.declared),
          accepted: of === null ? null : String(of),
        };
      }),
      reason: status === 'rejected' ? (decision?.reason ?? null) : null,
      proofs: mine.map((p: { id: string; fileName: string; uploadedAt: Date }) => ({
        id: p.id,
        fileName: p.fileName,
        uploadedOn: dateOf(p.uploadedAt),
      })),
    };
  });
}

export interface MyTax {
  today: string;
  years: { label: string; open: boolean }[];
  year: { label: string; start: string; end: string; law: string };
  rules: {
    defaultRegime: Regime;
    regimeChangeUntilMonth: number;
    heads: {
      key: string;
      section: string;
      allowedNew: boolean;
      limits: { field: string; amount: string }[];
    }[];
    homeLoan: { section: string; limit: string; allowedNew: boolean };
    hraSection: string;
    cities: string[];
    landlordPanAbove: string | null;
  };
  window: {
    declareOpens: string;
    declareCloses: string;
    proofOpens: string;
    proofCloses: string;
    verifiedOnlyFrom: string;
  } | null;
  declarationOpen: boolean;
  declarationCloses: string | null;
  proofsOpen: boolean;
  proofsClose: string | null;
  joinerUntil: string | null;
  regime: RegimeState;
  inForce: {
    versionNo: number;
    source: InForce['source'];
    submittedOn: string | null;
    data: DataView;
  } | null;
  draft: { versionNo: number; regime: Regime | null; data: DataView } | null;
  items: ItemView[];
  /** What the joining declaration said that no head takes yet (see `InForce.notCounted`). */
  notCounted: { key: string; amount: string }[];
  history: { versionNo: number; submittedOn: string; regime: Regime | null }[];
}

/** The signed-in person's declaration for a tax year and what they may do with it today. */
export async function getMyTax(
  s: ScopedSession,
  input: { taxYear?: string | undefined } = {},
): Promise<MyTax | null> {
  const me = await ownPerson(s);
  const on = await today(s);
  const years = await yearsAround(s, on);
  if (years.length === 0) return null;
  const states = new Map<string, YearState>();
  for (const y of years) states.set(y.label, await yearStateOf(s, me.personId, y, on));
  // The next year while its window is open, else the year under way.
  const rules =
    years.find((y) => y.label === input.taxYear) ??
    (years[1] && states.get(years[1].label)!.declarationOpen ? years[1] : years[0]!);
  const state = states.get(rules.label)!;
  const rows = (await versionsOf(s, [me.personId], rules.label)).get(me.personId) ?? [];
  const inForce = await inForceOf(s, me.personId, rules, rows);
  const dateOf = await orgDates(s);
  const draftRow = rows.find((r) => r.status === 'draft');
  const draft = draftRow
    ? {
        versionNo: draftRow.versionNo,
        regime: draftRow.regime as Regime | null,
        data: viewOf(await openData(s, draftRow.dataEnc)),
      }
    : null;
  return {
    today: on,
    years: years.map((y) => ({ label: y.label, open: states.get(y.label)!.declarationOpen })),
    year: { label: rules.label, start: rules.start, end: rules.end, law: rules.law },
    rules: {
      defaultRegime: rules.defaultRegime,
      regimeChangeUntilMonth: rules.regimeChangeUntilMonth,
      heads: rules.heads.map((h) => ({
        ...h,
        limits: h.limits.map((l) => ({ field: l.field, amount: String(l.amount) })),
      })),
      homeLoan: { ...rules.homeLoan, limit: String(rules.homeLoan.limit) },
      hraSection: rules.hraSection,
      cities: rules.cities,
      landlordPanAbove: rules.landlordPanAbove === null ? null : String(rules.landlordPanAbove),
    },
    window: state.window
      ? {
          declareOpens: state.window.declareOpens,
          declareCloses: state.window.declareCloses,
          proofOpens: state.window.proofOpens,
          proofCloses: state.window.proofCloses,
          verifiedOnlyFrom: state.window.verifiedOnlyFrom,
        }
      : null,
    declarationOpen: state.declarationOpen,
    declarationCloses: state.declarationCloses,
    proofsOpen: state.proofsOpen,
    proofsClose: state.proofsClose,
    joinerUntil: state.joinerUntil,
    regime: await regimeStateOf(s, me.personId, rules, inForce, on),
    inForce: inForce
      ? {
          versionNo: inForce.versionNo,
          source: inForce.source,
          submittedOn: inForce.submittedAt ? dateOf(inForce.submittedAt) : null,
          data: viewOf(inForce.data),
        }
      : null,
    draft,
    items: inForce ? await itemViews(s, me.personId, rules.label, inForce.data) : [],
    notCounted: Object.entries(inForce?.notCounted ?? {}).map(([key, amount]) => ({
      key,
      amount: String(amount),
    })),
    history: rows
      .filter((r) => r.status === 'submitted')
      .map((r) => ({
        versionNo: r.versionNo,
        submittedOn: dateOf(r.submittedAt!),
        regime: r.regime as Regime | null,
      }))
      .reverse(),
  };
}

/** The rules of the year a date falls in (for other parts of this module). */
export const rulesOnDate = async (s: ScopedSession, date: string) =>
  taxYearRulesOn(await ruleBook(s), date);
