'use client';

import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import {
  addDays,
  addMonths,
  compareISO,
  fromISO,
  isBetween,
  isSameMonth,
  monthGrid,
  monthLabel,
  startOfWeek,
  toISO,
  weekdayLabels,
  type ISODate,
} from '../lib/dates';
import { formatDate } from '../lib/format';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';
import { controlClass, useField } from './field';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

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
                  onFocus={() => d !== focused && onFocusChange(d)}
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

function MonthNav({
  month,
  onMonth,
  both = false,
}: {
  month: ISODate;
  onMonth: (m: ISODate) => void;
  both?: boolean;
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
        <span>{monthLabel(month, locale)}</span>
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

function todayISO() {
  return toISO(new Date());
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
}

export function DatePicker({
  value,
  onValueChange,
  placeholder,
  min,
  max,
  disabled,
  className,
  today: todayProp,
  ...rest
}: DatePickerProps) {
  const locale = useLocale();
  const field = useField();
  const t = useUiT();
  const [open, setOpen] = useState(false);
  const today = todayProp ?? todayISO();
  const [focused, setFocused] = useState<ISODate>(value ?? today);
  const month = focused.slice(0, 8) + '01';
  useEffect(() => {
    if (open) setFocused(value ?? today);
  }, [open, value, today]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled ?? field?.disabled}>
        <button
          type="button"
          id={field?.id}
          aria-label={rest['aria-label']}
          aria-describedby={field?.describedBy}
          aria-haspopup="dialog"
          data-invalid={field?.invalid ?? false}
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
      <PopoverContent className="w-auto p-3" aria-label={t('pickDate')}>
        <MonthNav month={month} onMonth={(m) => setFocused(m)} />
        <MonthGrid
          month={month}
          focused={focused}
          onFocusChange={setFocused}
          today={today}
          autoFocus={open}
          isSelected={(d) => d === value}
          isDisabled={(d) => (min ? d < min : false) || (max ? d > max : false)}
          onPick={(d) => {
            onValueChange(d);
            setOpen(false);
          }}
        />
        <div className="mt-2 flex justify-between border-t border-border pt-2">
          <button
            type="button"
            className="rounded-control px-2 py-1 text-callout text-accent hover:bg-hover"
            onClick={() => {
              onValueChange(today);
              setOpen(false);
            }}
          >
            {t('today')}
          </button>
          {value && (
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
  const today = todayProp ?? todayISO();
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
