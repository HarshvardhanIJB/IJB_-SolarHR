'use client';

import {
  Avatar,
  GradePill,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  cn,
} from '@solarhr/ui';
import type { ChartNode } from '@solarhr/module-org/chart';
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
import { memo, type KeyboardEvent, type PointerEvent } from 'react';

/** Opens a card's actions menu from the keyboard (the menu trigger opens on Enter). */
export function openCardMenu(root: HTMLElement, selector = '[aria-haspopup="menu"]') {
  const trigger = root.querySelector<HTMLButtonElement>(selector);
  if (!trigger) return;
  trigger.focus({ preventScroll: true });
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

export type DropState = 'none' | 'ok' | 'refused';

export interface SeatActions {
  open: (id: string) => void;
  hire: (id: string) => void;
  move: (id: string) => void;
  confirmLine: (id: string) => void;
  toggle: (id: string) => void;
}

export interface SeatCardProps {
  node: ChartNode;
  department: string;
  managerTitle: string | null;
  childCount: number;
  hiddenSeats: number;
  hiddenVacant: number;
  level: number;
  position: number;
  setSize: number;
  /** Set when the seat has reports: whether they are shown. */
  expanded: boolean | undefined;
  selected: boolean;
  highlighted: boolean;
  /** Holds the tab stop (roving focus). */
  active: boolean;
  dragging: boolean;
  drop: DropState;
  canManage: boolean;
  actions: SeatActions;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, id: string) => void;
  onFocusSeat: (id: string) => void;
  onCardPointerDown?: ((event: PointerEvent<HTMLElement>, id: string) => void) | undefined;
}

/**
 * One seat on the chart. Filled: initials, name, title, grade. Vacant: dashed outline with a quiet
 * pulse and a Hire action. Frozen and planned seats look different (icon, outline); a line nobody
 * has confirmed and a change waiting for approval are named on the card. The card is one tree item:
 * its label announces seat, holder, grade and vacancy; the keys are handled by the chart.
 */
export const SeatCard = memo(function SeatCard(props: SeatCardProps) {
  const {
    node,
    department,
    managerTitle,
    childCount,
    hiddenSeats,
    hiddenVacant,
    level,
    position,
    setSize,
    expanded,
    selected,
    highlighted,
    active,
    dragging,
    drop,
    canManage,
    actions,
    onKeyDown,
    onFocusSeat,
    onCardPointerDown,
  } = props;
  const t = useTranslations('org.chart.seat');
  const vacant = node.vacant;
  const frozen = node.status === 'frozen';
  const planned = node.status === 'planned';
  const empty = node.holderPersonId === null;
  const name = node.holderName ?? (node.holderPersonId ? t('holderHidden') : null);
  const canEditLine = canManage && !node.context;
  // Read after the name: grade, department, line, status (the name itself comes from the card).
  const details = [
    t('aria.grade', { grade: node.gradeCode }),
    department,
    managerTitle ? t('aria.reportsTo', { title: managerTitle }) : t('aria.top'),
    frozen ? t('status.frozen') : planned ? t('status.planned') : null,
    childCount > 0 ? t('aria.reports', { count: childCount }) : null,
    expanded === false ? t('aria.collapsed', { count: hiddenSeats }) : null,
    node.inferred ? t('aria.inferred') : null,
    node.pending ? t('pending') : null,
    node.context ? t('aria.context') : null,
  ]
    .filter(Boolean)
    .join('. ');
  const descId = `seat-desc-${node.id}`;

  return (
    <>
      <div
        role="treeitem"
        tabIndex={active ? 0 : -1}
        data-seat-id={node.id}
        data-vacant={vacant || undefined}
        data-pending={node.pending ? 'true' : undefined}
        data-inferred={node.inferred || undefined}
        data-context={node.context || undefined}
        data-status={node.status}
        aria-describedby={descId}
        aria-level={level}
        aria-posinset={position}
        aria-setsize={setSize}
        aria-selected={selected}
        aria-expanded={expanded}
        onFocus={(e) => {
          if (e.target === e.currentTarget) onFocusSeat(node.id);
        }}
        onKeyDown={(e) => onKeyDown(e, node.id)}
        onClick={() => actions.open(node.id)}
        onPointerDown={onCardPointerDown ? (e) => onCardPointerDown(e, node.id) : undefined}
        className={cn(
          'group relative flex h-[84px] w-[212px] select-none items-center gap-2.5 rounded-card p-3 text-left outline-none transition-[box-shadow,border-color,opacity] ease-smooth',
          'focus-visible:ring-3 focus-visible:ring-accent',
          vacant && 'sh-pulse border-[1.5px] border-dashed border-border-strong bg-surface/60',
          !vacant && !frozen && !planned && 'border border-border bg-surface shadow-card',
          frozen && 'border border-border-strong bg-surface-2 shadow-card',
          planned && 'border-[1.5px] border-dotted border-accent bg-surface shadow-card',
          node.context && 'opacity-60',
          !node.context && 'cursor-pointer hover:shadow-popover',
          selected && 'border-accent ring-3 ring-accent-soft',
          highlighted && 'ring-4 ring-accent',
          dragging && 'opacity-40',
          drop === 'ok' && 'border-accent bg-accent-soft ring-3 ring-accent',
          drop === 'refused' && 'border-negative bg-negative-soft ring-3 ring-negative',
        )}
      >
        {vacant ? (
          <span className="grid size-10 shrink-0 place-items-center rounded-full border border-dashed border-border-strong text-text-3">
            <UserPlus aria-hidden="true" className="size-4" />
          </span>
        ) : frozen || planned || empty ? (
          <span
            className={cn(
              'grid size-10 shrink-0 place-items-center rounded-full',
              planned ? 'bg-accent-soft text-accent-ink' : 'bg-surface-3 text-text-2',
            )}
          >
            {planned ? (
              <CalendarClock aria-hidden="true" className="size-4" />
            ) : (
              <Snowflake aria-hidden="true" className="size-4" />
            )}
          </span>
        ) : (
          <Avatar name={name ?? '?'} size="md" decorative className="[&>span]:size-10" />
        )}
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              'block truncate text-callout font-semibold',
              (vacant || frozen) && 'text-text-2',
            )}
          >
            {vacant ? t('vacant') : (name ?? node.title)}
          </span>
          <span className="block truncate text-caption font-normal text-text-2">{node.title}</span>
          <span
            className={cn(
              'mt-1 flex items-center gap-1',
              vacant && canManage && !node.context && 'pr-12',
            )}
          >
            <GradePill grade={node.gradeCode} />
            {frozen && (
              <span className="inline-flex items-center gap-0.5 text-caption text-text-2">
                <Snowflake aria-hidden="true" className="size-3" />
                {t('status.frozenShort')}
              </span>
            )}
            {planned && (
              <span className="inline-flex items-center gap-0.5 text-caption text-accent-ink">
                <CalendarClock aria-hidden="true" className="size-3" />
                {t('status.plannedShort')}
              </span>
            )}
            {node.pending && (
              <span
                data-testid="pending-chip"
                className="inline-flex items-center gap-0.5 rounded-full bg-warning-soft px-1.5 text-caption text-warning-ink"
              >
                <Hourglass aria-hidden="true" className="size-3" />
                {t('pendingShort')}
              </span>
            )}
            {node.inferred && !node.pending && (
              <span
                title={t('inferredShort')}
                className="inline-flex items-center text-text-2"
                data-testid="inferred-chip"
              >
                <CircleHelp aria-hidden="true" className="size-3.5" />
                <span className="sr-only">{t('inferredShort')}</span>
              </span>
            )}
          </span>
        </span>
        {!node.context && (
          <span
            className="absolute right-1.5 top-1.5"
            data-no-pan
            onClick={(e) => e.stopPropagation()}
          >
            <Menu>
              <MenuTrigger asChild>
                <IconButton
                  size="sm"
                  label={t('menu')}
                  icon={<MoreHorizontal />}
                  tooltip={false}
                  tabIndex={-1}
                  className="size-7 w-7 text-text-2"
                />
              </MenuTrigger>
              <MenuContent>
                <MenuItem onSelect={() => actions.open(node.id)}>{t('actions.open')}</MenuItem>
                {vacant && canManage && (
                  <MenuItem icon={<UserPlus />} onSelect={() => actions.hire(node.id)}>
                    {t('actions.hire')}
                  </MenuItem>
                )}
                {canEditLine && !node.pending && (
                  <MenuItem onSelect={() => actions.move(node.id)}>{t('actions.move')}</MenuItem>
                )}
                {canEditLine && node.inferred && (
                  <MenuItem onSelect={() => actions.confirmLine(node.id)}>
                    {t('actions.confirm')}
                  </MenuItem>
                )}
                {childCount > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuItem onSelect={() => actions.toggle(node.id)}>
                      {expanded === false ? t('actions.expand') : t('actions.collapse')}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          </span>
        )}
        {vacant && canManage && !node.context && (
          <button
            type="button"
            data-no-pan
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              actions.hire(node.id);
            }}
            className="absolute bottom-2 right-2 inline-flex h-6 items-center rounded-full bg-accent-soft px-2.5 text-caption text-accent-ink outline-none transition-transform focus-visible:ring-3 focus-visible:ring-accent-soft active:scale-95"
          >
            {t('hire')}
            <span className="sr-only"> {node.title}</span>
          </button>
        )}
        {childCount > 0 && (
          <button
            type="button"
            data-no-pan
            data-testid="collapse-toggle"
            tabIndex={-1}
            aria-label={
              expanded === false
                ? t('aria.expandReports', { count: hiddenSeats })
                : t('aria.collapseReports')
            }
            onClick={(e) => {
              e.stopPropagation();
              actions.toggle(node.id);
            }}
            className={cn(
              'absolute left-1/2 top-full z-10 mt-1.5 inline-flex h-6 min-w-6 -translate-x-1/2 items-center justify-center gap-0.5 rounded-full border border-border bg-surface px-1.5 text-caption text-text-2 shadow-card outline-none hover:text-text focus-visible:ring-3 focus-visible:ring-accent',
            )}
          >
            {expanded === false ? (
              <>
                <ChevronRight aria-hidden="true" className="size-3.5" />
                <span className="num">{t('hidden', { count: hiddenSeats })}</span>
                {hiddenVacant > 0 && (
                  <span className="num text-accent-ink">
                    {t('hiddenVacant', { count: hiddenVacant })}
                  </span>
                )}
              </>
            ) : (
              <ChevronDown aria-hidden="true" className="size-3.5" />
            )}
          </button>
        )}
      </div>
      <span id={descId} className="sr-only">
        {details}
      </span>
    </>
  );
});
