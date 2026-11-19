/*
 * Headcount plan (ORG-07): approved, filled and open seats by department and by grade. Pure.
 *
 * Approved = active + planned seats. Filled = approved seats somebody holds. Open = approved
 * seats nobody holds. Frozen seats are shown on their own and are not approved headcount. Closed
 * seats are not counted. Budget per position is not part of this: it needs a new column.
 */

export interface HeadcountSeat {
  departmentId: string;
  gradeId: string;
  status: 'active' | 'frozen' | 'planned' | 'closed';
  held: boolean;
}

export interface HeadcountRow {
  /** Department or grade id. */
  id: string;
  approved: number;
  filled: number;
  open: number;
  /** Of the approved seats: planned (not yet active). */
  planned: number;
  frozen: number;
}

export interface HeadcountPlan {
  byDepartment: HeadcountRow[];
  byGrade: HeadcountRow[];
  total: HeadcountRow;
}

const empty = (id: string): HeadcountRow => ({
  id,
  approved: 0,
  filled: 0,
  open: 0,
  planned: 0,
  frozen: 0,
});

function add(row: HeadcountRow, seat: HeadcountSeat) {
  if (seat.status === 'closed') return;
  if (seat.status === 'frozen') {
    row.frozen += 1;
    return;
  }
  row.approved += 1;
  if (seat.status === 'planned') row.planned += 1;
  if (seat.held) row.filled += 1;
  else row.open += 1;
}

/** Rows follow the order of `departments` and `grades` (rows with no seats are kept, as zeros). */
export function aggregateHeadcount(
  seats: readonly HeadcountSeat[],
  order: { departments: readonly string[]; grades: readonly string[] },
): HeadcountPlan {
  const byDepartment = new Map(order.departments.map((id) => [id, empty(id)]));
  const byGrade = new Map(order.grades.map((id) => [id, empty(id)]));
  const total = empty('total');
  for (const seat of seats) {
    add(byDepartment.get(seat.departmentId) ?? set(byDepartment, seat.departmentId), seat);
    add(byGrade.get(seat.gradeId) ?? set(byGrade, seat.gradeId), seat);
    add(total, seat);
  }
  return {
    byDepartment: [...byDepartment.values()],
    byGrade: [...byGrade.values()],
    total,
  };
}

function set(map: Map<string, HeadcountRow>, id: string): HeadcountRow {
  const row = empty(id);
  map.set(id, row);
  return row;
}
