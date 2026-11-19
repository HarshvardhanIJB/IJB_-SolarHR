/**
 * Replay: recompute from stored inputs and compare with a stored result. With the stored pins
 * (the default) a locked payroll must reproduce byte for byte; with `usePins: false` the live
 * book is used and the report shows what changed since the run.
 */
import { diffPins, type PackDifference, type RuleBook } from '@solarhr/rules';
import { computeEmployee, type ComputeOptions } from './employee';
import type { EmployeeInput, RunInput } from './input';
import { toJson } from './json';
import type { EmployeeResult, RunResult } from './output';
import { computeRun, establishmentKey } from './run';

export interface Difference {
  readonly kind: 'status' | 'line' | 'total' | 'carry_forward' | 'issue' | 'fact';
  readonly key: string;
  readonly stored?: string;
  readonly replayed?: string;
}

export interface ReplayReport<T> {
  /** Canonical JSON of the replayed result equals the stored one. */
  readonly identical: boolean;
  readonly replayed: T;
  readonly differences: readonly Difference[];
  /** Rule versions that differ between the stored and the replayed pin. */
  readonly pinChanges: readonly PackDifference[];
}

export interface ReplayOptions {
  /** Use the stored pins (default true). */
  readonly usePins?: boolean;
  readonly taxCalculator?: ComputeOptions['taxCalculator'];
}

const s = (v: unknown) =>
  v === undefined ? undefined : typeof v === 'bigint' ? v.toString() : toJson(v);

function put(out: Difference[], kind: Difference['kind'], key: string, a: unknown, b: unknown) {
  const stored = s(a);
  const replayed = s(b);
  if (stored === replayed) return;
  out.push({
    kind,
    key,
    ...(stored !== undefined ? { stored } : {}),
    ...(replayed !== undefined ? { replayed } : {}),
  });
}

export function diffResults(stored: EmployeeResult, replayed: EmployeeResult): Difference[] {
  const out: Difference[] = [];
  const prefix = stored.employeeId ? `${stored.employeeId}:` : '';
  put(out, 'status', `${prefix}status`, stored.status, replayed.status);
  const a = new Map(stored.lines.map((l) => [l.code, l]));
  const b = new Map(replayed.lines.map((l) => [l.code, l]));
  for (const code of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    put(out, 'line', `${prefix}${code}`, a.get(code)?.amount, b.get(code)?.amount);
  }
  for (const k of Object.keys(stored.totals).sort()) {
    const key = k as keyof EmployeeResult['totals'];
    put(out, 'total', `${prefix}${key}`, stored.totals[key], replayed.totals[key]);
  }
  put(out, 'carry_forward', `${prefix}carryForwards`, stored.carryForwards, replayed.carryForwards);
  put(out, 'issue', `${prefix}issues`, stored.issues, replayed.issues);
  put(out, 'fact', `${prefix}facts`, stored.facts, replayed.facts);
  return out;
}

export function replayEmployee(
  book: RuleBook,
  input: EmployeeInput,
  stored: EmployeeResult,
  options: ReplayOptions = {},
): ReplayReport<EmployeeResult> {
  const replayed = computeEmployee(book, input, {
    ...(options.taxCalculator ? { taxCalculator: options.taxCalculator } : {}),
    ...(options.usePins === false ? {} : { pins: stored.pins }),
  });
  return {
    identical: toJson(replayed) === toJson(stored),
    replayed,
    differences: diffResults(stored, replayed),
    pinChanges: safeDiffPins(book, stored, replayed),
  };
}

function safeDiffPins(
  book: RuleBook,
  a: { pin: EmployeeResult['pin'] },
  b: { pin: EmployeeResult['pin'] },
): PackDifference[] {
  try {
    return diffPins(book, a.pin, b.pin);
  } catch {
    return [];
  }
}

export function replayRun(
  book: RuleBook,
  input: RunInput,
  stored: RunResult,
  options: ReplayOptions = {},
): ReplayReport<RunResult> {
  const usePins = options.usePins !== false;
  const employees: Record<string, EmployeeResult['pins']> = {};
  for (const r of stored.employees) employees[r.employeeId] = r.pins;
  const establishments: Record<string, RunResult['pin']> = {};
  for (const e of stored.establishments)
    establishments[establishmentKey(e.entity, e.period.from)] = e.pin;
  const replayed = computeRun(book, input, {
    ...(options.taxCalculator ? { taxCalculator: options.taxCalculator } : {}),
    ...(usePins ? { pins: { employees, establishments } } : {}),
  });
  const differences: Difference[] = [];
  const byId = new Map(replayed.employees.map((r) => [r.employeeId, r]));
  for (const r of stored.employees) {
    const other = byId.get(r.employeeId);
    if (other) differences.push(...diffResults(r, other));
    else differences.push({ kind: 'status', key: `${r.employeeId}:status`, stored: r.status });
  }
  for (const k of Object.keys(stored.totals).sort()) {
    const key = k as keyof RunResult['totals'];
    put(differences, 'total', `run:${key}`, stored.totals[key], replayed.totals[key]);
  }
  put(differences, 'fact', 'run:establishments', stored.establishments, replayed.establishments);
  return {
    identical: toJson(replayed) === toJson(stored),
    replayed,
    differences,
    pinChanges: safeDiffPins(book, stored, replayed),
  };
}
