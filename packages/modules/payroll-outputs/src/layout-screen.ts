/* eslint-disable solarhr-design/no-raw-design-values -- the preview is a printed page: white paper in either theme. */
import { and, desc, eq } from '@solarhr/db/orm';
import { payrollOutputs, payrollRuns } from '@solarhr/db';
import { legalEntitiesResource, type ScopedSession } from '@solarhr/core';
import { getObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { buildDocumentHtml, entityImages, type LetterEntity } from '@solarhr/core/templates';
import { listComponents } from '@solarhr/module-compensation';
import { listLeaveTypes } from '@solarhr/module-leave';
import { delegated, require_ } from './context';
import { canPropose, layoutInForce } from './document-layouts';
import { figureSourced } from './figure-sources';
import { loadRegisterPeople } from './register';
import {
  assemblePayslip,
  matchCode,
  parseLayout,
  payslipBody,
  previewLines,
  registerTable,
  registerTableHtml,
  samplePeople,
  sampleSource,
  slipTitle,
  type LineEffect,
} from './pure';

/*
 * What the layout screen needs: the pay lines a row may name, the leave types, which figures have a
 * source, and a preview of a layout drawn on invented people before anyone approves it.
 */

export interface PayLineChoice {
  /** A line code, or a prefix ending in `*` that takes a family of lines. */
  code: string;
  label: string;
  effect: LineEffect;
}

const fixed = (effect: LineEffect, entries: [string, string][]): PayLineChoice[] =>
  entries.map(([code, label]) => ({ code, label, effect }));

/** The lines the pay engine itself makes, whatever a company's components are. */
const ENGINE_LINES: PayLineChoice[] = [
  ...fixed('earning', [
    ['arrears.earning.*', 'Arrears of any earning'],
    ['adjustment.*', 'Payroll adjustments'],
    ['oneoff.*', 'One-off payments'],
    ['oneoff.src.settlement.encash*', 'Settlement: leave encashment'],
    ['oneoff.src.settlement.notice_pay', 'Settlement: notice pay'],
    ['oneoff.src.settlement.gratuity*', 'Settlement: gratuity'],
    ['oneoff.src.settlement.bonus*', 'Settlement: bonus'],
    ['oneoff.src.settlement.ex_gratia*', 'Settlement: ex gratia'],
  ]),
  ...fixed('deduction', [
    ['pf.employee', 'PF (employee)'],
    ['pf.voluntary', 'Voluntary PF'],
    ['esi.employee', 'ESI (employee)'],
    ['pt.employee', 'Professional tax'],
    ['lwf.employee', 'Labour welfare fund'],
    ['tds', 'Income tax'],
    ['recovery.*', 'Recoveries'],
    ['deduction.*', 'Other deductions'],
    ['recovery.src.settlement.notice_recovery', 'Settlement: notice not served'],
    ['arrears.*', 'Arrears'],
    ['adjustment.*', 'Payroll adjustments'],
    ['carried.*', 'Carried from an earlier month'],
  ]),
  ...fixed('employer', [
    ['pf.employer_epf', 'PF (employer EPF)'],
    ['pf.eps', 'Pension (EPS)'],
    ['pf.edli', 'EDLI'],
    ['pf.admin', 'PF admin charges'],
    ['esi.employer', 'ESI (employer)'],
    ['lwf.employer', 'Labour welfare fund (employer)'],
  ]),
];

export interface LayoutScreenData {
  lines: PayLineChoice[];
  /** Codes the last locked run actually paid: the ones a layout should not leave unnamed. */
  paid: PayLineChoice[];
  leaveTypes: { code: string; name: string }[];
  sourced: { gratuityProvision: boolean; insuranceCost: boolean };
  entities: { id: string; name: string; canPropose: boolean }[];
  canProposeForAll: boolean;
}

export async function layoutScreenData(
  s: ScopedSession,
  input: { today: string },
): Promise<LayoutScreenData> {
  require_(s, 'payroll.doclayout.read');
  const reading = delegated(s, [
    'compensation.component.read',
    'leave.type.read',
    'core.entity.read',
    'payroll.run.read',
  ]);
  const components = await listComponents(reading);
  const [last] = await s.tx
    .select({ runId: payrollOutputs.runId })
    .from(payrollOutputs)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollOutputs.runId))
    .where(and(eq(payrollOutputs.orgId, s.actor.orgId), eq(payrollOutputs.status, 'ready')))
    .orderBy(desc(payrollRuns.periodTo))
    .limit(1);
  const paid = new Map<string, PayLineChoice>();
  if (last)
    for (const person of await loadRegisterPeople(s, last.runId))
      for (const l of person.lines) {
        const code = matchCode(l.code);
        if (!paid.has(code)) paid.set(code, { code, label: l.label, effect: l.effect });
      }
  const earnings = components.map((c) => ({
    code: `earning.${c.code}`,
    label: c.label,
    effect: 'earning' as const,
  }));
  const known = [...earnings, ...ENGINE_LINES];
  const lines = [
    ...known,
    ...[...paid.values()].filter((p) => !known.some((k) => k.code === p.code)),
  ];
  const entities = await reading.list(legalEntitiesResource, {});
  const allowed = new Map<string, boolean>();
  for (const e of entities) allowed.set(e.id, await canPropose(s, e.id));
  return {
    lines,
    paid: [...paid.values()],
    leaveTypes: (await listLeaveTypes(reading, { asOf: input.today })).map((t) => ({
      code: t.code,
      name: t.name,
    })),
    sourced: {
      gratuityProvision: figureSourced('gratuityProvision'),
      insuranceCost: figureSourced('insuranceCost'),
    },
    entities: entities
      .filter((e) => !e.closedOn)
      .map((e) => ({ id: e.id, name: e.legalName, canPropose: allowed.get(e.id) ?? false })),
    canProposeForAll: await canPropose(s, null),
  };
}

/** The page around a preview: the entity's own name and pictures, or an invented one. */
export async function previewFrame(
  s: ScopedSession,
  legalEntityId: string | null,
  store: ObjectStore = getObjectStore(),
): Promise<{ entity: LetterEntity; logo: string | null; letterhead: string | null }> {
  const reading = delegated(s, ['core.entity.read']);
  const entity = legalEntityId
    ? await reading.get(legalEntitiesResource, legalEntityId)
    : (await reading.list(legalEntitiesResource, { limit: 1 }))[0];
  if (!entity)
    return {
      entity: { legalName: 'Sample Works Private Limited', addressLines: ['1 Sample Road'] },
      logo: null,
      letterhead: null,
    };
  return {
    entity: {
      legalName: entity.legalName,
      tradeName: entity.tradeName,
      cin: entity.cin,
      addressLines: [
        entity.addressLine1,
        entity.addressLine2,
        `${entity.city} ${entity.pincode}`,
      ].filter((l): l is string => Boolean(l)),
    },
    ...(await entityImages(entity, store)),
  };
}

/**
 * A page as the screen shows it: white paper with the printed page's margins, whatever the app's
 * theme (the printed file gets its margins from the printer).
 */
export function previewPage(html: string): string {
  return html.replace(
    '</head>',
    '<style>html{background:#fff}body{padding:16mm 18mm}</style></head>',
  );
}

/** A payslip or register layout drawn on invented people, as a page. */
export async function previewDocument(
  s: ScopedSession,
  input: { document: 'payslip' | 'register'; legalEntityId: string | null; layout: unknown },
  deps: { store?: ObjectStore } = {},
): Promise<{ html: string; landscape: boolean }> {
  require_(s, 'payroll.doclayout.read');
  const frame = await previewFrame(s, input.legalEntityId, deps.store);
  const page = (title: string, bodyHtml: string, more: object = {}) =>
    previewPage(
      buildDocumentHtml({
        title,
        bodyHtml,
        entity: frame.entity,
        logoDataUri: frame.logo,
        letterheadDataUri: frame.letterhead,
        fontCss: '',
        ...more,
      }),
    );
  if (input.document === 'payslip') {
    const layout = parseLayout('payslip', input.layout);
    const slip = assemblePayslip({
      ...sampleSource(previewLines(layout)),
      employer: {
        name: frame.entity.tradeName || frame.entity.legalName,
        legalName: frame.entity.legalName,
        addressLines: frame.entity.addressLines,
      },
    });
    return {
      html: page(slipTitle(slip, layout), payslipBody(slip, layout), { frame: layout.frame }),
      landscape: false,
    };
  }
  const layout = parseLayout('register', input.layout);
  const payslip = await layoutInForce(s, 'payslip', input.legalEntityId, sampleSource().period.to);
  const lines = previewLines(payslip.layout);
  if (layout.design === 'standard') return { html: page(layout.title, ''), landscape: false };
  const table = registerTable(
    layout,
    payslip.layout,
    samplePeople(lines),
    sampleSource().period.from,
  );
  return {
    html: page(table.title, registerTableHtml(table), { frame: 'logo_name', landscape: true }),
    landscape: true,
  };
}
