'use client';

import { useLocale } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cn } from '../lib/cn';
import {
  addDays,
  compareISO,
  fromISO,
  isBetween,
  isSameMonth,
  isWeekend,
  monthGrid,
  startOfWeek,
  weekDays,
  weekdayLabels,
  weekdayName,
  type ISODate,
} from '../lib/dates';
import { formatDate } from '../lib/format';
import { useUiT } from '../i18n/use-ui-t';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface CalendarEvent {
  id: string;
  title: string;
  start: ISODate;
  /** Inclusive end date. */
  end: ISODate;
  /** Minutes from midnight for timed events (week view). */
  startMinute?: number;
  endMinute?: number;
  tint?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** Tentative/pending events render with a dashed edge. */
  tentative?: boolean;
}

export interface CalendarSelection {
  from: ISODate;
  to: ISODate;
  startMinute?: number;
  endMinute?: number;
}

export interface CalendarProps {
  view: 'month' | 'week';
  /** Any date inside the month/week to show. */
  date: ISODate;
  events: CalendarEvent[];
  /** Drag, tap or Enter to create. */
  onCreate?: (sel: CalendarSelection) => void;
  onEventOpen?: (e: CalendarEvent) => void;
  /** Holidays shown as a label on the day. */
  holidays?: Record<ISODate, string>;
  today?: ISODate;
  weekStartsOn?: number;
  /** Week view hours. */
  dayStartHour?: number;
  dayEndHour?: number;
  className?: string | undefined;
  label: string;
}

const tintBlock = [
  'bg-accent-soft border-accent text-text',
  'bg-tint-1/14 border-tint-1 text-text',
  'bg-tint-2/14 border-tint-2 text-text',
  'bg-tint-3/16 border-tint-3 text-text',
  'bg-tint-4/16 border-tint-4 text-text',
  'bg-tint-5/18 border-tint-5 text-text',
  'bg-tint-6/14 border-tint-6 text-text',
  'bg-tint-7/14 border-tint-7 text-text',
  'bg-tint-8/18 border-tint-8 text-text',
];

/** Calendar: month and week, drag to create, keyboard navigable. */
export function Calendar(props: CalendarProps) {
  return props.view === 'month' ? <MonthView {...props} /> : <WeekView {...props} />;
}

/* --------------------------------------------------------------------------------------- Month */
function MonthView({
  date,
  events,
  onCreate,
  onEventOpen,
  holidays,
  today,
  weekStartsOn = 1,
  className,
  label,
}: CalendarProps) {
  const locale = useLocale();
  const t = useUiT();
  const days = useMemo(() => monthGrid(date, weekStartsOn), [date, weekStartsOn]);
  const labels = useMemo(
    () => weekdayLabels(locale, weekStartsOn, 'short'),
    [locale, weekStartsOn],
  );
  const [focused, setFocused] = useState<ISODate>(
    today && isSameMonth(today, date) ? today : date.slice(0, 8) + '01',
  );
  const [drag, setDrag] = useState<{ a: ISODate; b: ISODate } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (!isSameMonth(focused, date)) setFocused(date.slice(0, 8) + '01');
  }, [date, focused]);

  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${focused}"]`)?.focus();
  }, [focused]);

  const eventsByDay = useMemo(() => {
    const m: Record<string, CalendarEvent[]> = {};
    for (const d of days) m[d] = events.filter((e) => isBetween(d, e.start, e.end));
    return m;
  }, [days, events]);

  const onKey = (e: KeyboardEvent) => {
    // The "+N more" list is portalled: its keys reach here through React, not through the DOM.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const map: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (e.key in map) {
      e.preventDefault();
      const next = addDays(focused, map[e.key] ?? 0);
      if (days.includes(next)) {
        moved.current = true;
        setFocused(next);
      }
    } else if (e.key === 'Home' || e.key === 'End') {
      // The ends of the focused week.
      e.preventDefault();
      const at = days.indexOf(focused);
      const next = days[at - (at % 7) + (e.key === 'Home' ? 0 : 6)];
      if (next) {
        moved.current = true;
        setFocused(next);
      }
    } else if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).dataset.day) {
      e.preventDefault();
      // With nothing to create, Enter steps into the day's entries (Tab does so in both cases).
      if (onCreate) onCreate({ from: focused, to: focused });
      else (e.target as HTMLElement).querySelector<HTMLButtonElement>('button')?.focus();
    }
  };

  const dayFromPoint = (ev: PointerEvent): ISODate | null => {
    const el = document
      .elementFromPoint(ev.clientX, ev.clientY)
      ?.closest<HTMLElement>('[data-day]');
    return (el?.dataset.day as ISODate | undefined) ?? null;
  };

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-card border border-border bg-surface shadow-card',
        className,
      )}
    >
      <div
        ref={gridRef}
        role="grid"
        aria-label={label}
        onKeyDown={onKey}
        className="select-none"
        onPointerUp={() => {
          if (drag && onCreate) {
            const [from, to] =
              compareISO(drag.a, drag.b) <= 0 ? [drag.a, drag.b] : [drag.b, drag.a];
            onCreate({ from, to });
          }
          setDrag(null);
        }}
        onPointerLeave={() => setDrag(null)}
      >
        <div role="row" className="grid grid-cols-7 border-b border-border bg-surface-2">
          {labels.map((l) => (
            <div key={l} role="columnheader" className="px-2 py-2 text-caption text-text-2">
              {l}
            </div>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, w) => (
          <div
            key={w}
            role="row"
            className={cn('grid grid-cols-7', w < 5 && 'border-b border-border')}
          >
            {days.slice(w * 7, w * 7 + 7).map((d, j) => {
              const outside = !isSameMonth(d, date);
              const list = eventsByDay[d] ?? [];
              const inDrag = drag ? isBetween(d, drag.a, drag.b) : false;
              const holiday = holidays?.[d];
              return (
                <div
                  key={d}
                  role="gridcell"
                  data-day={d}
                  tabIndex={d === focused ? 0 : -1}
                  aria-selected={inDrag || undefined}
                  onFocus={() => setFocused(d)}
                  onPointerDown={(e) => {
                    if (!onCreate || (e.target as HTMLElement).closest('button')) return;
                    if (!e.currentTarget.contains(e.target as Node)) return;
                    gridRef.current?.setPointerCapture?.(e.pointerId);
                    setDrag({ a: d, b: d });
                  }}
                  onPointerMove={(e) => {
                    if (!drag) return;
                    const hit = dayFromPoint(e);
                    if (hit && hit !== drag.b) setDrag({ ...drag, b: hit });
                  }}
                  className={cn(
                    'relative flex min-h-[96px] min-w-0 flex-col gap-1 border-border p-1.5 outline-none transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent',
                    j !== 6 && 'border-r',
                    (outside || isWeekend(d)) && 'bg-surface-2/50',
                    inDrag && 'bg-accent-soft',
                    onCreate && 'cursor-cell',
                  )}
                >
                  <span className="sr-only">
                    {formatDate(d, locale, 'long')}
                    {holiday ? `, ${holiday}` : ''}
                    {list.length ? `, ${t('calendar.events', { count: list.length })}` : ''}
                  </span>
                  <div aria-hidden="true" className="flex items-center justify-between gap-1">
                    <span
                      className={cn(
                        'num grid size-6 place-items-center rounded-full text-callout',
                        outside ? 'text-text-2' : 'text-text',
                        d === today && 'bg-accent-fill font-semibold text-on-accent',
                      )}
                    >
                      {fromISO(d).getDate()}
                    </span>
                    {holiday && (
                      <span className="truncate text-caption text-text-2">{holiday}</span>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    {list.slice(0, 3).map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        // Roving: only the focused day's entries are tab stops, so the grid stays short to pass.
                        tabIndex={d === focused ? 0 : -1}
                        onClick={() => onEventOpen?.(ev)}
                        className={cn(
                          // Real pixels: the root font is 15px, so `min-h-6` is 22.5px, under WCAG 2.2's 24px target.
                          'min-h-[24px] min-w-[24px] truncate rounded-xs border-l-2 px-1.5 py-0.5 text-left text-caption leading-5',
                          tintBlock[ev.tint ?? 0],
                          ev.tentative && 'border-dashed',
                        )}
                      >
                        {ev.title}
                      </button>
                    ))}
                    {list.length > 3 && (
                      <Popover>
                        <PopoverTrigger asChild>
                          <button
                            type="button"
                            tabIndex={d === focused ? 0 : -1}
                            className="min-h-[24px] min-w-[24px] self-start rounded-xs px-1.5 text-left text-caption text-text-2 hover:bg-hover hover:text-text"
                          >
                            {t('calendar.more', { count: list.length - 3 })}
                          </button>
                        </PopoverTrigger>
                        <PopoverContent
                          aria-label={formatDate(d, locale, 'long')}
                          className="flex max-h-72 w-64 flex-col gap-1 overflow-y-auto overscroll-contain p-2"
                        >
                          {list.map((ev) => (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() => onEventOpen?.(ev)}
                              className={cn(
                                'shrink-0 truncate rounded-xs border-l-2 px-2 py-1 text-left text-callout',
                                tintBlock[ev.tint ?? 0],
                                ev.tentative && 'border-dashed',
                              )}
                            >
                              {ev.title}
                            </button>
                          ))}
                        </PopoverContent>
                      </Popover>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------- Week */
const SNAP = 15;
const ROW_PX = 48; // one hour

function WeekView({
  date,
  events,
  onCreate,
  onEventOpen,
  today,
  weekStartsOn = 1,
  dayStartHour = 8,
  dayEndHour = 20,
  className,
  label,
}: CalendarProps) {
  const locale = useLocale();
  const t = useUiT();
  const days = useMemo(() => weekDays(startOfWeek(date, weekStartsOn)), [date, weekStartsOn]);
  const hours = Array.from({ length: dayEndHour - dayStartHour }, (_, i) => dayStartHour + i);
  const [drag, setDrag] = useState<{ day: ISODate; a: number; b: number } | null>(null);
  const hourFmt = new Intl.DateTimeFormat(locale, { hour: 'numeric' });
  // The one hour slot that is a tab stop; arrows move it across days and hours.
  const [slot, setSlot] = useState({ day: 0, hour: 0 });
  const slotDay = Math.min(slot.day, days.length - 1);
  const slotHour = Math.min(slot.hour, hours.length - 1);

  const createAt = (day: ISODate, hour: number) =>
    onCreate?.({ from: day, to: day, startMinute: hour * 60, endMinute: (hour + 1) * 60 });

  const onSlotKey = (e: KeyboardEvent<HTMLElement>, dayIndex: number, hourIndex: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      createAt(days[dayIndex] as ISODate, hours[hourIndex] as number);
      return;
    }
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      Home: [-days.length, 0],
      End: [days.length, 0],
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    const day = Math.max(0, Math.min(days.length - 1, dayIndex + move[0]));
    const hour = Math.max(0, Math.min(hours.length - 1, hourIndex + move[1]));
    setSlot({ day, hour });
    e.currentTarget
      .closest('[data-week]')
      ?.querySelector<HTMLElement>(`[data-slot="${day}-${hour}"]`)
      ?.focus();
  };

  const minuteAt = (e: PointerEvent<HTMLElement>, el: HTMLElement) => {
    const y = e.clientY - el.getBoundingClientRect().top;
    const m = dayStartHour * 60 + Math.round(((y / ROW_PX) * 60) / SNAP) * SNAP;
    return Math.max(dayStartHour * 60, Math.min(dayEndHour * 60, m));
  };
  const fmtMin = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

  return (
    <div
      className={cn(
        'overflow-hidden rounded-card border border-border bg-surface shadow-card',
        className,
      )}
    >
      <div className="grid grid-cols-[56px_repeat(7,minmax(0,1fr))] border-b border-border bg-surface-2">
        <span />
        {days.map((d) => (
          <div key={d} className="flex flex-col items-center py-2">
            <span className="text-caption text-text-2">{weekdayName(d, locale)}</span>
            <span
              className={cn(
                'num grid size-7 place-items-center rounded-full text-headline',
                d === today && 'bg-accent-fill text-on-accent',
              )}
            >
              {fromISO(d).getDate()}
            </span>
          </div>
        ))}
      </div>
      <div
        role="group"
        aria-label={label}
        data-week
        className="relative grid max-h-[560px] grid-cols-[56px_repeat(7,minmax(0,1fr))] overflow-y-auto select-none"
      >
        <div className="relative">
          {hours.map((h) => (
            <div key={h} style={{ height: ROW_PX }} className="relative pr-2 text-right">
              <span className="num absolute -top-2 right-2 text-caption text-text-2">
                {h === dayStartHour ? '' : hourFmt.format(new Date(2024, 0, 1, h))}
              </span>
            </div>
          ))}
        </div>
        {days.map((d, dayIndex) => {
          const dayEvents = events.filter(
            (e) => e.startMinute !== undefined && isBetween(d, e.start, e.end),
          );
          const sel =
            drag && drag.day === d
              ? { top: Math.min(drag.a, drag.b), bottom: Math.max(drag.a, drag.b) }
              : null;
          return (
            <div
              key={d}
              role="group"
              aria-label={formatDate(d, locale, 'long')}
              className={cn(
                'relative border-l border-border',
                isWeekend(d) && 'bg-surface-2/50',
                onCreate && 'cursor-cell',
              )}
              style={{ height: hours.length * ROW_PX }}
              onPointerDown={(e) => {
                if (!onCreate || (e.target as HTMLElement).closest('button')) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                const m = minuteAt(e, e.currentTarget);
                setDrag({ day: d, a: m, b: m + SNAP * 2 });
              }}
              onPointerMove={(e) => {
                if (!drag || drag.day !== d) return;
                const m = minuteAt(e, e.currentTarget);
                setDrag({ ...drag, b: Math.max(m, drag.a + SNAP) });
              }}
              onPointerUp={() => {
                if (drag && onCreate)
                  onCreate({
                    from: d,
                    to: d,
                    startMinute: Math.min(drag.a, drag.b),
                    endMinute: Math.max(drag.a, drag.b),
                  });
                setDrag(null);
              }}
              // A finger that starts to scroll cancels the pointer: forget the half-made entry.
              onPointerCancel={() => setDrag(null)}
            >
              {hours.map((h) => (
                <div
                  key={h}
                  aria-hidden="true"
                  style={{ top: (h - dayStartHour) * ROW_PX }}
                  className="absolute inset-x-0 border-t border-border"
                />
              ))}
              {onCreate &&
                hours.map((h, hourIndex) => (
                  <div
                    key={`slot-${h}`}
                    role="button"
                    data-slot={`${dayIndex}-${hourIndex}`}
                    tabIndex={dayIndex === slotDay && hourIndex === slotHour ? 0 : -1}
                    aria-label={t('calendar.newAt', {
                      day: formatDate(d, locale, 'long'),
                      time: fmtMin(h * 60),
                    })}
                    onFocus={() => setSlot({ day: dayIndex, hour: hourIndex })}
                    onKeyDown={(e) => onSlotKey(e, dayIndex, hourIndex)}
                    // Pointers are handled by the column (drag); a click with no pointer is assistive tech.
                    onClick={(e) => e.detail === 0 && createAt(d, h)}
                    style={{ top: (h - dayStartHour) * ROW_PX, height: ROW_PX }}
                    className="absolute inset-x-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                  />
                ))}
              {dayEvents.map((ev) => {
                const top = (((ev.startMinute ?? 0) - dayStartHour * 60) / 60) * ROW_PX;
                const height = Math.max(
                  24,
                  (((ev.endMinute ?? 0) - (ev.startMinute ?? 0)) / 60) * ROW_PX - 2,
                );
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => onEventOpen?.(ev)}
                    style={{ top, height }}
                    className={cn(
                      'absolute inset-x-1 min-w-[24px] overflow-hidden rounded-control border-l-[3px] px-2 py-1 text-left text-caption shadow-card',
                      tintBlock[ev.tint ?? 0],
                      ev.tentative && 'border-dashed',
                    )}
                  >
                    <span className="block truncate font-semibold">{ev.title}</span>
                    <span className="num block truncate text-text-2">
                      {fmtMin(ev.startMinute ?? 0)}–{fmtMin(ev.endMinute ?? 0)}
                    </span>
                  </button>
                );
              })}
              {sel && (
                <div
                  aria-hidden="true"
                  style={{
                    top: ((sel.top - dayStartHour * 60) / 60) * ROW_PX,
                    height: ((sel.bottom - sel.top) / 60) * ROW_PX,
                  }}
                  className="absolute inset-x-1 rounded-control border border-accent bg-accent-soft px-2 py-1 text-caption text-accent-ink"
                >
                  <span className="num">
                    {fmtMin(sel.top)}–{fmtMin(sel.bottom)}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <p className="sr-only">{t('calendar.dragHint')}</p>
    </div>
  );
}
