'use client';

import {
  IconButton,
  OrgCluster,
  OrgSeat,
  cn,
  DRAG_SCALE,
  DRAG_TILT,
  m,
  useMotionValue,
  usePreset,
} from '@solarhr/ui';
import {
  buildTree,
  CONDENSE_BELOW,
  fitView,
  focusView,
  NO_INSETS,
  intersects,
  layoutChart,
  minimapGeometry,
  revealView,
  toChart,
  toScreen,
  topView,
  visibleRect,
  zoomAround,
  ZOOM_LIMITS,
  type ChartLayout,
  type ChartNode,
  type DepartmentInfo,
  type LaidBlock,
  type LaidEdge,
  type Rect,
  type View,
} from '@solarhr/module-org/chart';
import { ChevronsDownUp, ChevronsUpDown, Maximize, Minus, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { SeatCard, openCardMenu, type DropState, type SeatActions } from './seat-card';

export interface ChartCanvasHandle {
  /** Pans and zooms to a seat, moves keyboard focus to it. The parent expands what hides it first. */
  focusSeat: (id: string, options?: { zoom?: number }) => void;
  fit: () => void;
}

export interface ChartCanvasProps {
  nodes: readonly ChartNode[];
  departments: readonly DepartmentInfo[];
  collapsedSeats: ReadonlySet<string>;
  collapsedDepartments: ReadonlySet<string>;
  onToggleSeat: (id: string) => void;
  onToggleDepartment: (id: string) => void;
  selectedId: string | null;
  highlightId: string | null;
  /** May propose changes and start hiring (the server decides again). */
  canManage: boolean;
  onOpen: (id: string) => void;
  onHire: (id: string) => void;
  /** Drag drop, menu or key: change the line of `id`. `targetId` when the drop chose a manager. */
  onMove: (id: string, targetId?: string) => void;
  onConfirmLine: (id: string) => void;
  onAnnounce?: (message: string) => void;
  onEscape?: () => void;
  className?: string | undefined;
  /** Where the search field goes (top left overlay). */
  search?: ReactNode;
}

/**
 * The zoom the chart opens at: 85 %. Seat names are 13 px, titles and grades 12 px, so at 85 % the
 * smallest text is about 10 px: the lowest size that stays legible on a laptop. Below it people
 * pan; "Fit to screen" is an explicit action.
 */
export const DEFAULT_ZOOM = 0.85;
const ZOOM_KEY = 'solarhr.orgchart.zoom';

/** Last zoom of this browser session, when it was a readable one. */
function readZoom(): number | null {
  try {
    const value = Number(window.sessionStorage.getItem(ZOOM_KEY));
    return Number.isFinite(value) && value >= CONDENSE_BELOW + 0.05 ? value : null;
  } catch {
    return null;
  }
}

const MM_W = 200;
const MM_H = 56;

const contains = (outer: Rect, inner: Rect) =>
  outer.x <= inner.x &&
  outer.y <= inner.y &&
  outer.x + outer.w >= inner.x + inner.w &&
  outer.y + outer.h >= inner.y + inner.h;

/** A polyline with rounded corners (radius `r`). */
function roundedPath(points: LaidEdge['points'], r = 10): string {
  if (points.length < 2) return '';
  let d = `M${points[0]!.x} ${points[0]!.y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const c = points[i + 1]!;
    const l1 = Math.hypot(b.x - a.x, b.y - a.y);
    const l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const k = Math.min(r, l1 / 2, l2 / 2);
    const p1 = { x: b.x - ((b.x - a.x) / l1) * k, y: b.y - ((b.y - a.y) / l1) * k };
    const p2 = { x: b.x + ((c.x - b.x) / l2) * k, y: b.y + ((c.y - b.y) / l2) * k };
    d += ` L${p1.x} ${p1.y} Q${b.x} ${b.y} ${p2.x} ${p2.y}`;
  }
  const last = points[points.length - 1]!;
  return `${d} L${last.x} ${last.y}`;
}

interface EdgeShape {
  edge: LaidEdge;
  d: string;
  box: Rect;
}

function edgeShapes(layout: ChartLayout): EdgeShape[] {
  return layout.edges.map((edge) => {
    const xs = edge.points.map((p) => p.x);
    const ys = edge.points.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return {
      edge,
      d: roundedPath(edge.points),
      box: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
    };
  });
}

const signatureOf = (layout: ChartLayout) => {
  let h = 2166136261;
  for (const s of layout.seats) {
    const part = `${s.id}${s.x}${s.y}`;
    for (let i = 0; i < part.length; i++) h = Math.imul(h ^ part.charCodeAt(i), 16777619);
  }
  return `${layout.seats.length}-${layout.width}-${layout.height}-${h >>> 0}`;
};

/**
 * The chart surface: pan (drag, wheel, arrows), zoom (pinch, ⌘/ctrl-wheel, buttons, + −), fit,
 * a minimap, drag-to-reparent, keyboard tree navigation, and condensed dots when zoomed out.
 * Only what is on screen is rendered. Overlay controls sit in reserved bands: fit and focus keep
 * every seat out of them.
 */
export const ChartCanvas = forwardRef<ChartCanvasHandle, ChartCanvasProps>(function ChartCanvas(
  {
    nodes,
    departments,
    collapsedSeats,
    collapsedDepartments,
    onToggleSeat,
    onToggleDepartment,
    selectedId,
    highlightId,
    canManage,
    onOpen,
    onHire,
    onMove,
    onConfirmLine,
    onAnnounce,
    onEscape,
    className,
    search,
  },
  ref,
) {
  const t = useTranslations('org.chart.canvas');
  const ts = useTranslations('org.chart.seat');
  const gentle = usePreset('gentle');
  const smooth = usePreset('smooth');
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // ── data ──
  const layout = useMemo(
    () => layoutChart({ nodes, departments, collapsedSeats, collapsedDepartments }),
    [nodes, departments, collapsedSeats, collapsedDepartments],
  );
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const seatById = useMemo(() => new Map(layout.seats.map((s) => [s.id, s])), [layout]);
  const edges = useMemo(() => edgeShapes(layout), [layout]);
  const signature = useMemo(() => signatureOf(layout), [layout]);
  const departmentName = useMemo(
    () => new Map(departments.map((d) => [d.id, d.name])),
    [departments],
  );
  const meta = useMemo(() => {
    const out = new Map<string, { level: number; position: number; size: number }>();
    const walk = (ids: readonly string[], level: number) => {
      ids.forEach((id, index) => {
        out.set(id, { level, position: index + 1, size: ids.length });
        walk(tree.children.get(id) ?? [], level + 1);
      });
    };
    walk(tree.roots, 1);
    return out;
  }, [tree]);

  // ── view (motion values; React state only for what must re-render) ──
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const s = useMotionValue(1);
  const [target, setTarget] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [condensed, setCondensed] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [renderRect, setRenderRect] = useState<Rect>({ x: 0, y: 0, w: 0, h: 0 });
  const renderRectRef = useRef(renderRect);
  renderRectRef.current = renderRect;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const live = useCallback((): View => ({ x: x.get(), y: y.get(), scale: s.get() }), [x, y, s]);

  const goTo = useCallback(
    (view: View, instant = false) => {
      if (instant) {
        x.stop();
        y.stop();
        s.stop();
        x.set(view.x);
        y.set(view.y);
        s.set(view.scale);
      }
      setTarget(view);
    },
    [x, y, s],
  );
  const settle = useCallback(() => setTarget(live()), [live]);

  const refresh = useCallback(() => {
    const view = live();
    const { w, h } = sizeRef.current;
    if (w === 0) return;
    setCondensed(view.scale < CONDENSE_BELOW);
    setZoomPct(Math.round(view.scale * 100));
    try {
      window.sessionStorage.setItem(ZOOM_KEY, String(Math.round(view.scale * 100) / 100));
    } catch {
      /* storage can be unavailable: the zoom is simply not remembered */
    }
    const seen = visibleRect(view, { w, h }, 0);
    const current = renderRectRef.current;
    if (!contains(current, seen) || current.w > seen.w * 4) {
      setRenderRect(visibleRect(view, { w, h }, 480));
    }
  }, [live]);
  const frameRequest = useRef<number | null>(null);
  const schedule = useCallback(() => {
    if (frameRequest.current !== null) return;
    frameRequest.current = requestAnimationFrame(() => {
      frameRequest.current = null;
      refresh();
    });
  }, [refresh]);
  useEffect(() => {
    const off = [x.on('change', schedule), y.on('change', schedule), s.on('change', schedule)];
    return () => {
      off.forEach((fn) => fn());
      if (frameRequest.current !== null) cancelAnimationFrame(frameRequest.current);
      frameRequest.current = null;
    };
  }, [x, y, s, schedule]);

  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    schedule();
  }, [size, schedule]);

  // Opening view: the whole chart when it stays readable, otherwise its top at a readable zoom.
  const opened = useRef(false);
  const layoutSize = useMemo(
    () => ({ w: layout.width, h: layout.height }),
    [layout.width, layout.height],
  );
  const openingView = useCallback((): View => {
    const free = sizeRef.current;
    const fit = fitView(layoutSize, free, NO_INSETS);
    const remembered = readZoom();
    // Card text must be readable on first sight: never open below DEFAULT_ZOOM unless the person
    // zoomed out themselves earlier in this session. Fit to screen stays an explicit action.
    if (remembered === null && fit.scale >= DEFAULT_ZOOM) return fit;
    const zoom = remembered ?? DEFAULT_ZOOM;
    const own = layout.seats.find((seat) => tree.nodes.get(seat.id)?.own);
    if (own) return focusView(own, free, NO_INSETS, zoom);
    const first = layout.seats[0];
    return first ? topView(first, free, NO_INSETS, zoom) : fit;
  }, [layoutSize, layout.seats, tree]);
  useEffect(() => {
    if (opened.current || size.w === 0 || layout.seats.length === 0) return;
    opened.current = true;
    goTo(openingView(), true);
    refresh();
  }, [size, layout.seats.length, openingView, goTo, refresh]);

  const fit = useCallback(() => {
    goTo(fitView(layoutSize, sizeRef.current, NO_INSETS));
  }, [goTo, layoutSize]);

  const zoomBy = useCallback(
    (factor: number) => {
      const { w, h } = sizeRef.current;
      const anchor = { x: w / 2, y: h / 2 };
      goTo(zoomAround(live(), factor, anchor));
    },
    [goTo, live],
  );

  // ── roving focus and keyboard ──
  const [activeId, setActiveId] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const effectiveActive =
    activeId && seatById.has(activeId) ? activeId : (layout.seats[0]?.id ?? null);

  const revealSeat = useCallback(
    (id: string) => {
      const rect = seatById.get(id);
      if (!rect) return;
      const view = live();
      const free = sizeRef.current;
      if (view.scale < CONDENSE_BELOW + 0.05) {
        // Straight to a readable zoom (no animation through the dots view that would drop focus).
        goTo(focusView(rect, free, NO_INSETS, 0.8), true);
      } else {
        const next = revealView(view, rect, free, NO_INSETS);
        if (next !== view) goTo(next);
      }
    },
    [seatById, live, goTo],
  );
  const moveFocus = useCallback(
    (id: string | null | undefined) => {
      if (!id || !seatById.has(id)) return;
      pendingFocus.current = id;
      setActiveId(id);
      revealSeat(id);
    },
    [seatById, revealSeat],
  );
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const el = frame.current?.querySelector<HTMLElement>(`[data-seat-id="${CSS.escape(id)}"]`);
    if (el) {
      pendingFocus.current = null;
      el.focus({ preventScroll: true });
    }
  });

  const laidAncestor = useCallback(
    (id: string): string | null => {
      let cursor = tree.parentOf.get(id) ?? null;
      while (cursor && !seatById.has(cursor)) cursor = tree.parentOf.get(cursor) ?? null;
      return cursor;
    },
    [tree, seatById],
  );
  const siblings = useCallback(
    (id: string): string[] => {
      const parent = tree.parentOf.get(id) ?? null;
      const list = parent ? (tree.children.get(parent) ?? []) : tree.roots;
      return list.filter((sibling) => seatById.has(sibling));
    },
    [tree, seatById],
  );

  // Toggling keeps the seat you pressed where it is on screen while the layout re-flows.
  const anchor = useRef<{ id: string; x: number; y: number } | null>(null);
  const toggleSeat = useCallback(
    (id: string) => {
      const rect = seatById.get(id);
      if (rect) {
        const at = toScreen(live(), rect);
        anchor.current = { id, x: at.x, y: at.y };
      }
      onToggleSeat(id);
    },
    [seatById, live, onToggleSeat],
  );
  useLayoutEffect(() => {
    const a = anchor.current;
    if (!a) return;
    anchor.current = null;
    const rect = seatById.get(a.id);
    if (!rect) return;
    const view = live();
    goTo({ scale: view.scale, x: a.x - rect.x * view.scale, y: a.y - rect.y * view.scale });
  }, [layout, seatById, live, goTo]);

  const actions: SeatActions = useMemo(
    () => ({
      open: (id) => {
        setActiveId(id);
        onOpen(id);
      },
      hire: onHire,
      move: (id) => onMove(id),
      confirmLine: onConfirmLine,
      toggle: toggleSeat,
    }),
    [onOpen, onHire, onMove, onConfirmLine, toggleSeat],
  );

  const onSeatKey = useCallback(
    (e: KeyboardEvent<HTMLElement>, id: string) => {
      if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
      const node = tree.nodes.get(id);
      const handled = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      switch (e.key) {
        case 'ArrowUp':
          handled();
          moveFocus(laidAncestor(id));
          break;
        case 'ArrowDown': {
          handled();
          const kids = (tree.children.get(id) ?? []).filter((k) => seatById.has(k));
          if (kids[0]) moveFocus(kids[0]);
          else if ((tree.children.get(id) ?? []).length > 0) toggleSeat(id);
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          handled();
          const list = siblings(id);
          const at = list.indexOf(id);
          moveFocus(list[at + (e.key === 'ArrowRight' ? 1 : -1)]);
          break;
        }
        case 'Home':
          handled();
          moveFocus(tree.roots.find((r) => seatById.has(r)));
          break;
        case 'Enter':
        case ' ':
          handled();
          actions.open(id);
          break;
        case 'h':
          if (node?.vacant && canManage && !node.context) {
            handled();
            onHire(id);
          }
          break;
        case 'm':
          if (node && canManage && !node.context && !node.pending) {
            handled();
            onMove(id);
          }
          break;
        case 'c':
          if (node?.inferred && canManage && !node.context) {
            handled();
            onConfirmLine(id);
          }
          break;
        case 'e':
          if ((tree.children.get(id) ?? []).length > 0) {
            handled();
            toggleSeat(id);
          }
          break;
        case 'F10':
        case 'ContextMenu':
          if (e.key === 'ContextMenu' || e.shiftKey) {
            handled();
            openCardMenu(e.currentTarget);
          }
          break;
        case 'Escape':
          onEscape?.();
          break;
      }
    },
    [
      tree,
      seatById,
      moveFocus,
      laidAncestor,
      siblings,
      toggleSeat,
      actions,
      canManage,
      onHire,
      onMove,
      onConfirmLine,
      onEscape,
    ],
  );

  const onFrameKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const step = 96;
    const view = live();
    const pan = (dx: number, dy: number) => goTo({ ...view, x: view.x + dx, y: view.y + dy });
    const map: Record<string, () => void> = {
      ArrowLeft: () => pan(step, 0),
      ArrowRight: () => pan(-step, 0),
      ArrowUp: () => pan(0, step),
      ArrowDown: () => pan(0, -step),
      '+': () => zoomBy(1.25),
      '=': () => zoomBy(1.25),
      '-': () => zoomBy(0.8),
      '0': () => fit(),
      Enter: () => moveFocus(effectiveActive),
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      fn();
    }
  };

  // ── pointer: pan, pinch, wheel, and drag-to-reparent ──
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pan = useRef<{ px: number; py: number; x: number; y: number; moved: boolean } | null>(null);
  const pinch = useRef<{ dist: number; view: View; mid: { x: number; y: number } } | null>(null);
  const candidate = useRef<{ id: string; px: number; py: number; pointerId: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string; target: string | null; state: DropState } | null>(
    null,
  );
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const ghostX = useMotionValue(0);
  const ghostY = useMotionValue(0);
  const grab = useRef({ dx: 0, dy: 0 });

  const local = (e: { clientX: number; clientY: number }) => {
    const r = frame.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const dropTarget = useCallback(
    (id: string, point: { x: number; y: number }): { target: string | null; state: DropState } => {
      const at = toChart(live(), point);
      const hit = layout.seats.find(
        (seat) =>
          seat.id !== id &&
          at.x >= seat.x &&
          at.x <= seat.x + seat.w &&
          at.y >= seat.y &&
          at.y <= seat.y + seat.h,
      );
      if (!hit) return { target: null, state: 'none' };
      if (tree.parentOf.get(id) === hit.id) return { target: null, state: 'none' };
      const below = new Set<string>();
      const stack = [...(tree.children.get(id) ?? [])];
      while (stack.length > 0) {
        const next = stack.pop()!;
        below.add(next);
        stack.push(...(tree.children.get(next) ?? []));
      }
      return { target: hit.id, state: below.has(hit.id) ? 'refused' : 'ok' };
    },
    [layout.seats, tree, live],
  );

  const onCardPointerDown = useCallback((e: PointerEvent<HTMLElement>, id: string) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, a, [data-no-pan]')) return;
    candidate.current = { id, px: e.clientX, py: e.clientY, pointerId: e.pointerId };
    e.stopPropagation();
  }, []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if ((e.target as HTMLElement).closest('[data-no-pan], button, a, input')) return;
    const frameEl = e.currentTarget;
    pointers.current.set(e.pointerId, local(e));
    if (pointers.current.size === 1) {
      x.stop();
      y.stop();
      s.stop();
      pan.current = { px: e.clientX, py: e.clientY, x: x.get(), y: y.get(), moved: false };
    } else if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      pinch.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        view: live(),
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
      pan.current = null;
      for (const id of pointers.current.keys()) frameEl.setPointerCapture(id);
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const frameEl = e.currentTarget;
    const cand = candidate.current;
    if (cand && cand.pointerId === e.pointerId && !dragRef.current) {
      if (Math.hypot(e.clientX - cand.px, e.clientY - cand.py) > 6) {
        frameEl.setPointerCapture(e.pointerId);
        const rect = seatById.get(cand.id);
        const p = local(e);
        if (rect) {
          const at = toScreen(live(), rect);
          grab.current = { dx: p.x - at.x, dy: p.y - at.y };
        }
        setDrag({ id: cand.id, target: null, state: 'none' });
        onAnnounce?.(t('dragStart'));
      }
      return;
    }
    const current = dragRef.current;
    if (current) {
      const p = local(e);
      const view = live();
      const chart = toChart(view, { x: p.x - grab.current.dx, y: p.y - grab.current.dy });
      ghostX.set(chart.x);
      ghostY.set(chart.y);
      const hit = dropTarget(current.id, p);
      if (hit.target !== current.target || hit.state !== current.state) {
        setDrag({ id: current.id, ...hit });
      }
      return;
    }
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, local(e));
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const next = zoomAround(pinch.current.view, dist / pinch.current.dist, pinch.current.mid);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      x.set(next.x + (mid.x - pinch.current.mid.x));
      y.set(next.y + (mid.y - pinch.current.mid.y));
      s.set(next.scale);
      return;
    }
    const start = pan.current;
    if (!start) return;
    const dx = e.clientX - start.px;
    const dy = e.clientY - start.py;
    if (!start.moved && Math.hypot(dx, dy) > 4) {
      start.moved = true;
      frameEl.setPointerCapture(e.pointerId);
    }
    if (start.moved) {
      x.set(start.x + dx);
      y.set(start.y + dy);
    }
  };

  const endPointer = (e: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = dragRef.current;
    if (candidate.current?.pointerId === e.pointerId) candidate.current = null;
    if (current) {
      setDrag(null);
      if (!cancelled && current.target && current.state !== 'none') {
        onMove(current.id, current.target);
      } else onAnnounce?.(t('dragCancel'));
      return;
    }
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) {
      pan.current = null;
      settle();
    } else if (pointers.current.size === 1 && !pan.current) {
      const [only] = [...pointers.current.values()];
      if (only) {
        pan.current = { px: e.clientX, py: e.clientY, x: x.get(), y: y.get(), moved: true };
      }
    }
  };

  // ⌘/ctrl + wheel zooms around the cursor; plain wheel pans. Needs a non-passive listener.
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('[data-no-wheel]')) return;
      e.preventDefault();
      x.stop();
      y.stop();
      s.stop();
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        const next = zoomAround(live(), Math.exp(-e.deltaY * 0.01), {
          x: e.clientX - r.left,
          y: e.clientY - r.top,
        });
        x.set(next.x);
        y.set(next.y);
        s.set(next.scale);
      } else {
        x.set(x.get() - e.deltaX);
        y.set(y.get() - e.deltaY);
      }
      if (wheelTimer.current) clearTimeout(wheelTimer.current);
      wheelTimer.current = setTimeout(settle, 140);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [x, y, s, live, settle]);

  useEffect(() => {
    if (!drag) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrag(null);
        candidate.current = null;
        onAnnounce?.(t('dragCancel'));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag, onAnnounce, t]);

  // ── focusing a seat from outside (search) ──
  const wanted = useRef<{ id: string; zoom: number } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  useImperativeHandle(
    ref,
    () => ({
      focusSeat: (id, options) => {
        wanted.current = { id, zoom: options?.zoom ?? 1 };
        setFocusTick((n) => n + 1);
      },
      fit,
    }),
    [fit],
  );
  useLayoutEffect(() => {
    const want = wanted.current;
    if (!want) return;
    const rect = seatById.get(want.id);
    if (!rect || size.w === 0) return;
    wanted.current = null;
    goTo(focusView(rect, sizeRef.current, NO_INSETS, want.zoom));
    pendingFocus.current = want.id;
    setActiveId(want.id);
  }, [focusTick, seatById, size.w, goTo]);

  // ── what to draw ──
  const forced = useMemo(
    () => new Set([effectiveActive, selectedId, highlightId, drag?.id].filter(Boolean) as string[]),
    [effectiveActive, selectedId, highlightId, drag?.id],
  );
  const seatsOnScreen = useMemo(
    () => layout.seats.filter((seat) => forced.has(seat.id) || intersects(seat, renderRect)),
    [layout.seats, renderRect, forced],
  );
  const blocksOnScreen = useMemo(
    () => layout.blocks.filter((block) => intersects(block, renderRect)),
    [layout.blocks, renderRect],
  );
  const edgesOnScreen = useMemo(
    () => edges.filter((shape) => intersects(shape.box, renderRect)),
    [edges, renderRect],
  );
  const dotsByBlock = useMemo(() => {
    const out = new Map<string, { id: string; kind: DotKind; context: boolean }[]>();
    for (const block of layout.blocks) {
      out.set(
        block.id,
        block.seatIds.map((id) => {
          const node = tree.nodes.get(id)!;
          const kind: DotKind = node.vacant
            ? 'vacant'
            : node.status === 'frozen'
              ? 'frozen'
              : node.status === 'planned'
                ? 'planned'
                : 'filled';
          return { id, kind, context: node.context };
        }),
      );
    }
    return out;
  }, [layout.blocks, tree]);
  const manager = useCallback(
    (id: string) => {
      const parent = tree.parentOf.get(id);
      return parent ? (tree.nodes.get(parent)?.title ?? null) : null;
    },
    [tree],
  );

  const dragNode = drag ? tree.nodes.get(drag.id) : undefined;
  const mm = useMemo(
    () => minimapGeometry({ w: layout.width, h: layout.height }, MM_W - 8, MM_H - 8),
    [layout.width, layout.height],
  );
  const toMinimap = (px: number, py: number) => ({
    x: (px - (MM_W - mm.w) / 2) / (mm.scale || 1),
    y: (py - (MM_H - mm.h) / 2) / (mm.scale || 1),
  });

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-hero border border-border bg-surface-2/50',
        className,
      )}
      data-testid="org-chart-canvas"
    >
      {/* Controls sit in their own row above the chart: no card can ever be under one. */}
      <div
        data-testid="org-chart-toolbar"
        className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2"
      >
        {search}
        <div
          className="flex items-center gap-0.5 rounded-card border border-border p-1"
          role="group"
          aria-label={t('zoom.group')}
        >
          <IconButton
            size="sm"
            label={t('zoom.out')}
            shortcut="-"
            icon={<Minus />}
            onClick={() => zoomBy(0.8)}
          />
          <span
            className="num w-11 text-center text-caption text-text-2"
            data-testid="zoom-level"
            aria-live="polite"
          >
            {zoomPct}%
          </span>
          <IconButton
            size="sm"
            label={t('zoom.in')}
            shortcut="+"
            icon={<Plus />}
            onClick={() => zoomBy(1.25)}
          />
          <IconButton
            size="sm"
            label={t('zoom.fit')}
            shortcut="0"
            icon={<Maximize />}
            onClick={fit}
          />
        </div>
        <div className="flex-1" />
        <div
          data-testid="org-chart-minimap"
          aria-hidden="true"
          className="relative hidden overflow-hidden rounded-control border border-border bg-surface-2 md:block"
          style={{ width: MM_W, height: MM_H }}
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const point = toMinimap(e.clientX - r.left, e.clientY - r.top);
            goTo(
              focusView(
                { x: point.x, y: point.y, w: 0, h: 0 },
                sizeRef.current,
                NO_INSETS,
                live().scale,
                ZOOM_LIMITS,
              ),
            );
          }}
        >
          <MinimapLayer layout={layout} mm={mm} />
          <MinimapViewport x={x} y={y} s={s} size={size} mm={mm} />
        </div>
      </div>
      <div
        ref={frame}
        role="group"
        aria-label={t('label')}
        aria-roledescription={t('role')}
        aria-describedby="org-chart-keys"
        tabIndex={0}
        onKeyDown={onFrameKey}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e)}
        onPointerCancel={(e) => endPointer(e, true)}
        data-testid="org-chart-viewport"
        className="relative min-h-[360px] flex-1 cursor-grab overflow-hidden touch-none select-none outline-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        style={{
          backgroundImage: 'radial-gradient(var(--sh-border) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      >
        <span id="org-chart-keys" className="sr-only">
          {t('keys')}
        </span>
        <m.div
          data-testid="org-chart-world"
          style={{
            x,
            y,
            scale: s,
            originX: 0,
            originY: 0,
            width: layout.width,
            height: layout.height,
          }}
          animate={{ x: target.x, y: target.y, scale: target.scale }}
          transition={gentle}
          className="absolute left-0 top-0 will-change-transform"
        >
          {/* Department clusters: visual only. */}
          <div aria-hidden="true" className="pointer-events-none absolute inset-0">
            {blocksOnScreen.map((block) => (
              <BlockBox
                key={block.id}
                block={block}
                condensed={condensed}
                zoom={zoomPct / 100}
                transition={smooth}
                label={t('block.meta', {
                  seats: block.counts.seats,
                  vacant: block.counts.vacant,
                })}
                dots={dotsByBlock.get(block.id) ?? []}
              />
            ))}
          </div>
          <m.svg
            key={signature}
            aria-hidden="true"
            width={layout.width}
            height={layout.height}
            className="pointer-events-none absolute left-0 top-0 overflow-visible"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={gentle}
          >
            {edgesOnScreen.map(({ edge, d }) => (
              <path
                key={edge.id}
                d={d}
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeWidth={condensed ? 1 : 1.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={edge.pending ? '2 4' : edge.inferred ? '7 5' : undefined}
                data-edge={edge.id}
                data-inferred={edge.inferred || undefined}
                data-pending={edge.pending || undefined}
                className={cn(
                  edge.pending
                    ? 'stroke-warning'
                    : edge.inferred
                      ? 'stroke-text-3'
                      : 'stroke-border-strong',
                )}
              />
            ))}
          </m.svg>
          {condensed ? null : (
            <div
              role="tree"
              aria-label={t('tree')}
              aria-multiselectable="false"
              className="absolute inset-0"
            >
              {seatsOnScreen.map((seat) => {
                const node = tree.nodes.get(seat.id)!;
                const info = meta.get(seat.id);
                return (
                  <m.div
                    key={seat.id}
                    initial={{ x: seat.x, y: seat.y }}
                    animate={{ x: seat.x, y: seat.y }}
                    transition={smooth}
                    className={cn(
                      'absolute left-0 top-0',
                      (seat.id === effectiveActive || seat.id === drag?.id) && 'z-10',
                    )}
                  >
                    <SeatCard
                      node={node}
                      department={departmentName.get(node.departmentId) ?? ''}
                      managerTitle={manager(seat.id)}
                      childCount={seat.childCount}
                      hiddenSeats={seat.hiddenSeats}
                      hiddenVacant={seat.hiddenVacant}
                      level={info?.level ?? 1}
                      position={info?.position ?? 1}
                      setSize={info?.size ?? 1}
                      expanded={seat.childCount > 0 ? seat.hiddenSeats === 0 : undefined}
                      selected={selectedId === seat.id}
                      highlighted={highlightId === seat.id}
                      active={effectiveActive === seat.id}
                      dragging={drag?.id === seat.id}
                      drop={drag?.target === seat.id ? drag.state : 'none'}
                      canManage={canManage}
                      actions={actions}
                      onKeyDown={onSeatKey}
                      onFocusSeat={setActiveId}
                      onCardPointerDown={canManage && !node.context ? onCardPointerDown : undefined}
                    />
                  </m.div>
                );
              })}
            </div>
          )}
          {/* Department controls (focusable, so outside the hidden cluster layer). */}
          {blocksOnScreen.map((block) => (
            <BlockControl
              key={block.id}
              block={block}
              condensed={condensed}
              onToggle={onToggleDepartment}
              onZoomTo={(rect) => goTo(focusView(rect, sizeRef.current, NO_INSETS, 0.7))}
              labels={{
                collapse: t('block.collapse', { name: block.departmentName }),
                expand: t('block.expand', { name: block.departmentName }),
                zoomTo: t('block.zoomTo', { name: block.departmentName }),
              }}
            />
          ))}
          {drag && dragNode && (
            <m.div
              aria-hidden="true"
              style={{ x: ghostX, y: ghostY }}
              initial={{ rotate: 0, scale: 1 }}
              animate={{ rotate: DRAG_TILT, scale: DRAG_SCALE }}
              transition={smooth}
              className="pointer-events-none absolute left-0 top-0 z-30 shadow-popover"
            >
              <OrgSeat
                title={dragNode.title}
                grade={dragNode.gradeCode}
                person={dragNode.holderName ? { name: dragNode.holderName } : undefined}
                vacantLabel={ts('vacant')}
                hireLabel={ts('hire')}
              />
            </m.div>
          )}
        </m.div>
      </div>
    </div>
  );
});

const MinimapLayer = memo(function MinimapLayer({
  layout,
  mm,
}: {
  layout: ChartLayout;
  mm: { scale: number; w: number; h: number };
}) {
  const ox = (MM_W - mm.w) / 2;
  const oy = (MM_H - mm.h) / 2;
  return (
    <svg width={MM_W} height={MM_H} className="absolute inset-0">
      <g transform={`translate(${ox} ${oy}) scale(${mm.scale})`}>
        {layout.blocks.map((b) => (
          <rect
            key={b.id}
            x={b.x}
            y={b.y}
            width={b.w}
            height={b.h}
            rx={24}
            className="fill-surface-3"
          />
        ))}
        {layout.seats.map((seat) => (
          <rect
            key={seat.id}
            x={seat.x}
            y={seat.y}
            width={seat.w}
            height={seat.h}
            rx={12}
            className="fill-text-3"
          />
        ))}
      </g>
    </svg>
  );
});

/** The window rectangle in the minimap; follows the view without re-rendering the chart. */
function MinimapViewport({
  x,
  y,
  s,
  size,
  mm,
}: {
  x: ReturnType<typeof useMotionValue<number>>;
  y: ReturnType<typeof useMotionValue<number>>;
  s: ReturnType<typeof useMotionValue<number>>;
  size: { w: number; h: number };
  mm: { scale: number; w: number; h: number };
}) {
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  useEffect(() => {
    let frame: number | null = null;
    const update = () => {
      frame = null;
      setView({ x: x.get(), y: y.get(), scale: s.get() });
    };
    const schedule = () => {
      if (frame === null) frame = requestAnimationFrame(update);
    };
    schedule();
    const off = [x.on('change', schedule), y.on('change', schedule), s.on('change', schedule)];
    return () => {
      off.forEach((fn) => fn());
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [x, y, s]);
  const win = visibleRect(view, size, 0);
  const ox = (MM_W - mm.w) / 2;
  const oy = (MM_H - mm.h) / 2;
  return (
    <svg width={MM_W} height={MM_H} className="pointer-events-none absolute inset-0">
      <rect
        x={ox + win.x * mm.scale}
        y={oy + win.y * mm.scale}
        width={Math.max(4, win.w * mm.scale)}
        height={Math.max(4, win.h * mm.scale)}
        rx={3}
        strokeWidth={1.5}
        className="fill-accent/10 stroke-accent"
      />
    </svg>
  );
}

type DotKind = 'filled' | 'vacant' | 'frozen' | 'planned';

const BlockBox = memo(function BlockBox({
  block,
  condensed,
  zoom,
  transition,
  label,
  dots,
}: {
  block: LaidBlock;
  condensed: boolean;
  zoom: number;
  transition: object;
  label: string;
  dots: readonly { id: string; kind: DotKind; context: boolean }[];
}) {
  const tint = Math.min(8, Math.max(1, block.tint)) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  const summary = condensed || block.collapsed;
  // A fixed on-screen size for the label (about 13 px), as large as the cluster can hold.
  const k = condensed ? Math.max(1, Math.min(0.62 / Math.max(zoom, 0.05), (block.h - 24) / 62)) : 1;
  return (
    <m.div
      initial={{ x: block.x, y: block.y, width: block.w, height: block.h }}
      animate={{ x: block.x, y: block.y, width: block.w, height: block.h }}
      transition={transition}
      className="absolute left-0 top-0"
      data-block={block.id}
      data-department={block.departmentName}
    >
      <OrgCluster
        name={block.departmentName}
        tint={tint}
        meta={label}
        condensed={summary}
        headcount={block.counts.filled}
        className="relative h-full"
      >
        {null}
      </OrgCluster>
      {summary && (
        <div
          className="pointer-events-none absolute left-4 top-3 origin-top-left"
          style={{
            width: (block.w - 24) / k,
            transform: k === 1 ? undefined : `scale(${k})`,
          }}
        >
          <div className="flex items-start gap-2">
            <span className="num text-title-2">{block.counts.filled}</span>
            <span className="min-w-0 break-words text-headline [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2] overflow-hidden">
              {block.departmentName}
            </span>
          </div>
          {condensed ? (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {dots.map((dot) => (
                <span
                  key={dot.id}
                  data-dot={dot.kind}
                  className={cn(
                    'block size-2.5 rounded-full',
                    dot.kind === 'vacant' && 'border-[1.5px] border-dashed border-accent',
                    dot.kind === 'frozen' && 'border-[1.5px] border-border-strong bg-surface',
                    dot.kind === 'planned' &&
                      'border-[1.5px] border-dotted border-accent bg-surface',
                    dot.kind === 'filled' && 'bg-text-2',
                    dot.context && 'opacity-40',
                  )}
                />
              ))}
            </div>
          ) : (
            <p className="num mt-0.5 truncate text-callout text-text-2">{label}</p>
          )}
        </div>
      )}
    </m.div>
  );
});

function BlockControl({
  block,
  condensed,
  onToggle,
  onZoomTo,
  labels,
}: {
  block: LaidBlock;
  condensed: boolean;
  onToggle: (departmentId: string) => void;
  onZoomTo: (rect: Rect) => void;
  labels: { collapse: string; expand: string; zoomTo: string };
}) {
  if (condensed) {
    return (
      <button
        type="button"
        data-no-pan
        aria-label={labels.zoomTo}
        title={block.departmentName}
        onClick={() => onZoomTo(block)}
        className="absolute rounded-hero outline-none focus-visible:ring-3 focus-visible:ring-accent"
        style={{ left: block.x, top: block.y, width: block.w, height: block.h }}
      />
    );
  }
  if (block.collapsed) {
    return (
      <button
        type="button"
        data-no-pan
        data-testid="department-expand"
        aria-label={labels.expand}
        onClick={() => onToggle(block.departmentId)}
        className="absolute flex items-start justify-end rounded-hero p-3 text-text-2 outline-none hover:text-text focus-visible:ring-3 focus-visible:ring-accent"
        style={{ left: block.x, top: block.y, width: block.w, height: block.h }}
      >
        <ChevronsUpDown aria-hidden="true" className="size-4" />
      </button>
    );
  }
  return (
    <button
      type="button"
      data-no-pan
      data-testid="department-collapse"
      aria-label={labels.collapse}
      onClick={() => onToggle(block.departmentId)}
      className="absolute grid size-7 place-items-center rounded-control text-text-2 outline-none hover:bg-hover hover:text-text focus-visible:ring-3 focus-visible:ring-accent"
      style={{ left: block.x + block.w - 36, top: block.y + 8 }}
    >
      <ChevronsDownUp aria-hidden="true" className="size-4" />
    </button>
  );
}
