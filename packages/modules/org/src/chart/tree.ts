/*
 * The reporting tree behind the org chart. Pure: no database, no DOM.
 *
 * Input is the flat list of seats (as of one date) with the seat each reports to. Output is the
 * forest, sibling order, loop detection, collapse bookkeeping and scope trimming. Everything is
 * deterministic: the same seats in any order give the same tree.
 */

export interface ChartNode {
  id: string;
  code: string;
  title: string;
  departmentId: string;
  gradeId: string;
  gradeCode: string;
  /** 0 = C-Suite, higher = more junior; orders siblings. */
  gradeRank: number;
  status: 'active' | 'frozen' | 'planned' | 'closed';
  /** Derived: active seat with nobody employed in it. */
  vacant: boolean;
  holderName: string | null;
  holderPersonId: string | null;
  parentId: string | null;
  /** The line is a proposal nobody has confirmed yet. */
  inferred: boolean;
  isDepartmentHead: boolean;
  /** Shown for the line upward only: outside the viewer's scope. */
  context: boolean;
  /** The viewer holds this seat (the chart opens on it). */
  own?: boolean;
  /** A reporting-line change waits for approval (see `pendingChanges`). */
  pending: PendingLine | null;
}

export interface PendingLine {
  requestId: string;
  /** The approval request that decides it (where the decision is made). */
  approvalRequestId: string | null;
  kind: string;
  effectiveFrom: string;
  /** The manager the change proposes, when it is a reporting-line change. */
  newParentId: string | null;
}

export interface Tree {
  nodes: ReadonlyMap<string, ChartNode>;
  /** Children of each seat in display order (only seats present in `nodes`). */
  children: ReadonlyMap<string, readonly string[]>;
  /** Seats with no parent (or whose parent is not in the data), in display order. */
  roots: readonly string[];
  /** Seats whose line loops back on itself; one edge of each loop was cut to make a forest. */
  cycles: readonly (readonly string[])[];
  /** The parent actually used (differs from `parentId` only where a loop was cut). */
  parentOf: ReadonlyMap<string, string | null>;
}

export const compareSeats = (a: ChartNode, b: ChartNode): number =>
  a.gradeRank - b.gradeRank || compareText(a.code, b.code) || compareText(a.id, b.id);

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Builds the forest. A line that loops is cut at the seat that sorts first, and reported. */
export function buildTree(input: readonly ChartNode[]): Tree {
  const nodes = new Map(input.map((node) => [node.id, node]));
  const parentOf = new Map<string, string | null>();
  for (const node of input) {
    parentOf.set(node.id, node.parentId && nodes.has(node.parentId) ? node.parentId : null);
  }

  // Loops: walk each seat up the line; a seat reached twice in one walk closes a loop.
  const cycles: string[][] = [];
  const state = new Map<string, 'open' | 'done'>();
  const ordered = [...input].sort(compareSeats);
  for (const start of ordered) {
    if (state.get(start.id) === 'done') continue;
    const path: string[] = [];
    let cursor: string | null = start.id;
    while (cursor && state.get(cursor) !== 'done') {
      if (state.get(cursor) === 'open') {
        const loop = path.slice(path.indexOf(cursor));
        const first = loop.map((id) => nodes.get(id)!).sort(compareSeats)[0]!;
        parentOf.set(first.id, null);
        cycles.push(loop.sort());
        break;
      }
      state.set(cursor, 'open');
      path.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    for (const id of path) state.set(id, 'done');
  }

  const grouped = new Map<string, ChartNode[]>();
  const roots: ChartNode[] = [];
  for (const node of ordered) {
    const parent = parentOf.get(node.id) ?? null;
    if (parent === null) roots.push(node);
    else {
      const list = grouped.get(parent) ?? [];
      list.push(node);
      grouped.set(parent, list);
    }
  }
  const children = new Map<string, string[]>();
  for (const [parent, list] of grouped)
    children.set(
      parent,
      list.map((node) => node.id),
    );
  return {
    nodes,
    children,
    roots: roots.map((node) => node.id),
    cycles: cycles.sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    parentOf,
  };
}

/** Everything below a seat, nearest first. */
export function descendantsOfSeat(tree: Tree, id: string): string[] {
  const out: string[] = [];
  let frontier = [id];
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const parent of frontier) {
      for (const child of tree.children.get(parent) ?? []) {
        out.push(child);
        next.push(child);
      }
    }
    frontier = next;
  }
  return out;
}

/** Seats from the root down to (and including) `id`. */
export function pathTo(tree: Tree, id: string): string[] {
  const path: string[] = [];
  let cursor: string | null = id;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    path.unshift(cursor);
    cursor = tree.parentOf.get(cursor) ?? null;
  }
  return path;
}

/** True when pointing `id` at `newParentId` would make a seat report to itself through the line. */
export function wouldLoop(tree: Tree, id: string, newParentId: string): boolean {
  if (id === newParentId) return true;
  let cursor: string | null = newParentId;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    if (cursor === id) return true;
    seen.add(cursor);
    cursor = tree.parentOf.get(cursor) ?? null;
  }
  return false;
}

export interface HiddenCounts {
  /** Seats hidden below this collapsed seat. */
  seats: number;
  vacant: number;
}

export interface Visibility {
  /** Seats drawn (not below a collapsed seat). */
  visible: ReadonlySet<string>;
  /** For each collapsed seat that has something below it. */
  hidden: ReadonlyMap<string, HiddenCounts>;
}

/** Applies seat-level collapse: everything below a collapsed seat is hidden and counted. */
export function applyCollapse(tree: Tree, collapsed: ReadonlySet<string>): Visibility {
  const visible = new Set<string>();
  const hidden = new Map<string, HiddenCounts>();
  const walk = (id: string) => {
    visible.add(id);
    const kids = tree.children.get(id) ?? [];
    if (collapsed.has(id) && kids.length > 0) {
      const below = descendantsOfSeat(tree, id);
      hidden.set(id, {
        seats: below.length,
        vacant: below.filter((d) => tree.nodes.get(d)!.vacant).length,
      });
      return;
    }
    for (const kid of kids) walk(kid);
  };
  for (const root of tree.roots) walk(root);
  return { visible, hidden };
}

/**
 * Keeps the seats the viewer may read and, above them, the seats on their line upward as context
 * (marked `context`, never the viewer's own scope). Seats outside scope that are not on such a line
 * disappear. Lines that pointed at a removed seat are cut.
 */
export function trimToScope(all: readonly ChartNode[], inScope: ReadonlySet<string>): ChartNode[] {
  const byId = new Map(all.map((node) => [node.id, node]));
  const keep = new Set<string>();
  for (const id of inScope) {
    if (!byId.has(id)) continue;
    let cursor: string | null = id;
    while (cursor && !keep.has(cursor) && byId.has(cursor)) {
      keep.add(cursor);
      cursor = byId.get(cursor)!.parentId;
    }
  }
  return all
    .filter((node) => keep.has(node.id))
    .map((node) => ({
      ...node,
      parentId: node.parentId && keep.has(node.parentId) ? node.parentId : null,
      context: !inScope.has(node.id),
    }));
}
