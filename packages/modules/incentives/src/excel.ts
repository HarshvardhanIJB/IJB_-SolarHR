import { and, eq, inArray } from '@solarhr/db/orm';
import { departments, employmentDetails, employments, incentiveSchemes } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import {
  defineImportSpec,
  type CellValue,
  type ImportContext,
  type ParsedRow,
  type RowIssue,
} from '@solarhr/core/excel';
import {
  enterInputs,
  inputClash,
  listInputs,
  prepareInput,
  type RawInput,
  type Share,
} from './inputs';
import { incentivePermissions as p } from './permissions';

/*
 * Inputs by upload (INC-03) on the Excel kit: one row is one input; for a deal or a milestone every
 * row of the same scheme and reference is one share of one input (the value is read from the first
 * row). The dry run applies every rule of an entered input and reports each row's error in words;
 * the commit enters all rows or none.
 */

export interface InputImportSummary {
  entered: number;
}

const text = (value: CellValue): string => (typeof value === 'string' ? value.trim() : '');
const num = (value: CellValue): number | undefined =>
  typeof value === 'number' ? value : undefined;

const ERROR_WORDS: Record<string, string> = {
  noInputsForKind: 'This scheme takes no inputs: it is worked out from who is employed.',
  badPeriod: 'The period is not valid: the end must not be before the start.',
  badOccurredOn: 'The date happened must fall inside the period.',
  noVersion: 'The scheme has no approved version for that date.',
  badValue: 'The value must be a number with up to three decimals.',
  evidenceNeeded: 'Say what supports this input (at least three characters).',
  targetOnlyForTarget: 'A target can be entered only for a target-based scheme.',
  personOrTeam: 'Give either an employee code or a team, not both and not neither.',
  noShares: 'This scheme takes the person or team in its own columns, not shares.',
  referrerNeeded: 'A referral needs the referrer’s employee code.',
  refNeeded: 'A reference is needed (the deal, milestone or referred joiner).',
  sharesOnly: 'A deal or milestone names its people in the share rows, not as one person or team.',
  sharesNeeded: 'A deal or milestone needs at least one share row.',
  shareTwice: 'The same person is listed twice for this reference.',
  badShares: 'Each deal share needs basis points between 1 and 10 000.',
  sharesTotal: 'The shares of a deal must add up to 10 000 basis points.',
  badRole: 'The role is not one this scheme gives a share to.',
  valueDecimals: 'A deal value has at most two decimals (rupees and paise).',
  ownInput: 'Nobody enters an input that pays themselves.',
  duplicateInput: 'This input was already entered.',
  cycleLocked: 'The cycle for that date is already verified or approved: send it back first.',
};

const wordsOf = (error: unknown): { code: string; message: string } => {
  const code =
    error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : '';
  const key = code.replace(/^errors\.incentives\./, '');
  return {
    code: code || 'incentives.input.invalid',
    message: ERROR_WORDS[key] ?? 'This row cannot be entered.',
  };
};

interface Resolved {
  raw: RawInput;
  rows: number[];
}

async function resolveRows(
  s: ScopedSession,
  rows: ParsedRow[],
): Promise<{ resolved: Resolved[]; issues: RowIssue[] }> {
  const issues: RowIssue[] = [];
  const error = (row: number, column: string, message: string) =>
    issues.push({ severity: 'error', row, column, code: 'incentives.row', message });
  const schemes = await s.tx
    .select({ id: incentiveSchemes.id, code: incentiveSchemes.code, kind: incentiveSchemes.kind })
    .from(incentiveSchemes)
    .where(eq(incentiveSchemes.orgId, s.actor.orgId));
  const schemeOf = new Map(schemes.map((x) => [x.code.toLowerCase(), x]));
  const codes = [...new Set(rows.map((r) => text(r.values.employeeCode)).filter(Boolean))];
  const people = codes.length
    ? await s.tx
        .select({ personId: employments.personId, code: employmentDetails.employeeCode })
        .from(employmentDetails)
        .innerJoin(employments, eq(employments.id, employmentDetails.employmentId))
        .where(
          and(
            eq(employmentDetails.orgId, s.actor.orgId),
            inArray(employmentDetails.employeeCode, codes),
          ),
        )
    : [];
  const personOf = new Map(people.map((x) => [x.code!.toLowerCase(), x.personId]));
  const teams = await s.tx
    .select({ id: departments.id, code: departments.code })
    .from(departments)
    .where(eq(departments.orgId, s.actor.orgId));
  const teamOf = new Map(teams.map((x) => [x.code.toLowerCase(), x.id]));

  const resolved: Resolved[] = [];
  const grouped = new Map<string, Resolved>();
  for (const row of rows) {
    const scheme = schemeOf.get(text(row.values.scheme).toLowerCase());
    if (!scheme) {
      error(row.rowNumber, 'scheme', 'No scheme has this code.');
      continue;
    }
    const code = text(row.values.employeeCode);
    const personId = code ? personOf.get(code.toLowerCase()) : undefined;
    if (code && !personId) {
      error(row.rowNumber, 'employeeCode', 'No employee has this code.');
      continue;
    }
    const team = text(row.values.team);
    const departmentId = team ? teamOf.get(team.toLowerCase()) : undefined;
    if (team && !departmentId) {
      error(row.rowNumber, 'team', 'No department has this code.');
      continue;
    }
    const ref = text(row.values.reference);
    const base: RawInput = {
      schemeId: scheme.id,
      measure: text(row.values.measure) === 'target' ? 'target' : 'value',
      ref,
      periodFrom: text(row.values.periodFrom),
      periodTo: text(row.values.periodTo),
      ...(text(row.values.occurredOn) ? { occurredOn: text(row.values.occurredOn) } : {}),
      value: text(row.values.value) || '0',
      shares: [],
      evidence: text(row.values.evidence),
    };
    if (scheme.kind === 'deal' || scheme.kind === 'milestone') {
      const share: Share = {
        personId: personId ?? '',
        ...(num(row.values.shareBps) !== undefined ? { bps: num(row.values.shareBps) } : {}),
        ...(text(row.values.role) ? { role: text(row.values.role) } : {}),
      };
      if (!personId) {
        error(row.rowNumber, 'employeeCode', 'A share row needs the employee code of the person.');
        continue;
      }
      const key = `${scheme.id}|${ref.toLowerCase()}`;
      const had = grouped.get(key);
      if (had) {
        // Every row of one reference says the same about the deal: a different value, period, date or
        // evidence is a mistake to put right, not something to ignore.
        const rawValue = text(row.values.value);
        const differs = (
          [
            ['measure', base.measure !== had.raw.measure],
            ['periodFrom', base.periodFrom !== had.raw.periodFrom],
            ['periodTo', base.periodTo !== had.raw.periodTo],
            [
              'occurredOn',
              (base.occurredOn ?? base.periodTo) !== (had.raw.occurredOn ?? had.raw.periodTo),
            ],
            ['value', rawValue !== '' && rawValue !== had.raw.value],
            ['evidence', base.evidence !== had.raw.evidence],
          ] as const
        ).find(([, different]) => different);
        if (differs) {
          error(
            row.rowNumber,
            differs[0],
            `This row says something different from the first row of ${ref} (rows ${had.rows[0]}): every row of one reference has the same period, date, value and evidence.`,
          );
          continue;
        }
        had.raw.shares.push(share);
        had.rows.push(row.rowNumber);
      } else {
        const entry: Resolved = { raw: { ...base, shares: [share] }, rows: [row.rowNumber] };
        grouped.set(key, entry);
        resolved.push(entry);
      }
    } else {
      resolved.push({
        raw: {
          ...base,
          ...(personId ? { personId } : {}),
          ...(departmentId ? { departmentId } : {}),
        },
        rows: [row.rowNumber],
      });
    }
  }
  return { resolved, issues };
}

export const inputImportSpec = defineImportSpec<InputImportSummary>({
  key: 'incentives.inputs',
  version: 1,
  title: 'Incentive inputs',
  permissions: {
    import: p['incentives.input.enter'],
    export: p['incentives.input.read'],
  },
  columns: [
    {
      key: 'scheme',
      header: 'Scheme code',
      type: 'text',
      required: true,
      example: 'SALES',
      maxLength: 24,
      note: 'The code of the scheme the input is for.',
    },
    {
      key: 'measure',
      header: 'Measure',
      type: 'choice',
      allowed: ['value', 'target'],
      example: 'value',
      note: 'value is what happened; target is a person’s own target (target-based schemes only). Empty means value.',
    },
    {
      key: 'employeeCode',
      header: 'Employee code',
      type: 'text',
      example: 'EMP-0001',
      maxLength: 30,
      note: 'The person the input is for. For a deal or milestone, one row for each person who shares it.',
    },
    {
      key: 'team',
      header: 'Team (department code)',
      type: 'text',
      example: '',
      maxLength: 30,
      note: 'Instead of a person: the value counts for every eligible member of the department.',
    },
    {
      key: 'reference',
      header: 'Reference',
      type: 'text',
      example: 'DEAL-1001',
      maxLength: 120,
      note: 'A deal, milestone or referred joiner. Required for those schemes.',
    },
    {
      key: 'periodFrom',
      header: 'Period from',
      type: 'date',
      required: true,
      example: '2027-01-01',
    },
    { key: 'periodTo', header: 'Period to', type: 'date', required: true, example: '2027-01-14' },
    {
      key: 'occurredOn',
      header: 'Date happened',
      type: 'date',
      example: '2027-01-08',
      note: 'Inside the period. Empty means the last day of the period.',
    },
    {
      key: 'value',
      header: 'Value',
      type: 'text',
      example: '12.5',
      maxLength: 20,
      note: 'A number with up to three decimals: units, rupees, days completed.',
    },
    {
      key: 'shareBps',
      header: 'Share (basis points)',
      type: 'integer',
      example: 5000,
      note: 'Deals: each person’s share; the rows of a deal add up to 10 000.',
    },
    {
      key: 'role',
      header: 'Role',
      type: 'text',
      example: '',
      maxLength: 32,
      note: 'Milestones: the role the person had.',
    },
    {
      key: 'evidence',
      header: 'Evidence',
      type: 'text',
      required: true,
      example: 'Signed order OR-77',
      maxLength: 500,
      note: 'What supports it: a document number, a link, a note.',
    },
  ],

  async fileRules(rows, { s }): Promise<RowIssue[]> {
    const { resolved, issues } = await resolveRows(s, rows);
    const seen = new Map<string, number>();
    const inFile: { group: string; from: string; to: string; row: number }[] = [];
    for (const entry of resolved) {
      const first = entry.rows[0]!;
      try {
        const prepared = await prepareInput(s, entry.raw);
        const key = `${prepared.scheme.id}|${prepared.dedupeKey}`;
        const earlier = seen.get(key);
        if (earlier !== undefined)
          issues.push({
            severity: 'error',
            row: first,
            code: 'incentives.input.duplicate',
            message: `This input is the same as row ${earlier}.`,
          });
        else seen.set(key, first);
        const overlapping = inFile.find(
          (o) =>
            o.group ===
              `${prepared.scheme.id}|${prepared.measureKey}|${prepared.subjectKey}|${prepared.ref.toLowerCase()}` &&
            !prepared.isEvent &&
            o.from <= prepared.periodTo &&
            o.to >= prepared.periodFrom,
        );
        if (overlapping && earlier === undefined)
          issues.push({
            severity: 'error',
            row: first,
            code: 'incentives.input.duplicate',
            message: `This period overlaps the one of row ${overlapping.row} for the same subject and reference.`,
          });
        inFile.push({
          group: `${prepared.scheme.id}|${prepared.measureKey}|${prepared.subjectKey}|${prepared.ref.toLowerCase()}`,
          from: prepared.periodFrom,
          to: prepared.periodTo,
          row: first,
        });
        if (await inputClash(s, prepared))
          issues.push({
            severity: 'error',
            row: first,
            code: 'incentives.input.duplicate',
            message: ERROR_WORDS.duplicateInput!,
          });
      } catch (error) {
        if (error instanceof ValidationError || error instanceof Error) {
          const w = wordsOf(error);
          issues.push({ severity: 'error', row: first, code: w.code, message: w.message });
        } else throw error;
      }
    }
    return issues;
  },

  async commit(ctx: ImportContext, rows): Promise<InputImportSummary> {
    const { resolved } = await resolveRows(ctx.s, rows);
    const entered = await enterInputs(
      ctx.s,
      resolved.map((x) => x.raw),
      'upload',
    );
    return { entered };
  },

  async exportRows({ s }) {
    const list = await listInputs(s, { limit: 500 });
    return list.map((r) => ({
      scheme: r.schemeName,
      measure: r.measure,
      employeeCode: '',
      team: r.team ?? '',
      reference: r.ref,
      periodFrom: r.periodFrom,
      periodTo: r.periodTo,
      occurredOn: r.occurredOn,
      value: r.value,
      shareBps: undefined,
      role: '',
      evidence: r.evidence,
    }));
  },
});
