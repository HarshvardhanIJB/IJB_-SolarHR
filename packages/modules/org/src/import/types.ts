/** One data row of the hierarchy workbook, as read (nothing guessed yet). */
export interface HierarchyRow {
  /** 1-based worksheet row. */
  rowNumber: number;
  srNo: number | null;
  /** Department label, carried forward from the row that introduced it. */
  dept: string;
  name: string | null;
  grade: string | null;
  designation: string | null;
  phoneRaw: string | null;
  email: string | null;
  experience: string | null;
  totalExperience: string | null;
  roles: string | null;
  remark: string | null;
}

export type DepartmentTarget = { id: string } | { create: { code: string; name: string } };
export type GradeTarget =
  { id: string } | { create: { code: string; label: string; rank: number } };

export interface ImportMapping {
  /** Date the imported seats and employments start (default: today). */
  effectiveFrom?: string;
  /** Legal entity for rows whose remark is empty; null/absent leaves them for review. */
  defaultEntityId?: string | null;
  /** Remark text (normalised) → legal entity; null leaves those rows for review. */
  entities: Record<string, string | null>;
  /** Workbook department label (normalised) → existing or new department. */
  departments: Record<string, DepartmentTarget>;
  /** Workbook grade label (normalised) → existing or new grade. */
  grades: Record<string, GradeTarget>;
}

export interface ImportOverrides {
  entityByRow?: Record<string, string | null>;
  /** Move a row to another department (existing id, or another workbook label by key). */
  departmentByRow?: Record<string, { id: string } | { key: string }>;
  /** A corrected phone number, or null to import without one. */
  phoneByRow?: Record<string, string | null>;
  /** A chosen reporting line: the worksheet row of the manager, or null for none. */
  reportsTo?: Record<string, number | null>;
  /** Import the seat but not the person (a duplicate). */
  dropPersonRows?: number[];
}

export interface ImportDecisions {
  items: Record<string, 'accepted' | 'fixed'>;
  overrides: ImportOverrides;
}

export const emptyDecisions = (): ImportDecisions => ({ items: {}, overrides: {} });

export interface MasterDepartment {
  id: string;
  code: string;
  name: string;
}
export interface MasterGrade {
  id: string;
  code: string;
  label: string;
  rank: number;
}
export interface MasterEntity {
  id: string;
  code: string;
  legalName: string;
}

export interface ExistingPerson {
  id: string;
  fullName: string;
}

/** What the plan is checked against. */
export interface Masters {
  departments: MasterDepartment[];
  grades: MasterGrade[];
  entities: MasterEntity[];
  /** Seats already imported (import ref → position id): they are not created again. */
  importedSeats: ReadonlySet<string>;
  people: ExistingPerson[];
}

export type ReviewCategory =
  | 'missing_entity'
  | 'shared_email'
  | 'invalid_phone'
  | 'unknown_grade'
  | 'unknown_department'
  | 'possible_duplicate'
  | 'department_mismatch'
  | 'vacant_seat'
  | 'inferred_reports_to'
  | 'missing_designation'
  | 'invalid_reports_to';

export const reviewCategories: readonly ReviewCategory[] = [
  'missing_entity',
  'shared_email',
  'invalid_phone',
  'unknown_grade',
  'unknown_department',
  'possible_duplicate',
  'department_mismatch',
  'vacant_seat',
  'inferred_reports_to',
  'missing_designation',
  'invalid_reports_to',
];

export interface ReviewItem {
  /** Stable per batch: `<category>:<row or label key>`. */
  key: string;
  category: ReviewCategory;
  severity: 'error' | 'warning' | 'info';
  rowNumber: number;
  srNo: number | null;
  /** Seat title, for the list (a job title, not personal data). */
  seat: string;
  params: Record<string, string | number | boolean>;
  /** Must be fixed or accepted before the import can be submitted. */
  requiresDecision: boolean;
  status: 'open' | 'accepted' | 'fixed' | 'info';
}

export interface PlanPosition {
  rowNumber: number;
  srNo: number | null;
  importRef: string;
  title: string;
  hasDesignation: boolean;
  deptKey: string;
  deptLabel: string;
  department: DepartmentTarget | null;
  departmentName: string;
  gradeKey: string;
  gradeLabel: string;
  grade: GradeTarget | null;
  gradeRank: number | null;
  entityId: string | null;
  person: { name: string; email: string | null; phone: string | null; importRef: string } | null;
  vacant: boolean;
  /** Worksheet row of the manager, or null for none. */
  reportsToRow: number | null;
  /** Proposed by the heuristic and not yet confirmed by anyone. */
  reportsToInferred: boolean;
  reportsToChanged: boolean;
  isHead: boolean;
  /** Already present from an earlier import: skipped on commit. */
  exists: boolean;
}

export interface PlanStats {
  positions: number;
  filled: number;
  vacant: number;
  existing: number;
  departments: number;
  departmentsToCreate: number;
  grades: number;
  gradesToCreate: number;
  entities: number;
  blocking: number;
  byCategory: Partial<Record<ReviewCategory, number>>;
}

export interface ImportPlan {
  positions: PlanPosition[];
  items: ReviewItem[];
  stats: PlanStats;
}
