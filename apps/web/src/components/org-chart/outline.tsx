'use client';

import {
  Avatar,
  Badge,
  GradePill,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  cn,
} from '@solarhr/ui';
import {
  buildTree,
  type ChartNode,
  type DepartmentInfo,
  type Tree,
} from '@solarhr/module-org/chart';
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Hourglass,
  MoreHorizontal,
  Snowflake,
  UserPlus,
} from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { openCardMenu, type SeatActions } from './seat-card';

export interface OutlineProps {
  nodes: readonly ChartNode[];
  departments: readonly DepartmentInfo[];
  collapsedSeats: ReadonlySet<string>;
  selectedId: string | null;
  highlightId: string | null;
  canManage: boolean;
  /** Narrows the list to matches and the seats above them. */
  query: string;
  actions: SeatActions;
  onEscape?: () => void;
  className?: string | undefined;
}

const normalise = (text: string) => text.toLocaleLowerCase();

/**
 * The same tree as a list: for people who prefer one, and for phones. Standard tree keys: ↑↓ move,
 * → opens or goes in, ← closes or goes out, Enter opens the seat; h, m and c act on the seat.
 */
export function OrgOutline({
  nodes,
  departments,
  collapsedSeats,
  selectedId,
  highlightId,
  canManage,
  query,
  actions,
  onEscape,
  className,
}: OutlineProps) {
  const t = useTranslations('org.chart.outline');
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const departmentName = useMemo(
    () => new Map(departments.map((d) => [d.id, d.name])),
    [departments],
  );

  const q = normalise(query.trim());
  const matches = useMemo(() => {
    if (!q) return null;
    const hit = new Set<string>();
    for (const node of nodes) {
      const hay = normalise(
        `${node.holderName ?? ''} ${node.title} ${node.code} ${departmentName.get(node.departmentId) ?? ''}`,
      );
      if (hay.includes(q)) {
        let cursor: string | null = node.id;
        while (cursor && !hit.has(cursor)) {
          hit.add(cursor);
          cursor = tree.parentOf.get(cursor) ?? null;
        }
      }
    }
    return hit;
  }, [q, nodes, tree, departmentName]);

  const isOpen = useCallback(
    (id: string) => (matches ? true : !collapsedSeats.has(id)),
    [matches, collapsedSeats],
  );

  /** Visible rows in reading order, with their place in the tree (a flat tree: levels by number). */
  const rows = useMemo(() => {
    const out: { id: string; level: number; position: number; size: number }[] = [];
    const walk = (ids: readonly string[], level: number) => {
      const shown = ids.filter((id) => !matches || matches.has(id));
      shown.forEach((id, index) => {
        out.push({ id, level, position: index + 1, size: shown.length });
        if (isOpen(id)) walk(tree.children.get(id) ?? [], level + 1);
      });
    };
    walk(tree.roots, 1);
    return out;
  }, [tree, matches, isOpen]);
  const order = useMemo(() => rows.map((row) => row.id), [rows]);

  const [activeId, setActiveId] = useState<string | null>(null);
  const active = activeId && order.includes(activeId) ? activeId : (order[0] ?? null);
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    const el = root.current?.querySelector<HTMLElement>(`[data-outline-id="${CSS.escape(id)}"]`);
    if (el) {
      focusNext.current = null;
      el.focus();
    }
  });
  const go = useCallback((id: string | null | undefined) => {
    if (!id) return;
    focusNext.current = id;
    setActiveId(id);
  }, []);

  const onKey = (e: KeyboardEvent<HTMLElement>, id: string) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
    const node = tree.nodes.get(id)!;
    const kids = tree.children.get(id) ?? [];
    const at = order.indexOf(id);
    const done = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    switch (e.key) {
      case 'ArrowDown':
        done();
        go(order[at + 1]);
        break;
      case 'ArrowUp':
        done();
        go(order[at - 1]);
        break;
      case 'ArrowRight':
        done();
        if (kids.length > 0 && !isOpen(id)) actions.toggle(id);
        else go(kids.find((k) => order.includes(k)));
        break;
      case 'ArrowLeft':
        done();
        if (kids.length > 0 && isOpen(id) && !matches) actions.toggle(id);
        else go(tree.parentOf.get(id));
        break;
      case 'Home':
        done();
        go(order[0]);
        break;
      case 'End':
        done();
        go(order[order.length - 1]);
        break;
      case 'Enter':
      case ' ':
        done();
        actions.open(id);
        break;
      case 'h':
        if (node.vacant && canManage && !node.context) {
          done();
          actions.hire(id);
        }
        break;
      case 'm':
        if (canManage && !node.context && !node.pending) {
          done();
          actions.move(id);
        }
        break;
      case 'c':
        if (node.inferred && canManage && !node.context) {
          done();
          actions.confirmLine(id);
        }
        break;
      case 'F10':
      case 'ContextMenu':
        if (e.key === 'ContextMenu' || e.shiftKey) {
          done();
          openCardMenu(e.currentTarget);
        }
        break;
      case 'Escape':
        onEscape?.();
        break;
    }
  };

  if (order.length === 0) {
    return (
      <p className="rounded-card border border-dashed border-border p-6 text-center text-callout text-text-2">
        {t('noMatches')}
      </p>
    );
  }

  return (
    <div
      ref={root}
      role="tree"
      aria-label={t('label')}
      data-testid="org-outline"
      className={cn('flex flex-col gap-1.5', className)}
    >
      {rows.map((row) => (
        <OutlineItem
          key={row.id}
          node={tree.nodes.get(row.id)!}
          parent={
            tree.parentOf.get(row.id) ? (tree.nodes.get(tree.parentOf.get(row.id)!) ?? null) : null
          }
          childCount={(tree.children.get(row.id) ?? []).length}
          level={row.level}
          position={row.position}
          setSize={row.size}
          open={isOpen(row.id)}
          roving={active === row.id}
          selected={selectedId === row.id}
          highlighted={highlightId === row.id}
          canManage={canManage}
          department={departmentName.get(tree.nodes.get(row.id)!.departmentId) ?? ''}
          actions={actions}
          onKey={onKey}
          onFocusItem={setActiveId}
        />
      ))}
    </div>
  );
}

interface ItemProps {
  node: ChartNode;
  parent: ChartNode | null;
  childCount: number;
  level: number;
  position: number;
  setSize: number;
  open: boolean;
  roving: boolean;
  selected: boolean;
  highlighted: boolean;
  canManage: boolean;
  department: string;
  actions: SeatActions;
  onKey: (e: KeyboardEvent<HTMLElement>, id: string) => void;
  onFocusItem: (id: string) => void;
}

function OutlineItem(props: ItemProps) {
  const { node, parent, childCount, level, position, setSize, open, roving, selected } = props;
  const { highlighted, canManage, department, actions, onKey, onFocusItem } = props;
  const ts = useTranslations('org.chart.seat');
  const id = node.id;
  const vacant = node.vacant;
  const frozen = node.status === 'frozen';
  const planned = node.status === 'planned';
  const name = node.holderName ?? (node.holderPersonId ? ts('holderHidden') : null);
  // The name of the row is its text; this is read after it.
  const details = [
    ts('aria.grade', { grade: node.gradeCode }),
    department,
    parent ? ts('aria.reportsTo', { title: parent.title }) : ts('aria.top'),
    frozen ? ts('status.frozen') : planned ? ts('status.planned') : null,
    childCount > 0 ? ts('aria.reports', { count: childCount }) : null,
    node.inferred ? ts('aria.inferred') : null,
    node.pending ? ts('pending') : null,
    node.context ? ts('aria.context') : null,
  ]
    .filter(Boolean)
    .join('. ');
  const descId = `outline-desc-${id}`;
  return (
    <div role="none" className="contents">
      <div
        role="treeitem"
        data-outline-id={id}
        data-vacant={vacant || undefined}
        data-pending={node.pending ? 'true' : undefined}
        data-inferred={node.inferred || undefined}
        aria-describedby={descId}
        aria-level={level}
        aria-posinset={position}
        aria-setsize={setSize}
        aria-selected={selected}
        aria-expanded={childCount > 0 ? open : undefined}
        tabIndex={roving ? 0 : -1}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onFocusItem(id);
        }}
        onKeyDown={(e) => onKey(e, id)}
        onClick={() => actions.open(id)}
        data-row
        className={cn(
          'flex min-h-14 cursor-pointer items-center gap-3 rounded-card border bg-surface px-3 py-2 outline-none transition-[box-shadow,border-color] ease-smooth hover:shadow-popover',
          'focus-visible:ring-3 focus-visible:ring-accent',
          vacant ? 'border-dashed border-border-strong bg-surface/60' : 'border-border',
          frozen && 'bg-surface-2',
          planned && 'border-dotted border-accent',
          node.context && 'opacity-60',
          selected && 'border-accent ring-3 ring-accent-soft',
          highlighted && 'ring-4 ring-accent',
        )}
        style={{ marginInlineStart: `${Math.min(level - 1, 6) * 16}px` }}
      >
        {childCount > 0 ? (
          <IconButton
            size="sm"
            label={open ? ts('actions.collapse') : ts('actions.expand')}
            tooltip={false}
            tabIndex={roving ? 0 : -1}
            icon={open ? <ChevronDown /> : <ChevronRight />}
            onClick={(e) => {
              e.stopPropagation();
              actions.toggle(id);
            }}
            className="size-7 w-7 shrink-0"
            aria-expanded={open}
            data-testid="outline-toggle"
          />
        ) : (
          <span className="w-7 shrink-0" aria-hidden="true" />
        )}
        {vacant ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-full border border-dashed border-border-strong text-text-3">
            <UserPlus aria-hidden="true" className="size-4" />
          </span>
        ) : frozen ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-3 text-text-2">
            <Snowflake aria-hidden="true" className="size-4" />
          </span>
        ) : planned ? (
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-ink">
            <CalendarClock aria-hidden="true" className="size-4" />
          </span>
        ) : (
          <Avatar name={name ?? '?'} size="sm" decorative />
        )}
        <span className="min-w-0 flex-1">
          <span
            className={cn('block truncate text-callout font-semibold', vacant && 'text-text-2')}
          >
            {vacant ? ts('vacant') : (name ?? node.title)}
          </span>
          <span className="block truncate text-caption text-text-2">
            {node.title} · {department}
          </span>
        </span>
        <span className="hidden shrink-0 items-center gap-1.5 sm:flex">
          {frozen && <Badge icon={<Snowflake />}>{ts('status.frozenShort')}</Badge>}
          {planned && (
            <Badge tone="accent" icon={<CalendarClock />}>
              {ts('status.plannedShort')}
            </Badge>
          )}
          {node.pending && (
            <Badge tone="warning" icon={<Hourglass />}>
              {ts('pendingShort')}
            </Badge>
          )}
          {node.inferred && !node.pending && (
            <Badge icon={<CircleHelp />}>{ts('inferredShort')}</Badge>
          )}
        </span>
        <GradePill grade={node.gradeCode} />
        {vacant && canManage && !node.context && (
          <button
            type="button"
            tabIndex={roving ? 0 : -1}
            onClick={(e) => {
              e.stopPropagation();
              actions.hire(id);
            }}
            className="inline-flex h-7 shrink-0 items-center rounded-full bg-accent-fill px-3 text-caption text-on-accent outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
          >
            {ts('hire')}
            <span className="sr-only"> {node.title}</span>
          </button>
        )}
        {!node.context && (
          <span onClick={(e) => e.stopPropagation()}>
            <Menu>
              <MenuTrigger asChild>
                <IconButton
                  size="sm"
                  label={ts('menu')}
                  tooltip={false}
                  tabIndex={roving ? 0 : -1}
                  icon={<MoreHorizontal />}
                  className="size-8 w-8 text-text-2"
                />
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => actions.open(id)}>{ts('actions.open')}</MenuItem>
                {vacant && canManage && (
                  <MenuItem icon={<UserPlus />} onSelect={() => actions.hire(id)}>
                    {ts('actions.hire')}
                  </MenuItem>
                )}
                {canManage && !node.pending && (
                  <MenuItem onSelect={() => actions.move(id)}>{ts('actions.move')}</MenuItem>
                )}
                {canManage && node.inferred && (
                  <MenuItem onSelect={() => actions.confirmLine(id)}>
                    {ts('actions.confirm')}
                  </MenuItem>
                )}
                {childCount > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuItem onSelect={() => actions.toggle(id)}>
                      {open ? ts('actions.collapse') : ts('actions.expand')}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </span>
        )}
      </div>
      <span id={descId} className="sr-only">
        {details}
      </span>
    </div>
  );
}
