import { applyCollapse, buildTree, type ChartNode } from './tree';

/*
 * Org chart layout. Pure and deterministic: seats in, rectangles and connector lines out.
 *
 * The reporting tree is cut into department blocks (a block is a seat plus the seats below it
 * that share its department). Each block is a soft-tinted cluster, laid out inside as a tree:
 * a seat sits above its children, and a run of three or more childless seats hangs in columns
 * beside a spine so wide departments stay compact. Blocks that report into another block hang in a
 * row below it; the connector leaves the parent seat through a reserved "lane" inside the block, so
 * lines never cross a card. Cards never overlap each other, and a cluster never contains a seat of
 * another department.
 */

export interface LayoutOptions {
  cardW: number;
  cardH: number;
  /** Space between cards in a row. */
  gapX: number;
  /** Space between a seat and the row of seats below it. */
  gapY: number;
  /** Space between clusters in a row. */
  blockGapX: number;
  /** Space between a cluster and the clusters that report into it (room for connectors). */
  blockGapY: number;
  /** Cluster inner padding. */
  pad: number;
  /** Cluster header height (title row). */
  head: number;
  /** Width kept free for a connector lane. */
  laneW: number;
  /** Vertical gap between hanging cards. */
  leafGapY: number;
  /** Spine width at the left of a hanging column. */
  spineW: number;
  /** Height of a collapsed department. */
  summaryH: number;
  /** Narrowest cluster content, so a department title always fits its header. */
  minContentW: number;
}

export const DEFAULT_LAYOUT: LayoutOptions = {
  cardW: 212,
  cardH: 84,
  gapX: 16,
  gapY: 40,
  blockGapX: 48,
  blockGapY: 72,
  pad: 16,
  head: 52,
  laneW: 20,
  leafGapY: 12,
  spineW: 20,
  summaryH: 76,
  minContentW: 276,
};

export interface DepartmentInfo {
  id: string;
  name: string;
  /** 1–8: which tint the cluster uses. */
  tint: number;
}

export interface LayoutInput {
  nodes: readonly ChartNode[];
  departments: readonly DepartmentInfo[];
  /** Seats whose reports are hidden. */
  collapsedSeats?: ReadonlySet<string>;
  /** Departments shown as one summary block. */
  collapsedDepartments?: ReadonlySet<string>;
  options?: Partial<LayoutOptions>;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LaidSeat extends Rect {
  id: string;
  blockId: string;
  depth: number;
  /** Reports hidden under this seat when collapsed (0 when not collapsed). */
  hiddenSeats: number;
  hiddenVacant: number;
  /** Seats directly below it that exist (collapsed or not). */
  childCount: number;
}

export interface BlockCounts {
  seats: number;
  filled: number;
  vacant: number;
  /** Frozen and planned seats (neither filled nor open). */
  held: number;
}

export interface LaidBlock extends Rect {
  /** The seat the block starts at. */
  id: string;
  departmentId: string;
  departmentName: string;
  tint: number;
  collapsed: boolean;
  counts: BlockCounts;
  seatIds: readonly string[];
}

export interface Point {
  x: number;
  y: number;
}

export interface LaidEdge {
  id: string;
  from: string;
  to: string;
  points: readonly Point[];
  inferred: boolean;
  pending: boolean;
}

export interface ChartLayout {
  seats: readonly LaidSeat[];
  blocks: readonly LaidBlock[];
  edges: readonly LaidEdge[];
  width: number;
  height: number;
  /** Loops found in the data (one edge of each was cut). */
  cycles: readonly (readonly string[])[];
  options: LayoutOptions;
}

type Item =
  | { kind: 'seat'; id: string; m: Measure }
  | { kind: 'leaves'; ids: readonly string[]; cols: number; rows: number; w: number; h: number }
  | { kind: 'lane'; w: number; h: number };

interface Measure {
  w: number;
  h: number;
  items: Item[];
}

interface BlockInfo {
  id: string;
  departmentId: string;
  collapsed: boolean;
  seatIds: string[];
  /** Child seats (in the block, visible) of each seat, in display order. */
  inChildren: Map<string, string[]>;
  /** Child seats in other departments, per seat. */
  outChildren: Map<string, string[]>;
}

interface Relative {
  seats: { id: string; x: number; y: number; depth: number }[];
  edges: { from: string; to: string; points: Point[] }[];
  /** Lane x (relative to the content origin) of each seat that has reports in other departments. */
  lanes: Map<string, number>;
  contentW: number;
  contentH: number;
}

const dedupe = (points: Point[]): Point[] => {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    out.push(p);
  }
  // Drop middle points of straight runs.
  return out.filter((p, i) => {
    const a = out[i - 1];
    const b = out[i + 1];
    if (!a || !b) return true;
    return !((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y));
  });
};

export function layoutChart(input: LayoutInput): ChartLayout {
  const o: LayoutOptions = { ...DEFAULT_LAYOUT, ...input.options };
  const tree = buildTree(input.nodes);
  const collapsedSeats = input.collapsedSeats ?? new Set<string>();
  const collapsedDepts = input.collapsedDepartments ?? new Set<string>();
  const vis = applyCollapse(tree, collapsedSeats);
  const deptInfo = new Map(input.departments.map((d) => [d.id, d]));
  const node = (id: string) => tree.nodes.get(id)!;
  const visibleChildren = (id: string) =>
    (tree.children.get(id) ?? []).filter((child) => vis.visible.has(child));

  // ── blocks ──
  const blocks = new Map<string, BlockInfo>();
  const blockOf = new Map<string, string>();
  const depthOf = new Map<string, number>();
  const rootOrder: string[] = [];
  const assign = (id: string, depth: number) => {
    const parent = tree.parentOf.get(id) ?? null;
    depthOf.set(id, depth);
    let blockId: string;
    if (parent && blockOf.has(parent) && node(parent).departmentId === node(id).departmentId) {
      blockId = blockOf.get(parent)!;
    } else {
      blockId = id;
      blocks.set(id, {
        id,
        departmentId: node(id).departmentId,
        collapsed: collapsedDepts.has(node(id).departmentId),
        seatIds: [],
        inChildren: new Map(),
        outChildren: new Map(),
      });
    }
    blockOf.set(id, blockId);
    const block = blocks.get(blockId)!;
    block.seatIds.push(id);
    const inKids: string[] = [];
    const outKids: string[] = [];
    for (const child of visibleChildren(id)) {
      (node(child).departmentId === node(id).departmentId ? inKids : outKids).push(child);
    }
    block.inChildren.set(id, inKids);
    block.outChildren.set(id, outKids);
    for (const child of visibleChildren(id)) assign(child, depth + 1);
  };
  for (const root of tree.roots) {
    if (!vis.visible.has(root)) continue;
    rootOrder.push(root);
    assign(root, 0);
  }

  // ── measure the inside of a block ──
  const hasVisibleKids = (id: string) => visibleChildren(id).length > 0;
  const leafCols = (n: number) => Math.min(4, Math.max(1, Math.ceil(n / 3)));
  const leafColW = o.cardW + o.spineW;

  const measureSeat = (block: BlockInfo, id: string): Measure => {
    const inKids = block.inChildren.get(id) ?? [];
    const outKids = block.outChildren.get(id) ?? [];
    const branches = inKids.filter((k) => hasVisibleKids(k));
    const leaves = inKids.filter((k) => !hasVisibleKids(k));
    const items: Item[] = [];
    // Branches first, in order; leaves are grouped when there are three or more.
    for (const k of branches) items.push({ kind: 'seat', id: k, m: measureSeat(block, k) });
    if (leaves.length >= 3) {
      const cols = leafCols(leaves.length);
      const rows = Math.ceil(leaves.length / cols);
      items.push({
        kind: 'leaves',
        ids: leaves,
        cols,
        rows,
        w: cols * leafColW + (cols - 1) * o.gapX,
        h: rows * o.cardH + (rows - 1) * o.leafGapY,
      });
    } else {
      for (const k of leaves) items.push({ kind: 'seat', id: k, m: measureSeat(block, k) });
    }
    if (outKids.length > 0) items.push({ kind: 'lane', w: o.laneW, h: 0 });
    if (items.length === 0) return { w: o.cardW, h: o.cardH, items };
    const rowW = items.reduce((sum, item) => sum + (item.kind === 'seat' ? item.m.w : item.w), 0);
    const w = Math.max(o.cardW, rowW + o.gapX * (items.length - 1));
    const rowH = Math.max(...items.map((item) => (item.kind === 'seat' ? item.m.h : item.h)));
    return { w, h: o.cardH + o.gapY + rowH, items };
  };

  /** A cluster is wide enough for its department's name (up to a sensible maximum). */
  const nameWidth = (departmentId: string) =>
    Math.min(420, Math.ceil((deptInfo.get(departmentId)?.name.length ?? 0) * 8.5) + 96);

  const relative = new Map<string, Relative>();
  const placeBlock = (block: BlockInfo): Relative => {
    const rel: Relative = { seats: [], edges: [], lanes: new Map(), contentW: 0, contentH: 0 };
    const rootMeasure = measureSeat(block, block.id);
    rel.contentW = rootMeasure.w;
    rel.contentH = rootMeasure.h;
    const place = (id: string, m: Measure, x0: number, y0: number, depth: number) => {
      const cardX = x0 + (m.w - o.cardW) / 2;
      rel.seats.push({ id, x: cardX, y: y0, depth });
      if (m.items.length === 0) return;
      const rowW =
        m.items.reduce((sum, item) => sum + (item.kind === 'seat' ? item.m.w : item.w), 0) +
        o.gapX * (m.items.length - 1);
      let ix = x0 + (m.w - rowW) / 2;
      const iy = y0 + o.cardH + o.gapY;
      const busY = y0 + o.cardH + o.gapY / 2;
      const px = cardX + o.cardW / 2;
      const pb = y0 + o.cardH;
      for (const item of m.items) {
        if (item.kind === 'seat') {
          const childX = ix + (item.m.w - o.cardW) / 2;
          place(item.id, item.m, ix, iy, depth + 1);
          rel.edges.push({
            from: id,
            to: item.id,
            points: dedupe([
              { x: px, y: pb },
              { x: px, y: busY },
              { x: childX + o.cardW / 2, y: busY },
              { x: childX + o.cardW / 2, y: iy },
            ]),
          });
          ix += item.m.w + o.gapX;
        } else if (item.kind === 'leaves') {
          item.ids.forEach((leaf, k) => {
            const col = Math.floor(k / item.rows);
            const row = k % item.rows;
            const colX = ix + col * (leafColW + o.gapX);
            const cardLeft = colX + o.spineW;
            const top = iy + row * (o.cardH + o.leafGapY);
            const spineX = colX + o.spineW / 2 - 4;
            rel.seats.push({ id: leaf, x: cardLeft, y: top, depth: depth + 1 });
            rel.edges.push({
              from: id,
              to: leaf,
              points: dedupe([
                { x: px, y: pb },
                { x: px, y: busY },
                { x: spineX, y: busY },
                { x: spineX, y: top + o.cardH / 2 },
                { x: cardLeft, y: top + o.cardH / 2 },
              ]),
            });
          });
          ix += item.w + o.gapX;
        } else {
          rel.lanes.set(id, ix + item.w / 2);
          // The lane's own connector is drawn per child block (see below); remember the bus.
          ix += item.w + o.gapX;
        }
      }
    };
    place(block.id, rootMeasure, 0, 0, 0);
    return rel;
  };

  // ── sizes of blocks and block trees ──
  interface BlockBox {
    bw: number;
    bh: number;
    /** Child blocks in lane order, with the seat (and lane) they hang from. */
    kids: { blockId: string; parentSeat: string }[];
    tw: number;
    th: number;
  }
  const boxes = new Map<string, BlockBox>();
  const measureBlockTree = (block: BlockInfo): BlockBox => {
    const rel = placeBlock(block);
    relative.set(block.id, rel);
    const bw = block.collapsed
      ? o.cardW + 2 * o.pad
      : Math.max(rel.contentW, o.minContentW, nameWidth(block.departmentId)) + 2 * o.pad;
    const bh = block.collapsed ? o.summaryH : o.head + rel.contentH + o.pad;
    // Child blocks in the order of the lanes they hang from (left to right), then tree order.
    const hanging: { seat: string; x: number }[] = [];
    for (const seatId of block.seatIds) {
      const outs = block.outChildren.get(seatId) ?? [];
      if (outs.length === 0) continue;
      const laneX = block.collapsed ? bw / 2 : (rel.lanes.get(seatId) ?? 0);
      hanging.push({ seat: seatId, x: laneX });
    }
    hanging.sort((a, b) => a.x - b.x || (a.seat < b.seat ? -1 : 1));
    const kids = hanging.flatMap(({ seat }) =>
      (block.outChildren.get(seat) ?? []).map((child) => ({ blockId: child, parentSeat: seat })),
    );
    const childBoxes = kids.map((kid) => measureBlockTree(blocks.get(kid.blockId)!));
    const rowW =
      childBoxes.reduce((sum, b) => sum + b.tw, 0) + o.blockGapX * Math.max(0, kids.length - 1);
    const rowH = childBoxes.reduce((max, b) => Math.max(max, b.th), 0);
    const box: BlockBox = {
      bw,
      bh,
      kids,
      tw: Math.max(bw, rowW),
      th: bh + (kids.length > 0 ? o.blockGapY + rowH : 0),
    };
    boxes.set(block.id, box);
    return box;
  };

  // ── absolute placement ──
  const laidSeats: LaidSeat[] = [];
  const laidBlocks: LaidBlock[] = [];
  const laidEdges: LaidEdge[] = [];
  const seatRect = new Map<string, Rect>();

  const edgeFlags = (to: string) => ({
    inferred: node(to).inferred,
    pending: node(to).pending !== null,
  });
  const addEdge = (from: string, to: string, points: Point[]) => {
    laidEdges.push({ id: `${from}>${to}`, from, to, points: dedupe(points), ...edgeFlags(to) });
  };

  const placeBlockTree = (block: BlockInfo, slotX: number, slotY: number) => {
    const box = boxes.get(block.id)!;
    const rel = relative.get(block.id)!;
    const bx = slotX + (box.tw - box.bw) / 2;
    const by = slotY;
    const dept = deptInfo.get(block.departmentId);
    const counts: BlockCounts = { seats: 0, filled: 0, vacant: 0, held: 0 };
    for (const id of block.seatIds) {
      const n = node(id);
      counts.seats += 1;
      if (n.status === 'frozen' || n.status === 'planned') counts.held += 1;
      else if (n.vacant) counts.vacant += 1;
      else if (n.holderPersonId) counts.filled += 1;
    }
    laidBlocks.push({
      id: block.id,
      departmentId: block.departmentId,
      departmentName: dept?.name ?? '',
      tint: dept?.tint ?? 1,
      collapsed: block.collapsed,
      x: bx,
      y: by,
      w: box.bw,
      h: box.bh,
      counts,
      seatIds: block.seatIds,
    });
    // Content is centred when the cluster is wider than its seats need.
    const ox = bx + o.pad + (block.collapsed ? 0 : (box.bw - 2 * o.pad - rel.contentW) / 2);
    const oy = by + o.head;
    const bottom = by + box.bh;
    if (!block.collapsed) {
      for (const s of rel.seats) {
        const hid = vis.hidden.get(s.id);
        const rect = { x: ox + s.x, y: oy + s.y, w: o.cardW, h: o.cardH };
        seatRect.set(s.id, rect);
        laidSeats.push({
          id: s.id,
          blockId: block.id,
          depth: depthOf.get(s.id) ?? s.depth,
          hiddenSeats: hid?.seats ?? 0,
          hiddenVacant: hid?.vacant ?? 0,
          childCount: (tree.children.get(s.id) ?? []).length,
          ...rect,
        });
      }
      for (const e of rel.edges) {
        addEdge(
          e.from,
          e.to,
          e.points.map((p) => ({ x: ox + p.x, y: oy + p.y })),
        );
      }
    }
    // Child blocks below, centred under this one.
    if (box.kids.length > 0) {
      const childBoxes = box.kids.map((kid) => boxes.get(kid.blockId)!);
      const rowW =
        childBoxes.reduce((sum, b) => sum + b.tw, 0) + o.blockGapX * (box.kids.length - 1);
      let cx = slotX + (box.tw - rowW) / 2;
      const cy = by + box.bh + o.blockGapY;
      const laneIndex = new Map<string, number>();
      for (const kid of box.kids) {
        if (!laneIndex.has(kid.parentSeat)) laneIndex.set(kid.parentSeat, laneIndex.size);
      }
      box.kids.forEach((kid, i) => {
        const cb = childBoxes[i]!;
        const kidBlock = blocks.get(kid.blockId)!;
        const kidBoxX = cx + (cb.tw - cb.bw) / 2;
        placeBlockTree(kidBlock, cx, cy);
        const kidCenter = kidBoxX + cb.bw / 2;
        const rootRect = seatRect.get(kid.blockId);
        const target: Point = rootRect
          ? { x: rootRect.x + o.cardW / 2, y: rootRect.y }
          : { x: kidCenter, y: cy };
        const stagger = Math.min(laneIndex.get(kid.parentSeat) ?? 0, 4);
        const busY = bottom + 18 + stagger * 8;
        if (block.collapsed) {
          const sx = bx + box.bw / 2;
          addEdge(kid.parentSeat, kid.blockId, [
            { x: sx, y: bottom },
            { x: sx, y: busY },
            { x: target.x, y: busY },
            { x: target.x, y: target.y },
          ]);
        } else {
          const from = seatRect.get(kid.parentSeat)!;
          const laneX = ox + (rel.lanes.get(kid.parentSeat) ?? from.x + o.cardW / 2 - ox);
          const rowBus = from.y + o.cardH + o.gapY / 2;
          addEdge(kid.parentSeat, kid.blockId, [
            { x: from.x + o.cardW / 2, y: from.y + o.cardH },
            { x: from.x + o.cardW / 2, y: rowBus },
            { x: laneX, y: rowBus },
            { x: laneX, y: busY },
            { x: target.x, y: busY },
            { x: target.x, y: target.y },
          ]);
        }
        cx += cb.tw + o.blockGapX;
      });
    }
  };

  const rootBoxes = rootOrder.map((id) => measureBlockTree(blocks.get(id)!));
  let rx = 0;
  rootOrder.forEach((id, i) => {
    placeBlockTree(blocks.get(id)!, rx, 0);
    rx += rootBoxes[i]!.tw + o.blockGapX;
  });
  const width = Math.max(0, rx - o.blockGapX);
  const height = rootBoxes.reduce((max, b) => Math.max(max, b.th), 0);
  return {
    seats: laidSeats,
    blocks: laidBlocks,
    edges: laidEdges,
    width,
    height,
    cycles: tree.cycles,
    options: o,
  };
}

/** Rectangles of the whole chart as a lookup (seats and blocks by id). */
export function seatRects(layout: ChartLayout): Map<string, LaidSeat> {
  return new Map(layout.seats.map((seat) => [seat.id, seat]));
}
