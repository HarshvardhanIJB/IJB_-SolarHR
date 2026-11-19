import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../lib/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Interactive cards lift slightly on hover and press. */
  interactive?: boolean;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  as?: 'div' | 'section' | 'article' | 'li';
}

const pads = { none: '', sm: 'p-3', md: 'p-5', lg: 'p-6' };

/** Card: surface + hairline + soft shadow (depth level 1). */
export function Card({ interactive, padding = 'md', className, as = 'div', ...rest }: CardProps) {
  const Comp = as as 'div';
  return (
    <Comp
      className={cn(
        'rounded-card border border-border bg-surface text-text shadow-card',
        pads[padding],
        interactive &&
          'cursor-pointer transition-[transform,box-shadow] duration-200 ease-smooth hover:shadow-popover active:scale-[0.99]',
        className,
      )}
      {...rest}
    />
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn('mb-4 flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h3 className="text-headline">{title}</h3>
        {subtitle && <p className="mt-0.5 text-callout text-text-2">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** Label / value list used on records and summaries. */
export function DescriptionList({
  items,
  className,
  columns = 1,
}: {
  items: { label: ReactNode; value: ReactNode }[];
  className?: string | undefined;
  columns?: 1 | 2;
}) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3', columns === 2 && 'sm:grid-cols-2', className)}>
      {items.map((it, i) => (
        <div key={i} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-callout text-text-2">{it.label}</dt>
          <dd className="min-w-0 text-body text-text">{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Section heading inside a page. */
export function SectionHeader({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn('mb-3 flex items-end justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 className="text-title-2">{title}</h2>
        {description && <p className="mt-1 text-body text-text-2">{description}</p>}
      </div>
      {action}
    </div>
  );
}
