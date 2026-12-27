'use client';

import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimation,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Plus } from 'lucide-react';
import { m } from 'motion/react';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../lib/cn';
import { DRAG_SCALE, DRAG_TILT } from '../motion/presets';
import { useReducedMotionPref } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { CountBadge } from './badge';
import { IconButton } from './button';

export interface KanbanColumnDef {
  id: string;
  title: string;
  /** Small dot colour to identify the stage. Tints only, never status colours. */
  tint?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Hint shown when the column is empty. */
  emptyHint?: string;
}

export interface KanbanMove {
  itemId: string;
  from: string;
  to: string;
  index: number;
}

export interface KanbanProps<T> {
  columns: KanbanColumnDef[];
  /** Items per column id, in order. */
  items: Record<string, T[]>;
  getId: (item: T) => string;
  /** Plain-text name for screen-reader announcements. */
  getLabel: (item: T) => string;
  renderCard: (item: T, state: { overlay: boolean }) => ReactNode;
  /**
   * Save the move. The board shows it at once; return the save's promise (e.g. `mutateAsync`) and a
   * rejection puts the card back. Without one, pass new `items` to change what is shown.
   */
  onMove: (move: KanbanMove, next: Record<string, T[]>) => void | Promise<unknown>;
  onQuickAdd?: (columnId: string) => void;
  onOpen?: (item: T) => void;
  label: string;
  className?: string | undefined;
}

const tintDot = [
  '',
  'bg-tint-1',
  'bg-tint-2',
  'bg-tint-3',
  'bg-tint-4',
  'bg-tint-5',
  'bg-tint-6',
  'bg-tint-7',
  'bg-tint-8',
];

/**
 * Board: columns with counts, spring drag, quick-add. Cards lift with shadow and a 2° tilt;
 * others make room; the drop settles. Keyboard: Space to pick up, arrows to move, Space to drop, Esc to cancel.
 */
export function Kanban<T>({
  columns,
  items,
  getId,
  getLabel,
  renderCard,
  onMove,
  onQuickAdd,
  onOpen,
  label,
  className,
}: KanbanProps<T>) {
  const t = useUiT();
  const reduced = useReducedMotionPref();
  const [local, setLocal] = useState(items);
  const [activeId, setActiveId] = useState<string | null>(null);
  const origin = useRef<{ col: string; index: number } | null>(null);
  const dndId = useId();
  const [mounted, setMounted] = useState(false);
  // What the parent holds now, for putting a card back after a save fails.
  const latest = useRef(items);
  latest.current = items;
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!activeId) setLocal(items);
  }, [items, activeId]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A finger must rest before it lifts a card; a swipe still scrolls the board.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const findCol = (id: string): string | undefined => {
    if (id in local) return id;
    return Object.keys(local).find((c) => local[c]?.some((it) => getId(it) === id));
  };

  const itemById = useMemo(() => {
    const m = new Map<string, T>();
    Object.values(local).forEach((list) => list.forEach((it) => m.set(getId(it), it)));
    return m;
  }, [local, getId]);

  const colTitle = (id: string | undefined) => columns.find((c) => c.id === id)?.title ?? '';

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      t('kanban.pickedUp', {
        item: getLabel(itemById.get(String(active.id)) as T),
        column: colTitle(findCol(String(active.id))),
      }),
    onDragOver: ({ active, over }) =>
      over
        ? t('kanban.movedOver', {
            item: getLabel(itemById.get(String(active.id)) as T),
            column: colTitle(findCol(String(over.id))),
          })
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? t('kanban.dropped', {
            item: getLabel(itemById.get(String(active.id)) as T),
            column: colTitle(findCol(String(over.id))),
          })
        : undefined,
    onDragCancel: ({ active }) =>
      t('kanban.cancelled', { item: getLabel(itemById.get(String(active.id)) as T) }),
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    const id = String(active.id);
    const col = findCol(id);
    setActiveId(id);
    origin.current = col
      ? { col, index: local[col]?.findIndex((it) => getId(it) === id) ?? 0 }
      : null;
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const from = findCol(String(active.id));
    const to = findCol(String(over.id));
    if (!from || !to || from === to) return;
    setLocal((prev) => {
      const fromList = [...(prev[from] ?? [])];
      const toList = [...(prev[to] ?? [])];
      const idx = fromList.findIndex((it) => getId(it) === String(active.id));
      const [moved] = fromList.splice(idx, 1);
      if (!moved) return prev;
      const overIdx = toList.findIndex((it) => getId(it) === String(over.id));
      toList.splice(overIdx >= 0 ? overIdx : toList.length, 0, moved);
      return { ...prev, [from]: fromList, [to]: toList };
    });
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const id = String(active.id);
    setActiveId(null);
    if (!over || !origin.current) {
      setLocal(items);
      return;
    }
    const to = findCol(String(over.id));
    if (!to) return;
    let next = local;
    const list = [...(local[to] ?? [])];
    const oldIndex = list.findIndex((it) => getId(it) === id);
    const overIndex = list.findIndex((it) => getId(it) === String(over.id));
    if (oldIndex >= 0 && overIndex >= 0 && oldIndex !== overIndex) {
      const [m] = list.splice(oldIndex, 1);
      if (m) list.splice(overIndex, 0, m);
      next = { ...local, [to]: list };
      setLocal(next);
    }
    const index = (next[to] ?? []).findIndex((it) => getId(it) === id);
    if (origin.current.col !== to || origin.current.index !== index) {
      const saved = onMove({ itemId: id, from: origin.current.col, to, index }, next);
      if (saved instanceof Promise) void saved.catch(() => setLocal(latest.current));
    }
    origin.current = null;
  };

  const dropAnimation: DropAnimation = {
    duration: reduced ? 150 : 280,
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
    keyframes: ({ transform }) => [
      {
        transform:
          CSS.Transform.toString(transform.initial) +
          ` rotate(${reduced ? 0 : DRAG_TILT}deg) scale(${reduced ? 1 : DRAG_SCALE})`,
      },
      { transform: CSS.Transform.toString(transform.final) + ' rotate(0deg) scale(1)' },
    ],
  };

  const active = activeId ? itemById.get(activeId) : undefined;

  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setActiveId(null);
        setLocal(items);
      }}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: t('kanban.instructions') },
      }}
    >
      <div
        role="group"
        aria-label={label}
        className={cn(
          'scrollbar-none -mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-4 md:mx-0 md:px-0',
          className,
        )}
      >
        {columns.map((col) => (
          <KanbanColumn
            key={col.id}
            col={col}
            items={local[col.id] ?? []}
            getId={getId}
            renderCard={renderCard}
            onQuickAdd={onQuickAdd}
            onOpen={onOpen}
            addLabel={t('kanban.addTo', { column: col.title })}
          />
        ))}
      </div>
      {mounted &&
        createPortal(
          <DragOverlay dropAnimation={dropAnimation}>
            {active ? (
              <m.div
                initial={{ rotate: 0, scale: 1 }}
                animate={{ rotate: reduced ? 0 : DRAG_TILT, scale: reduced ? 1 : DRAG_SCALE }}
                transition={{ type: 'spring', stiffness: 500, damping: 38 }}
                className="cursor-grabbing rounded-card shadow-lift"
              >
                {renderCard(active, { overlay: true })}
              </m.div>
            ) : null}
          </DragOverlay>,
          document.body,
        )}
    </DndContext>
  );
}

function KanbanColumn<T>({
  col,
  items,
  getId,
  renderCard,
  onQuickAdd,
  onOpen,
  addLabel,
}: {
  col: KanbanColumnDef;
  items: T[];
  getId: (i: T) => string;
  renderCard: KanbanProps<T>['renderCard'];
  onQuickAdd: ((c: string) => void) | undefined;
  onOpen: ((i: T) => void) | undefined;
  addLabel: string;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: col.id });
  const ids = items.map(getId);
  return (
    <section
      aria-label={col.title}
      className={cn(
        'flex w-[min(300px,82vw)] shrink-0 snap-start flex-col rounded-sheet bg-surface-2/70 transition-colors duration-200 md:w-auto md:min-w-[236px] md:max-w-[320px] md:flex-1',
        isOver && 'bg-accent-soft',
      )}
    >
      <header className="flex items-center gap-2 px-3 pb-2 pt-3">
        {col.tint && (
          <span aria-hidden="true" className={cn('size-2 rounded-full', tintDot[col.tint])} />
        )}
        <h3 className="text-callout font-semibold">{col.title}</h3>
        <CountBadge count={items.length} />
        {onQuickAdd && (
          <IconButton
            size="sm"
            label={addLabel}
            icon={<Plus />}
            className="ml-auto size-7"
            onClick={() => onQuickAdd(col.id)}
          />
        )}
      </header>
      <SortableContext id={col.id} items={ids} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
          {items.map((it) => (
            <SortableCard
              key={getId(it)}
              id={getId(it)}
              onOpen={onOpen ? () => onOpen(it) : undefined}
            >
              {renderCard(it, { overlay: false })}
            </SortableCard>
          ))}
          {items.length === 0 && col.emptyHint && (
            <li className="grid flex-1 place-items-center rounded-card border border-dashed border-border-strong px-4 py-6 text-center text-callout text-text-2">
              {col.emptyHint}
            </li>
          )}
        </ul>
      </SortableContext>
    </section>
  );
}

function SortableCard({
  id,
  children,
  onOpen,
}: {
  id: string;
  children: ReactNode;
  onOpen: (() => void) | undefined;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    transition: { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn('list-none', isDragging && 'opacity-30')}
    >
      <div
        className="touch-manipulation rounded-card outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        {...attributes}
        {...listeners}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && onOpen) {
            e.preventDefault();
            onOpen();
            return;
          }
          listeners?.onKeyDown?.(e);
        }}
        onClick={onOpen}
      >
        {children}
      </div>
    </li>
  );
}
