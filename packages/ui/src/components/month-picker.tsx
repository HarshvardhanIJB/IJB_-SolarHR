'use client';

import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocale } from 'next-intl';
import { useEffect, useState } from 'react';
import { cn } from '../lib/cn';
import { yearRange } from '../lib/dates';
import { formatMonth, formatMonthName } from '../lib/format';
import { usePickerToday } from '../lib/today';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';
import { controlClass, useField } from './field';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { YearList } from './year-list';

/** A month as "YYYY-MM". */
export type ISOMonth = string;

export interface MonthPickerProps {
  value: ISOMonth | null;
  onValueChange: (m: ISOMonth | null) => void;
  placeholder?: string;
  min?: ISOMonth;
  max?: ISOMonth;
  disabled?: boolean;
  className?: string | undefined;
  'aria-label'?: string;
  /** Fixed "today" (the organisation's date, "YYYY-MM-DD" or "YYYY-MM"; showcases and tests). */
  today?: string;
  /** False where a month is always needed: no "Clear" button. */
  clearable?: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Month picker: the same button as DatePicker ("Oct 2026", written by the app, not the browser),
 * a year header and the twelve months; the year opens a year list. Values are "YYYY-MM"; nothing
 * is parsed back from the words.
 */
export function MonthPicker({
  value,
  onValueChange,
  placeholder,
  min,
  max,
  disabled,
  className,
  today: todayProp,
  clearable = true,
  ...rest
}: MonthPickerProps) {
  const locale = useLocale();
  const field = useField();
  const t = useUiT();
  const [open, setOpen] = useState(false);
  const thisMonth = usePickerToday(todayProp).slice(0, 7);
  const [year, setYear] = useState(() => Number((value ?? thisMonth).slice(0, 4)));
  const [listing, setListing] = useState(false);
  useEffect(() => {
    if (!open) return;
    setYear(Number((value ?? thisMonth).slice(0, 4)));
    setListing(false);
  }, [open, value, thisMonth]);
  const years = yearRange(
    year,
    `${thisMonth}-01`,
    min ? `${min}-01` : undefined,
    max ? `${max}-01` : undefined,
  );
  const outside = (m: ISOMonth) => (min ? m < min : false) || (max ? m > max : false);

  return (
    // Modal, so that the year list scrolls also when the field sits in a dialog or a sheet.
    <Popover modal open={open} onOpenChange={setOpen}>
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
          {/* data-month-value: the chosen month, so a test can check the words against it. */}
          <span
            data-month-value={value ?? undefined}
            className={cn('num truncate', !value && 'text-text-2')}
          >
            {value ? formatMonth(value, locale) : (placeholder ?? t('pickMonth'))}
          </span>
          <CalendarDays aria-hidden="true" className="size-4 text-text-2" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto p-3"
        aria-label={t('pickMonth')}
        onEscapeKeyDown={(e) => {
          if (!listing) return;
          e.preventDefault();
          setListing(false);
        }}
      >
        <div className="mb-1 flex items-center justify-between">
          <IconButton
            size="sm"
            label={t('previousYear')}
            icon={<ChevronLeft />}
            onClick={() => setYear((y) => y - 1)}
            tooltip={false}
          />
          <span className="flex flex-1 justify-center">
            <button
              type="button"
              className="num rounded-control px-2 text-headline outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft"
              aria-label={t('chooseYear', { year: String(year) })}
              aria-expanded={listing}
              aria-live="polite"
              onClick={() => setListing((l) => !l)}
            >
              {year}
            </button>
          </span>
          <IconButton
            size="sm"
            label={t('nextYear')}
            icon={<ChevronRight />}
            onClick={() => setYear((y) => y + 1)}
            tooltip={false}
          />
        </div>
        {listing ? (
          <YearList
            year={year}
            from={years.from}
            to={years.to}
            onPick={(y) => {
              setYear(y);
              setListing(false);
            }}
          />
        ) : (
          <div role="group" aria-label={String(year)} className="grid w-[240px] grid-cols-3 gap-1">
            {Array.from({ length: 12 }, (_, i) => {
              const month = `${year}-${pad(i + 1)}`;
              const selected = month === value;
              return (
                <button
                  key={month}
                  type="button"
                  data-month={month}
                  disabled={outside(month)}
                  aria-pressed={selected}
                  aria-label={formatMonth(month, locale, true)}
                  aria-current={month === thisMonth ? 'date' : undefined}
                  onClick={() => {
                    onValueChange(month);
                    setOpen(false);
                  }}
                  className={cn(
                    'grid h-10 place-items-center rounded-control text-body outline-none transition-[background-color,transform] duration-150 focus-visible:ring-3 focus-visible:ring-accent-soft active:scale-95',
                    !selected && 'text-text hover:bg-hover',
                    month === thisMonth && !selected && 'font-semibold text-accent',
                    selected && 'bg-accent-fill font-semibold text-on-accent',
                    outside(month) && 'pointer-events-none opacity-30',
                  )}
                >
                  {formatMonthName(i + 1, locale)}
                </button>
              );
            })}
          </div>
        )}
        <div className="mt-2 flex justify-between border-t border-border pt-2">
          <button
            type="button"
            disabled={outside(thisMonth)}
            className="rounded-control px-2 py-1 text-callout text-accent-ink hover:bg-hover disabled:opacity-40"
            onClick={() => {
              onValueChange(thisMonth);
              setOpen(false);
            }}
          >
            {t('thisMonth')}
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
