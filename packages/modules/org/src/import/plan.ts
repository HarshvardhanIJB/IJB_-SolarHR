import { normalizeIndianMobile } from '../people';
import {
  type DepartmentTarget,
  type GradeTarget,
  type HierarchyRow,
  type ImportDecisions,
  type ImportMapping,
  type ImportPlan,
  type Masters,
  type PlanPosition,
  type ReviewCategory,
  type ReviewItem,
} from './types';

/*
 * Turns the parsed rows plus the mapping and the preparer's decisions into a plan: the seats,
 * people and reporting lines that would be created, and the review list of everything that needs
 * a human look. Pure: no database, no clock. Recomputed from scratch whenever something changes.
 *
 * REPORTS-TO HEURISTIC (the workbook has no reports-to column; every line below is a proposal,
 * stored as "inferred, needs confirmation" until someone confirms it):
 *   1. Within a department the HEAD is the seat with the highest grade (lowest rank). Ties go to
 *      the seat listed first in the workbook.
 *   2. Every other seat reports to the nearest higher grade in its own department (the closest
 *      grade above its own; the first listed if several share it). A seat of the head's own grade
 *      reports to the head.
 *   3. The ROOT is the first C-Suite seat (rank 0) listed in the workbook; it reports to nobody.
 *      Other C-Suite seats report to it. A department head below C-Suite reports to the closest
 *      C-Suite seat listed above it in the workbook, or the root when there is none above.
 *   4. A line the preparer sets by hand is a decision, not a proposal: it is stored as confirmed.
 */

export const normKey = (value: string | null | undefined): string =>
  (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const flatKey = (value: string | null | undefined): string => normKey(value).replace(/ /g, '');

/** Rank of a grade label when it can be read from it: C-Suite = 0, L<n> = n. */
export function parseGradeRank(label: string): number | null {
  const flat = flatKey(label);
  if (flat === 'csuite' || flat === 'clevel' || flat === 'cxo') return 0;
  const match = /^l(\d{1,2})$/.exec(flat);
  return match ? Number(match[1]) : null;
}

export function gradeCodeOf(label: string): string {
  const rank = parseGradeRank(label);
  if (rank === 0) return 'C-SUITE';
  if (rank !== null) return `L${rank}`;
  return (
    label
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 20) || 'GRADE'
  );
}

function departmentCodeOf(label: string, taken: Set<string>): string {
  const base =
    label
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 14) || 'DEPT';
  let code = base;
  for (let n = 2; taken.has(code); n += 1) code = `${base}-${n}`;
  taken.add(code);
  return code;
}

const tokens = (value: string) =>
  normKey(value)
    .split(' ')
    .filter((t) => t && t !== 'and');

/** Existing department a workbook label most likely means: same name, or one name inside the other. */
export function suggestDepartment(
  label: string,
  departments: Masters['departments'],
): string | null {
  const key = normKey(label);
  const exact = departments.find((d) => normKey(d.name) === key || normKey(d.code) === key);
  if (exact) return exact.id;
  const mine = tokens(label);
  if (mine.length === 0) return null;
  const hits = departments.filter((d) => {
    const theirs = tokens(d.name);
    return mine.every((t) => theirs.includes(t)) || theirs.every((t) => mine.includes(t));
  });
  return hits.length === 1 ? hits[0]!.id : null;
}

/** First mapping proposed after upload: the preparer can change every entry. */
export function suggestMapping(rows: readonly HierarchyRow[], masters: Masters): ImportMapping {
  const mapping: ImportMapping = { entities: {}, departments: {}, grades: {} };
  const takenCodes = new Set(masters.departments.map((d) => d.code));
  for (const row of rows) {
    if (row.remark) {
      const key = normKey(row.remark);
      if (!(key in mapping.entities)) {
        const hit = masters.entities.find(
          (e) =>
            normKey(e.code) === key ||
            normKey(e.legalName) === key ||
            tokens(e.legalName)[0] === key,
        );
        mapping.entities[key] = hit?.id ?? null;
      }
    }
    const deptKey = normKey(row.dept);
    if (deptKey && !(deptKey in mapping.departments)) {
      const hit = suggestDepartment(row.dept, masters.departments);
      mapping.departments[deptKey] = hit
        ? { id: hit }
        : { create: { code: departmentCodeOf(row.dept, takenCodes), name: row.dept.trim() } };
    }
    const gradeKey = flatKey(row.grade);
    if (gradeKey && !(gradeKey in mapping.grades)) {
      const hit = masters.grades.find(
        (g) => flatKey(g.code) === gradeKey || flatKey(g.label) === gradeKey,
      );
      const rank = parseGradeRank(row.grade!);
      if (hit) mapping.grades[gradeKey] = { id: hit.id };
      else if (rank !== null) {
        mapping.grades[gradeKey] = {
          create: {
            code: gradeCodeOf(row.grade!),
            label: rank === 0 ? 'C-Suite' : `L${rank}`,
            rank,
          },
        };
      }
      // An unreadable grade stays unmapped: the preparer must choose.
    }
  }
  return mapping;
}

// ── department / function check ─────────────────────────────────────────────────────────────────

/** A designation that names a function (left) is expected under a department that names it too (right). */
const FUNCTIONS: { title: RegExp; dept: RegExp; name: string }[] = [
  { name: 'finance', title: /financ|account|treasur|audit/, dept: /financ|account/ },
  { name: 'hr', title: /\bhr\b|human resource|talent|recruit/, dept: /\bhr\b|human/ },
  { name: 'legal', title: /legal|compliance|company secretary/, dept: /legal|compliance/ },
  { name: 'procurement', title: /procure|purchas|vendor|sourcing/, dept: /procure|purchas/ },
  { name: 'quality', title: /quality|\bqa\b|\bqc\b/, dept: /quality|\bqa\b/ },
  { name: 'design', title: /design/, dept: /design|engineer/ },
  { name: 'sales', title: /sales|business development|\bbd\b/, dept: /sales|business/ },
  {
    name: 'operations',
    title: /o\s?&\s?m\b|operation|maintenance/,
    dept: /o\s?&\s?m\b|operation|maintenance/,
  },
  { name: 'logistics', title: /store|logistic|warehouse/, dept: /store|logistic/ },
  { name: 'pmo', title: /\bpmo\b|project management/, dept: /pmo|project/ },
  { name: 'liaison', title: /liaison|liasoning|statutory/, dept: /liaison|liasoning/ },
];

/** The function a designation names whose department does not match the row's department, if any. */
export function functionMismatch(designation: string | null, deptLabel: string): string | null {
  if (!designation) return null;
  const title = designation.toLowerCase();
  const dept = deptLabel.toLowerCase();
  const named = FUNCTIONS.filter((f) => f.title.test(title));
  if (named.length === 0) return null;
  return named.some((f) => f.dept.test(dept)) ? null : named[0]!.name;
}

// ── the plan ────────────────────────────────────────────────────────────────────────────────────

const decisionOf = (decisions: ImportDecisions, key: string) => decisions.items[key];

function resolveDepartment(
  key: string,
  mapping: ImportMapping,
  masters: Masters,
): { target: DepartmentTarget | null; name: string } {
  const target = mapping.departments[key] ?? null;
  if (!target) return { target: null, name: '' };
  if ('id' in target)
    return { target, name: masters.departments.find((d) => d.id === target.id)?.name ?? '' };
  return { target, name: target.create.name };
}

function resolveGrade(
  key: string,
  mapping: ImportMapping,
  masters: Masters,
): { target: GradeTarget | null; rank: number | null } {
  const target = mapping.grades[key] ?? null;
  if (!target) return { target: null, rank: null };
  if ('id' in target)
    return { target, rank: masters.grades.find((g) => g.id === target.id)?.rank ?? null };
  return { target, rank: target.create.rank };
}

const identityOf = (target: DepartmentTarget | null, fallback: string) =>
  target
    ? 'id' in target
      ? `id:${target.id}`
      : `new:${normKey(target.create.name)}`
    : `?:${fallback}`;

export function buildPlan(
  rows: readonly HierarchyRow[],
  mapping: ImportMapping,
  decisions: ImportDecisions,
  masters: Masters,
): ImportPlan {
  const overrides = decisions.overrides;
  const items: ReviewItem[] = [];
  const dropPerson = new Set(overrides.dropPersonRows ?? []);

  // Seats (before reporting lines).
  const seats: PlanPosition[] = rows.map((row) => {
    const rowKey = String(row.rowNumber);
    const override = overrides.departmentByRow?.[rowKey];
    const baseKey = normKey(row.dept);
    const deptKey = override && 'key' in override ? override.key : baseKey;
    const resolved =
      override && 'id' in override
        ? {
            target: override as DepartmentTarget,
            name: masters.departments.find((d) => d.id === override.id)?.name ?? '',
          }
        : resolveDepartment(deptKey, mapping, masters);
    const gradeKey = flatKey(row.grade);
    const grade = resolveGrade(gradeKey, mapping, masters);
    const remarkKey = normKey(row.remark);
    const chosenEntityId =
      rowKey in (overrides.entityByRow ?? {})
        ? (overrides.entityByRow![rowKey] ?? null)
        : remarkKey
          ? (mapping.entities[remarkKey] ?? null)
          : (mapping.defaultEntityId ?? null);
    // Only an entity the organisation has and has not closed can take a seat: any other choice is
    // held for review like a missing one.
    const entityId =
      chosenEntityId && masters.entities.some((entity) => entity.id === chosenEntityId)
        ? chosenEntityId
        : null;
    const vacant = !row.name || dropPerson.has(row.rowNumber);
    const phoneOverride =
      rowKey in (overrides.phoneByRow ?? {}) ? overrides.phoneByRow![rowKey] : undefined;
    const phoneSource = phoneOverride !== undefined ? phoneOverride : row.phoneRaw;
    const importRef = `hierarchy:${row.srNo ?? `r${row.rowNumber}`}`;
    const title =
      row.designation?.trim() ||
      `${row.grade ?? ''} ${row.dept}`.trim() ||
      `Position ${row.rowNumber}`;
    return {
      rowNumber: row.rowNumber,
      srNo: row.srNo,
      importRef,
      title,
      hasDesignation: Boolean(row.designation?.trim()),
      deptKey,
      deptLabel: row.dept,
      department: resolved.target,
      departmentName: resolved.name,
      gradeKey,
      gradeLabel: row.grade ?? '',
      grade: grade.target,
      gradeRank: grade.rank,
      entityId,
      person: vacant
        ? null
        : {
            name: row.name!,
            email: row.email,
            phone: phoneSource ? normalizeIndianMobile(phoneSource) : null,
            importRef: `hierarchy:${row.srNo ?? `r${row.rowNumber}`}`,
          },
      vacant,
      reportsToRow: null,
      reportsToInferred: false,
      reportsToChanged: false,
      isHead: false,
      exists: masters.importedSeats.has(importRef),
    };
  });

  const byRow = new Map(seats.map((seat) => [seat.rowNumber, seat]));
  proposeReportsTo(seats);

  // Hand-set reporting lines replace the proposal (and are stored as confirmed).
  for (const [rowKey, target] of Object.entries(overrides.reportsTo ?? {})) {
    const seat = byRow.get(Number(rowKey));
    if (!seat) continue;
    if (target === null) {
      seat.reportsToRow = null;
      seat.reportsToInferred = false;
      seat.reportsToChanged = true;
      continue;
    }
    if (
      !byRow.has(target) ||
      target === seat.rowNumber ||
      loops(seats, byRow, seat.rowNumber, target)
    ) {
      items.push(item('invalid_reports_to', seat, rowKey, { target }, 'error', true, 'open'));
      continue;
    }
    seat.reportsToRow = target;
    seat.reportsToInferred = false;
    seat.reportsToChanged = true;
  }

  // ── review list ──
  const row$ = new Map(rows.map((row) => [row.rowNumber, row]));
  const nameKey = (name: string) => tokens(name).sort().join(' ');
  const byName = new Map<string, number[]>();
  const byEmail = new Map<string, number[]>();
  for (const seat of seats) {
    const source = row$.get(seat.rowNumber)!;
    if (source.name) {
      const key = nameKey(source.name);
      byName.set(key, [...(byName.get(key) ?? []), seat.rowNumber]);
    }
    if (seat.person?.email)
      byEmail.set(seat.person.email, [...(byEmail.get(seat.person.email) ?? []), seat.rowNumber]);
  }
  const existingNames = new Set(masters.people.map((person) => nameKey(person.fullName)));

  const seenLabels = new Set<string>();
  for (const seat of seats) {
    const source = row$.get(seat.rowNumber)!;
    const rowKey = String(seat.rowNumber);

    if (!seat.hasDesignation) {
      items.push(
        item(
          'missing_designation',
          seat,
          rowKey,
          { row: seat.rowNumber },
          'warning',
          true,
          decisionOf(decisions, `missing_designation:${rowKey}`) ?? 'open',
        ),
      );
    }
    if (seat.vacant && !source.name) {
      items.push(item('vacant_seat', seat, rowKey, { row: seat.rowNumber }, 'info', false, 'info'));
    }

    // Master data the import would create (one item per label, on its first row).
    const gradeKey = `unknown_grade:${seat.gradeKey}`;
    if (!seenLabels.has(gradeKey) && seat.gradeKey) {
      seenLabels.add(gradeKey);
      if (!seat.grade) {
        items.push(
          item(
            'unknown_grade',
            seat,
            seat.gradeKey,
            { label: seat.gradeLabel, create: false },
            'error',
            true,
            'open',
          ),
        );
      } else if ('create' in seat.grade) {
        items.push(
          item(
            'unknown_grade',
            seat,
            seat.gradeKey,
            { label: seat.gradeLabel, create: true },
            'warning',
            true,
            decisionOf(decisions, gradeKey) ?? 'open',
          ),
        );
      }
    }
    if (!seat.gradeKey) {
      items.push(
        item(
          'unknown_grade',
          seat,
          `row${rowKey}`,
          { label: '', create: false },
          'error',
          true,
          'open',
        ),
      );
    }
    const deptKey = `unknown_department:${seat.deptKey}`;
    if (!seenLabels.has(deptKey)) {
      seenLabels.add(deptKey);
      if (!seat.department) {
        items.push(
          item(
            'unknown_department',
            seat,
            seat.deptKey || `row${rowKey}`,
            { label: seat.deptLabel, create: false },
            'error',
            true,
            'open',
          ),
        );
      } else if ('create' in seat.department) {
        items.push(
          item(
            'unknown_department',
            seat,
            seat.deptKey,
            { label: seat.deptLabel, create: true },
            'warning',
            true,
            decisionOf(decisions, deptKey) ?? 'open',
          ),
        );
      }
    }

    // Entity.
    const entityFixed =
      rowKey in (overrides.entityByRow ?? {}) && overrides.entityByRow![rowKey] !== null;
    if (!seat.entityId) {
      items.push(
        item(
          'missing_entity',
          seat,
          rowKey,
          { remark: source.remark ?? '' },
          'warning',
          true,
          decisionOf(decisions, `missing_entity:${rowKey}`) ?? 'open',
        ),
      );
    } else if (entityFixed) {
      items.push(
        item(
          'missing_entity',
          seat,
          rowKey,
          { remark: source.remark ?? '' },
          'warning',
          true,
          'fixed',
        ),
      );
    }

    // Function / department.
    const mismatch =
      seat.gradeRank === 0 ? null : functionMismatch(source.designation, seat.deptLabel);
    const moved = rowKey in (overrides.departmentByRow ?? {});
    if (mismatch || moved) {
      const stillWrong = mismatch
        ? functionMismatch(source.designation, seat.departmentName || seat.deptLabel)
        : null;
      if (moved && !stillWrong) {
        items.push(
          item(
            'department_mismatch',
            seat,
            rowKey,
            { function: mismatch ?? '', department: seat.deptLabel },
            'warning',
            true,
            'fixed',
          ),
        );
      } else if (mismatch) {
        items.push(
          item(
            'department_mismatch',
            seat,
            rowKey,
            { function: mismatch, department: seat.deptLabel },
            'warning',
            true,
            decisionOf(decisions, `department_mismatch:${rowKey}`) ?? 'open',
          ),
        );
      }
    }

    // Person-level checks.
    if (seat.person) {
      const phoneOverride = rowKey in (overrides.phoneByRow ?? {});
      const rawPhone = phoneOverride ? overrides.phoneByRow![rowKey] : source.phoneRaw;
      if (rawPhone && !seat.person.phone) {
        items.push(
          item(
            'invalid_phone',
            seat,
            rowKey,
            { digits: rawPhone.replace(/\D/g, '').length },
            'warning',
            true,
            decisionOf(decisions, `invalid_phone:${rowKey}`) ?? 'open',
          ),
        );
      } else if (
        phoneOverride &&
        seat.person.phone &&
        source.phoneRaw &&
        !normalizeIndianMobile(source.phoneRaw)
      ) {
        items.push(
          item(
            'invalid_phone',
            seat,
            rowKey,
            { digits: source.phoneRaw.replace(/\D/g, '').length },
            'warning',
            true,
            'fixed',
          ),
        );
      }
      if (seat.person.email && (byEmail.get(seat.person.email)?.length ?? 0) > 1) {
        items.push(
          item(
            'shared_email',
            seat,
            rowKey,
            { sharedBy: byEmail.get(seat.person.email)!.length },
            'warning',
            true,
            decisionOf(decisions, `shared_email:${rowKey}`) ?? 'open',
          ),
        );
      }
    }
    if (source.name) {
      const key = nameKey(source.name);
      const duplicates = (byName.get(key)?.length ?? 0) > 1;
      const known = existingNames.has(key);
      if (duplicates || known) {
        const dropped = dropPerson.has(seat.rowNumber);
        items.push(
          item(
            'possible_duplicate',
            seat,
            rowKey,
            { inFile: duplicates, inSystem: known },
            'warning',
            true,
            dropped ? 'fixed' : (decisionOf(decisions, `possible_duplicate:${rowKey}`) ?? 'open'),
          ),
        );
      }
    }

    // Reporting line: every proposed line is listed (flagged until confirmed); a line the preparer
    // chose stays in the list as "fixed" so it can still be changed.
    if (seat.reportsToRow !== null || seat.reportsToChanged) {
      const manager = seat.reportsToRow === null ? undefined : byRow.get(seat.reportsToRow);
      items.push(
        item(
          'inferred_reports_to',
          seat,
          rowKey,
          {
            managerRow: seat.reportsToRow ?? 0,
            manager: manager?.title ?? '',
            inferred: seat.reportsToInferred,
          },
          'info',
          false,
          seat.reportsToInferred ? 'info' : 'fixed',
        ),
      );
    }
  }

  // Seats imported earlier are skipped on commit: nothing about them needs a decision.
  const existingRows = new Set(seats.filter((seat) => seat.exists).map((seat) => seat.rowNumber));
  for (const entry of items) if (existingRows.has(entry.rowNumber)) entry.requiresDecision = false;

  const blocking = items.filter(
    (entry) => entry.requiresDecision && entry.status === 'open',
  ).length;
  const byCategory: Partial<Record<ReviewCategory, number>> = {};
  for (const entry of items) byCategory[entry.category] = (byCategory[entry.category] ?? 0) + 1;
  const departmentKeys = new Set(seats.map((seat) => identityOf(seat.department, seat.deptKey)));
  const gradeKeys = new Set(seats.map((seat) => seat.gradeKey));
  return {
    positions: seats,
    items,
    stats: {
      positions: seats.length,
      filled: seats.filter((seat) => !seat.vacant).length,
      vacant: seats.filter((seat) => seat.vacant).length,
      existing: seats.filter((seat) => seat.exists).length,
      departments: departmentKeys.size,
      departmentsToCreate: [
        ...new Set(
          seats
            .filter((s) => s.department && 'create' in s.department)
            .map((s) => identityOf(s.department, s.deptKey)),
        ),
      ].length,
      grades: gradeKeys.size,
      gradesToCreate: [
        ...new Set(seats.filter((s) => s.grade && 'create' in s.grade).map((s) => s.gradeKey)),
      ].length,
      entities: new Set(seats.map((seat) => seat.entityId).filter(Boolean)).size,
      blocking,
      byCategory,
    },
  };
}

function item(
  category: ReviewCategory,
  seat: PlanPosition,
  keySuffix: string,
  params: ReviewItem['params'],
  severity: ReviewItem['severity'],
  requiresDecision: boolean,
  status: ReviewItem['status'],
): ReviewItem {
  return {
    key: `${category}:${keySuffix}`,
    category,
    severity,
    rowNumber: seat.rowNumber,
    srNo: seat.srNo,
    seat: seat.title,
    params,
    requiresDecision,
    status,
  };
}

/** True when pointing `from` at `to` closes a loop through the lines chosen so far. */
function loops(
  seats: PlanPosition[],
  byRow: Map<number, PlanPosition>,
  from: number,
  to: number,
): boolean {
  const seen = new Set<number>();
  let cursor: number | null = to;
  while (cursor !== null && !seen.has(cursor)) {
    if (cursor === from) return true;
    seen.add(cursor);
    cursor = byRow.get(cursor)?.reportsToRow ?? null;
  }
  void seats;
  return false;
}

/** The documented heuristic (see the header of this file). Mutates `seats`. */
export function proposeReportsTo(seats: PlanPosition[]): void {
  const order = new Map(seats.map((seat, index) => [seat.rowNumber, index]));
  const rankOf = (seat: PlanPosition) => seat.gradeRank ?? 999;
  const groups = new Map<string, PlanPosition[]>();
  for (const seat of seats) {
    const key = identityOf(seat.department, seat.deptKey);
    groups.set(key, [...(groups.get(key) ?? []), seat]);
  }
  const csuite = seats.filter((seat) => seat.gradeRank === 0);
  const root = csuite[0] ?? null;

  for (const group of groups.values()) {
    const sorted = [...group].sort(
      (a, b) => rankOf(a) - rankOf(b) || order.get(a.rowNumber)! - order.get(b.rowNumber)!,
    );
    const head = sorted[0]!;
    head.isHead = true;
    for (const seat of group) {
      if (seat === head) continue;
      const above = group.filter((other) => other !== seat && rankOf(other) < rankOf(seat));
      let manager: PlanPosition = head;
      if (above.length > 0) {
        const closest = Math.max(...above.map(rankOf));
        manager = above
          .filter((other) => rankOf(other) === closest)
          .sort((a, b) => order.get(a.rowNumber)! - order.get(b.rowNumber)!)[0]!;
      }
      seat.reportsToRow = manager.rowNumber;
      seat.reportsToInferred = true;
    }
    // Head of the department.
    if (!root) continue;
    if (head === root) continue;
    if (head.gradeRank === 0) {
      head.reportsToRow = root.rowNumber;
    } else {
      const myIndex = order.get(head.rowNumber)!;
      const above = csuite.filter((seat) => order.get(seat.rowNumber)! < myIndex);
      head.reportsToRow = (above.at(-1) ?? root).rowNumber;
    }
    head.reportsToInferred = true;
  }
}
