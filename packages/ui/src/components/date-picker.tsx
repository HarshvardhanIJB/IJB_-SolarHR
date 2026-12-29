'use client';

import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import {
  addDays,
  addMonths,
  clampDate,
  compareISO,
  fromISO,
  isBetween,
  isSameMonth,
  monthGrid,
  monthLabel,
  parseDayFirst,
  startOfWeek,
  weekdayLabels,
  yearRange,
  type ISODate,
} from '../lib/dates';
import { formatDate, formatMonth, formatMonthName } from '../lib/format';
import { usePickerToday } from '../lib/today';
import { TypedEntry, type Taken } from '../lib/typed-entry';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';
import { controlClass, useField } from './field';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { YearList } from './year-list';

export interface DateRange {
  from: ISODate;
  to: ISODate;
}

interface MonthGridProps {
  month: ISODate;
  focused: ISODate;
  onFocusChange: (d: ISODate) => void;
  onPick: (d: ISODate) => void;
  isSelected: (d: ISODate) => boolean;
  isInRange?: (d: ISODate) => boolean;
  isRangeEdge?: (d: ISODate) => 'start' | 'end' | 'both' | null;
  isDisabled?: (d: ISODate) => boolean;
  onHover?: (d: ISODate | null) => void;
  today: ISODate;
  weekStartsOn?: number;
  autoFocus?: boolean;
}

/** Keyboard: arrows move a day/week, PageUp/PageDown a month, Home/End to week edges, Enter picks. */
function MonthGrid({
  month,
  focused,
  onFocusChange,
  onPick,
  isSelected,
  isInRange,
  isRangeEdge,
  isDisabled,
  onHover,
  today,
  weekStartsOn = 1,
  autoFocus,
}: MonthGridProps) {
  const locale = useLocale();
  const days = useMemo(() => monthGrid(month, weekStartsOn), [month, weekStartsOn]);
  const labels = useMemo(
    () => weekdayLabels(locale, weekStartsOn, 'narrow'),
    [locale, weekStartsOn],
  );
  const ref = useRef<HTMLDivElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (!moved.current && !autoFocus) return;
    moved.current = false;
    ref.current?.querySelector<HTMLButtonElement>(`[data-date="${focused}"]`)?.focus();
  }, [focused, autoFocus]);

  const onKeyDown = (e: KeyboardEvent) => {
    const map: Record<string, () => ISODate> = {
      ArrowLeft: () => addDays(focused, -1),
      ArrowRight: () => addDays(focused, 1),
      ArrowUp: () => addDays(focused, -7),
      ArrowDown: () => addDays(focused, 7),
      PageUp: () => addMonths(focused, e.shiftKey ? -12 : -1),
      PageDown: () => addMonths(focused, e.shiftKey ? 12 : 1),
      Home: () => startOfWeek(focused, weekStartsOn),
      End: () => addDays(startOfWeek(focused, weekStartsOn), 6),
    };
    const fn = map[e.key];
    if (fn) {
      e.preventDefault();
      moved.current = true;
      onFocusChange(fn());
    }
  };

  return (
    <div
      ref={ref}
      role="grid"
      aria-label={monthLabel(month, locale)}
      onKeyDown={onKeyDown}
      className="w-[252px]"
    >
      <div role="row" className="grid grid-cols-7">
        {labels.map((l, i) => (
          <span
            key={i}
            role="columnheader"
            className="grid h-8 place-items-center text-caption text-text-2"
          >
            {l}
          </span>
        ))}
      </div>
      {Array.from({ length: 6 }, (_, w) => (
        <div role="row" key={w} className="grid grid-cols-7">
          {days.slice(w * 7, w * 7 + 7).map((d) => {
            const outside = !isSameMonth(d, month);
            const selected = isSelected(d);
            const inRange = isInRange?.(d) ?? false;
            const edge = isRangeEdge?.(d) ?? null;
            const disabled = isDisabled?.(d) ?? false;
            return (
              <div
                role="gridcell"
                key={d}
                aria-selected={selected || undefined}
                className={cn(
                  'relative grid h-9 place-items-center',
                  inRange && 'bg-accent-soft',
                  edge === 'start' && 'rounded-l-full',
                  edge === 'end' && 'rounded-r-full',
                  edge === 'both' && 'rounded-full',
                )}
              >
                <button
                  type="button"
                  data-date={d}
                  tabIndex={d === focused ? 0 : -1}
                  disabled={disabled}
                  onClick={() => onPick(d)}
                  onMouseEnter={() => onHover?.(d)}
                  // A day of the month before or after is picked, not followed: pressing on it focuses it, and
                  // moving the calendar to its month then would replace the button before the click lands, so
                  // the click would pick nothing and the calendar would only turn the page. (Arrow keys reach
                  // such a day through `focused`, not through this.)
                  onFocus={() => d !== focused && !outside && onFocusChange(d)}
                  aria-label={formatDate(d, locale, 'long')}
                  aria-current={d === today ? 'date' : undefined}
                  className={cn(
                    'num grid size-9 place-items-center rounded-full text-body transition-[background-color,transform] duration-150 active:scale-90',
                    outside ? 'text-text-2' : 'text-text',
                    !selected && 'hover:bg-hover',
                    d === today && !selected && 'font-semibold text-accent',
                    selected && 'bg-accent-fill font-semibold text-on-accent',
                    disabled && 'pointer-events-none opacity-30',
                  )}
                >
                  {fromISO(d).getDate()}
                </button>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const headerButton =
  'rounded-control px-1.5 outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft';

function MonthNav({
  month,
  onMonth,
  both = false,
  onChooseMonth,
  onChooseYear,
}: {
  month: ISODate;
  onMonth: (m: ISODate) => void;
  both?: boolean;
  /** With these two, the month and the year of the heading open their lists. */
  onChooseMonth?: () => void;
  onChooseYear?: () => void;
}) {
  const locale = useLocale();
  const t = useUiT();
  return (
    <div className="mb-1 flex items-center justify-between">
      <IconButton
        size="sm"
        label={t('previousMonth')}
        icon={<ChevronLeft />}
        onClick={() => onMonth(addMonths(month, -1))}
        tooltip={false}
      />
      <div className="flex flex-1 justify-around text-headline" aria-live="polite">
        {onChooseMonth && onChooseYear ? (
          <span className="flex gap-1">
            <button
              type="button"
              className={headerButton}
              aria-label={t('chooseMonth', {
                month: formatMonthName(Number(month.slice(5, 7)), locale, true),
              })}
              onClick={onChooseMonth}
            >
              {formatMonthName(Number(month.slice(5, 7)), locale, true)}
            </button>
            <button
              type="button"
              className={cn(headerButton, 'num')}
              aria-label={t('chooseYear', { year: month.slice(0, 4) })}
              onClick={onChooseYear}
            >
              {month.slice(0, 4)}
            </button>
          </span>
        ) : (
          <span>{monthLabel(month, locale)}</span>
        )}
        {both && (
          <span className="hidden sm:inline">{monthLabel(addMonths(month, 1), locale)}</span>
        )}
      </div>
      <IconButton
        size="sm"
        label={t('nextMonth')}
        icon={<ChevronRight />}
        onClick={() => onMonth(addMonths(month, 1))}
        tooltip={false}
      />
    </div>
  );
}

/** The twelve months of the shown year; the arrows of its heading move a year. */
function MonthList({
  month,
  isDisabled,
  onPick,
  onYear,
  onChooseYear,
}: {
  month: ISODate;
  isDisabled: (yearMonth: string) => boolean;
  onPick: (month: number) => void;
  onYear: (by: number) => void;
  onChooseYear: () => void;
}) {
  const locale = useLocale();
  const t = useUiT();
  const year = month.slice(0, 4);
  const shown = Number(month.slice(5, 7));
  const ref = useRef<HTMLDivElement>(null);
  // Focus starts on the shown month, once.
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
  }, []);
  return (
    <div className="w-[252px]">
      <div className="mb-1 flex items-center justify-between">
        <IconButton
          size="sm"
          label={t('previousYear')}
          icon={<ChevronLeft />}
          onClick={() => onYear(-1)}
          tooltip={false}
        />
        <button
          type="button"
          className={cn(headerButton, 'num text-headline')}
          aria-label={t('chooseYear', { year })}
          aria-live="polite"
          onClick={onChooseYear}
        >
          {year}
        </button>
        <IconButton
          size="sm"
          label={t('nextYear')}
          icon={<ChevronRight />}
          onClick={() => onYear(1)}
          tooltip={false}
        />
      </div>
      <div ref={ref} role="group" aria-label={t('months')} className="grid grid-cols-3 gap-1">
        {Array.from({ length: 12 }, (_, i) => {
          const value = `${year}-${String(i + 1).padStart(2, '0')}`;
          const selected = i + 1 === shown;
          return (
            <button
              key={value}
              type="button"
              data-month={value}
              disabled={isDisabled(value)}
              aria-pressed={selected}
              aria-label={formatMonth(value, locale, true)}
              onClick={() => onPick(i + 1)}
              className={cn(
                'grid h-10 place-items-center rounded-control text-body outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
                selected
                  ? 'bg-accent-fill font-semibold text-on-accent'
                  : 'text-text hover:bg-hover',
                isDisabled(value) && 'pointer-events-none opacity-30',
              )}
            >
              {formatMonthName(i + 1, locale)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------------------- DatePicker */
export interface DatePickerProps {
  value: ISODate | null;
  onValueChange: (d: ISODate | null) => void;
  placeholder?: string;
  min?: ISODate;
  max?: ISODate;
  disabled?: boolean;
  className?: string | undefined;
  'aria-label'?: string;
  /** Fixed "today" (for showcases/tests). */
  today?: ISODate;
  /** The month the picker opens on while nothing is chosen (a date of birth: decades back). */
  openOn?: ISODate;
  /**
   * False where a value is always needed (the screen ignores an empty one, or fills it back in):
   * no "Clear" button, so nothing on screen offers what would not happen.
   */
  clearable?: boolean;
}

/**
 * A date, written day first. The month and year of the calendar's heading open a month grid and a
 * year list, so a date decades away takes a few taps. It can also be typed day first: in the box at
 * the top of the calendar, or by starting to type on the closed field.
 */
export function DatePicker({
  value,
  onValueChange,
  placeholder,
  min,
  max,
  disabled,
  className,
  today: todayProp,
  openOn,
  clearable = true,
  ...rest
}: DatePickerProps) {
  const locale = useLocale();
  const field = useField();
  const t = useUiT();
  const errorId = useId();
  const [open, setOpen] = useState(false);
  const today = usePickerToday(todayProp);
  const [focused, setFocused] = useState<ISODate>(value ?? today);
  const [view, setView] = useState<'days' | 'months' | 'years'>('days');
  /** Where choosing a year goes back to. */
  const [yearsFrom, setYearsFrom] = useState<'days' | 'months'>('days');
  const [text, setText] = useState('');
  // The latest typed text and whether it was warned about: set at once, never behind a render.
  const [entry] = useState(() => new TypedEntry());
  const [problem, setProblem] = useState<'unread' | 'outside' | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const openedByTyping = useRef(false);
  const wantDay = useRef(false);
  const month = focused.slice(0, 8) + '01';
  const isOutside = (d: ISODate) => (min ? d < min : false) || (max ? d > max : false);

  const start = (typed = '') => {
    setFocused(clampDate(value ?? openOn ?? today, min, max));
    setView('days');
    setText(typed);
    entry.set(typed);
    setProblem(null);
    setOpen(true);
  };

  const focusDay = () =>
    content.current?.querySelector<HTMLButtonElement>('[data-date][tabindex="0"]')?.focus();

  // Back from a month or year list: focus returns to the calendar's day.
  useEffect(() => {
    if (view !== 'days' || !wantDay.current) return;
    wantDay.current = false;
    focusDay();
  }, [view, focused]);

  /** Shows the month of a date as it is typed; it is taken on Enter or on leaving the box. */
  const type = (next: string) => {
    setText(next);
    entry.set(next);
    setProblem(null);
    const day = parseDayFirst(next);
    if (!day || isOutside(day)) return;
    setFocused(day);
    setView('days');
  };

  const limits = { today, min, max };

  /** Shows what taking the typed text came to: why it was refused, or the day it was. */
  const show = (taken: Taken): Taken['kind'] => {
    if (taken.kind === 'refused') setProblem(taken.problem);
    else if (taken.kind === 'taken') {
      setFocused(taken.day);
      if (taken.day !== value) onValueChange(taken.day);
    }
    return taken.kind;
  };

  /**
   * Takes what was typed. Text that cannot be taken stays in the box with what is expected, so it
   * can be corrected; an empty box changes nothing and complains about nothing.
   */
  const take = () => show(entry.take(limits));

  const go = (next: ISODate, to: 'days' | 'months') => {
    setFocused(clampDate(next, min, max));
    wantDay.current = to === 'days';
    setView(to);
  };
  const monthsFrom = (years: number, months: number) => addMonths(focused, years * 12 + months);
  const shownYear = Number(focused.slice(0, 4));
  const years = yearRange(shownYear, today, min, max);

  return (
    // Modal, so that the year list scrolls also when the field sits in a dialog or a sheet.
    <Popover modal open={open} onOpenChange={(next) => (next ? start() : setOpen(false))}>
      <PopoverTrigger asChild disabled={disabled ?? field?.disabled}>
        <button
          type="button"
          id={field?.id}
          aria-label={rest['aria-label']}
          aria-describedby={field?.describedBy}
          aria-haspopup="dialog"
          data-invalid={field?.invalid ?? false}
          onKeyDown={(e) => {
            // Typing on the closed field opens it with what was typed.
            if (!/^\d$/.test(e.key) || e.metaKey || e.ctrlKey || e.altKey) return;
            e.preventDefault();
            openedByTyping.current = true;
            start(e.key);
          }}
          className={cn(
            controlClass,
            'cursor-default justify-between gap-2 text-left outline-none focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent-soft',
            className,
          )}
        >
          {/* data-date-value: the chosen day, so a test can check the words against it. */}
          <span
            data-date-value={value ?? undefined}
            className={cn('num truncate', !value && 'text-text-2')}
          >
            {value ? formatDate(value, locale) : (placeholder ?? t('pickDate'))}
          </span>
          <CalendarDays aria-hidden="true" className="size-4 text-text-2" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        className="w-auto p-3"
        aria-label={t('pickDate')}
        // The chosen day takes the focus (the typing box when typing opened it), not the first button.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          const box = input.current;
          if (openedByTyping.current && box) {
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
          } else focusDay();
          openedByTyping.current = false;
        }}
        // A click outside takes what was typed; the first one over unreadable text only says why.
        onInteractOutside={(e) => {
          const left = entry.leave(limits);
          if (left.taken) show(left.taken);
          if (!left.close) e.preventDefault();
        }}
        onEscapeKeyDown={(e) => {
          if (view === 'days') return;
          e.preventDefault();
          wantDay.current = true;
          setView('days');
        }}
      >
        <input
          ref={input}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          onChange={(e) => type(e.target.value)}
          onBlur={take}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (take() !== 'refused') setOpen(false);
          }}
          aria-label={t('typeDate')}
          aria-invalid={problem !== null}
          aria-describedby={problem ? errorId : undefined}
          placeholder={t('typeDateHint')}
          className={cn(controlClass, 'num mb-2 w-[252px] outline-none')}
        />
        {problem && (
          <p id={errorId} role="alert" className="mb-2 w-[252px] text-callout text-negative-ink">
            {t(problem === 'unread' ? 'dateNotRead' : 'dateNotAllowed')}
          </p>
        )}
        {view === 'days' && (
          <>
            <MonthNav
              month={month}
              // The day that takes the focus is always one that can be chosen.
              onMonth={(m) => setFocused(clampDate(m, min, max))}
              onChooseMonth={() => setView('months')}
              onChooseYear={() => {
                setYearsFrom('days');
                setView('years');
              }}
            />
            <MonthGrid
              month={month}
              focused={focused}
              onFocusChange={(d) => setFocused(clampDate(d, min, max))}
              today={today}
              isSelected={(d) => d === value}
              isDisabled={isOutside}
              onPick={(d) => {
                onValueChange(d);
                setOpen(false);
              }}
            />
          </>
        )}
        {view === 'months' && (
          <MonthList
            month={month}
            isDisabled={(m) =>
              (min ? m < min.slice(0, 7) : false) || (max ? m > max.slice(0, 7) : false)
            }
            onPick={(m) => go(monthsFrom(0, m - Number(focused.slice(5, 7))), 'days')}
            onYear={(by) => setFocused(clampDate(monthsFrom(by, 0), min, max))}
            onChooseYear={() => {
              setYearsFrom('months');
              setView('years');
            }}
          />
        )}
        {view === 'years' && (
          <div className="flex w-[252px] flex-col gap-1">
            <button
              type="button"
              className={cn(headerButton, 'self-center text-headline')}
              aria-label={t('backToDays', { month: monthLabel(month, locale) })}
              onClick={() => go(focused, 'days')}
            >
              {monthLabel(month, locale)}
            </button>
            <YearList
              year={shownYear}
              from={years.from}
              to={years.to}
              onPick={(y) => go(monthsFrom(y - shownYear, 0), yearsFrom)}
            />
          </div>
        )}
        <div className="mt-2 flex justify-between border-t border-border pt-2">
          <button
            type="button"
            className="rounded-control px-2 py-1 text-callout text-accent-ink hover:bg-hover disabled:opacity-40"
            disabled={isOutside(today)}
            onClick={() => {
              onValueChange(today);
              setOpen(false);
            }}
          >
            {t('today')}
          </button>
          {clearable && value && (
            <button
              type="button"
              className="rounded-control px-2 py-1 text-callout text-text-2 hover:bg-hover"
              onClick={() => {
                onValueChange(null);
                setOpen(false);
              }}
            >
              {t('clear')}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ---------------------------------------------------------------------------- DateRangePicker */
export interface DateRangePreset {
  label: string;
  range: DateRange;
}

export interface DateRangePickerProps {
  value: DateRange | null;
  onValueChange: (r: DateRange | null) => void;
  presets?: DateRangePreset[];
  placeholder?: string;
  disabled?: boolean;
  className?: string | undefined;
  'aria-label'?: string;
  today?: ISODate;
}

export function DateRangePicker({
  value,
  onValueChange,
  presets,
  placeholder,
  disabled,
  className,
  today: todayProp,
  ...rest
}: DateRangePickerProps) {
  const locale = useLocale();
  const field = useField();
  const t = useUiT();
  const today = usePickerToday(todayProp);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<ISODate | null>(null);
  const [hover, setHover] = useState<ISODate | null>(null);
  const [focused, setFocused] = useState<ISODate>(value?.from ?? today);
  const [month, setMonth] = useState<ISODate>((value?.from ?? today).slice(0, 8) + '01');

  useEffect(() => {
    if (!open) return;
    setAnchor(null);
    setFocused(value?.from ?? today);
    setMonth((value?.from ?? today).slice(0, 8) + '01');
  }, [open, value, today]);

  const focus = (d: ISODate) => {
    setFocused(d);
    if (!isSameMonth(d, month) && !isSameMonth(d, addMonths(month, 1)))
      setMonth(d.slice(0, 8) + '01');
  };

  const pick = (d: ISODate) => {
    if (!anchor) {
      setAnchor(d);
      return;
    }
    const [from, to] = compareISO(anchor, d) <= 0 ? [anchor, d] : [d, anchor];
    onValueChange({ from, to });
    setAnchor(null);
    setOpen(false);
  };

  const live: DateRange | null = anchor ? { from: anchor, to: hover ?? anchor } : value;
  const sel = (d: ISODate) => !!live && (d === live.from || d === live.to);
  const inRange = (d: ISODate) => !!live && isBetween(d, live.from, live.to);
  const edge = (d: ISODate): 'start' | 'end' | 'both' | null => {
    if (!live) return null;
    const [lo, hi] =
      compareISO(live.from, live.to) <= 0 ? [live.from, live.to] : [live.to, live.from];
    if (d === lo && d === hi) return 'both';
    if (d === lo) return 'start';
    if (d === hi) return 'end';
    return null;
  };

  const label = value
    ? `${formatDate(value.from, locale, value.from.slice(0, 4) === value.to.slice(0, 4) ? 'short' : 'medium')} – ${formatDate(value.to, locale)}`
    : (placeholder ?? t('pickRange'));

  const grid = (m: ISODate) => (
    <MonthGrid
      month={m}
      focused={focused}
      onFocusChange={focus}
      onPick={pick}
      isSelected={sel}
      isInRange={inRange}
      isRangeEdge={edge}
      onHover={setHover}
      today={today}
      autoFocus={open && isSameMonth(focused, m)}
    />
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled ?? field?.disabled}>
        <button
          type="button"
          id={field?.id}
          aria-label={rest['aria-label']}
          aria-describedby={field?.describedBy}
          aria-haspopup="dialog"
          className={cn(
            controlClass,
            'cursor-default justify-between gap-2 text-left outline-none focus-visible:border-accent focus-visible:ring-3 focus-visible:ring-accent-soft',
            className,
          )}
        >
          <span className={cn('num truncate', !value && 'text-text-2')}>{label}</span>
          <CalendarDays aria-hidden="true" className="size-4 text-text-2" />
        </button>
      </PopoverTrigger>
      <PopoverContent className="flex w-auto gap-3 p-3" aria-label={t('pickRange')}>
        {presets && presets.length > 0 && (
          <div className="hidden w-36 flex-col gap-0.5 border-r border-border pr-3 sm:flex">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                className="rounded-control px-2 py-1.5 text-left text-callout hover:bg-hover"
                onClick={() => {
                  onValueChange(p.range);
                  setOpen(false);
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        <div onMouseLeave={() => setHover(null)}>
          <MonthNav month={month} onMonth={setMonth} both />
          <div className="flex gap-4">
            {grid(month)}
            <div className="hidden sm:block">{grid(addMonths(month, 1))}</div>
          </div>
          <p className="mt-2 text-callout text-text-2" aria-live="polite">
            {anchor ? t('pickEndDate') : t('pickStartDate')}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
