import type { DepartmentInfo } from './layout';
import type { ChartNode } from './tree';

/*
 * A generated organisation of any size for performance and layout tests. Deterministic for a
 * seed; every name is invented. Not used by the product: only by the stress page and tests.
 */

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEPARTMENT_NAMES = [
  'Executive',
  'Finance',
  'Human Resources',
  'Engineering',
  'Design',
  'Projects',
  'Procurement',
  'Quality',
  'Sales',
  'Operations',
  'Legal',
  'Information Technology',
  'Stores',
  'Maintenance',
  'Safety',
  'Planning',
];

export interface GeneratedOrg {
  nodes: ChartNode[];
  departments: DepartmentInfo[];
}

export function generateOrg(options: { seats: number; seed?: number }): GeneratedOrg {
  const rand = random(options.seed ?? 11);
  const total = Math.max(2, options.seats);
  const deptCount = Math.min(
    DEPARTMENT_NAMES.length,
    Math.max(2, Math.round(Math.sqrt(total) / 1.6)),
  );
  const departments: DepartmentInfo[] = DEPARTMENT_NAMES.slice(0, deptCount).map((name, i) => ({
    id: `d${i}`,
    name,
    tint: (i % 8) + 1,
  }));
  const nodes: ChartNode[] = [];
  const make = (index: number, departmentId: string, parentId: string | null, depth: number) => {
    const vacant = rand() < 0.26;
    const status: ChartNode['status'] =
      rand() < 0.03 ? 'frozen' : rand() < 0.03 ? 'planned' : 'active';
    const id = `s${String(index).padStart(4, '0')}`;
    const node: ChartNode = {
      id,
      code: `POS-${String(index + 1).padStart(4, '0')}`,
      title: depth === 0 ? 'Chief Executive Officer' : `Role ${index + 1}`,
      departmentId,
      gradeId: `g${Math.min(depth, 9)}`,
      gradeCode: depth === 0 ? 'C-SUITE' : `L${Math.min(depth, 9)}`,
      gradeRank: Math.min(depth, 9),
      status,
      vacant: status === 'active' && vacant,
      holderName: status === 'active' && vacant ? null : `Person ${index + 1}`,
      holderPersonId: status === 'active' && vacant ? null : `p${index}`,
      parentId,
      inferred: parentId !== null && rand() < 0.15,
      isDepartmentHead: false,
      context: false,
      pending: null,
    };
    nodes.push(node);
    return node;
  };
  const root = make(0, 'd0', null, 0);
  root.vacant = false;
  const pool: { node: ChartNode; depth: number }[] = [{ node: root, depth: 0 }];
  // Department heads under the root, then members attach to a random earlier member of the same department.
  const members = new Map<string, { node: ChartNode; depth: number }[]>();
  for (let d = 1; d < departments.length && nodes.length < total; d++) {
    const head = make(nodes.length, departments[d]!.id, root.id, 1);
    head.isDepartmentHead = true;
    members.set(departments[d]!.id, [{ node: head, depth: 1 }]);
    pool.push({ node: head, depth: 1 });
  }
  while (nodes.length < total) {
    const dept = departments[1 + Math.floor(rand() * (departments.length - 1))]!;
    const list = members.get(dept.id) ?? [{ node: root, depth: 0 }];
    // Favour shallow parents so departments fan out instead of forming one long chain.
    const parent = list[Math.floor(rand() * rand() * list.length)]!;
    const child = make(nodes.length, dept.id, parent.node.id, parent.depth + 1);
    const entry = { node: child, depth: parent.depth + 1 };
    list.push(entry);
    members.set(dept.id, list);
  }
  return { nodes, departments };
}
