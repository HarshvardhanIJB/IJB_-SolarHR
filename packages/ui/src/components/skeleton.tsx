import { cn } from '../lib/cn';

/** Shape-matched placeholder with a slow shimmer. Use instead of spinners. */
export function Skeleton({
  className,
  rounded = 'control',
}: {
  className?: string | undefined;
  rounded?: 'control' | 'card' | 'full' | 'xs';
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'sh-skeleton block',
        rounded === 'control' && 'rounded-control',
        rounded === 'card' && 'rounded-card',
        rounded === 'full' && 'rounded-full',
        rounded === 'xs' && 'rounded-xs',
        className,
      )}
    />
  );
}

/** Text lines placeholder. Last line is shorter so it reads as a paragraph. */
export function SkeletonText({
  lines = 3,
  className,
}: {
  lines?: number;
  className?: string | undefined;
}) {
  return (
    <span aria-hidden="true" className={cn('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton
          key={i}
          className={cn('h-3', i === lines - 1 ? 'w-3/5' : 'w-full')}
          rounded="xs"
        />
      ))}
    </span>
  );
}

/**
 * Row placeholder. `list` (default): avatar, two lines and trailing meta. `table`: one line at the
 * data table's own row height (40 px, 32 px compact; its phone list is taller), so nothing moves when
 * the rows arrive.
 */
export function SkeletonRow({
  className,
  variant = 'list',
}: {
  className?: string | undefined;
  variant?: 'list' | 'table';
}) {
  if (variant === 'table') {
    return (
      <span
        aria-hidden="true"
        className={cn(
          'flex h-[68px] items-center justify-between gap-6 px-4 md:h-[40px] md:compact:h-[32px]',
          className,
        )}
      >
        <Skeleton className="h-3 w-40" rounded="xs" />
        <Skeleton className="hidden h-3 w-24 md:block" rounded="xs" />
        <Skeleton className="hidden h-3 w-24 lg:block" rounded="xs" />
        <Skeleton className="h-3 w-20" rounded="xs" />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className={cn('flex items-center gap-3 py-2.5', className)}>
      <Skeleton className="size-9" rounded="full" />
      <span className="flex flex-1 flex-col gap-1.5">
        <Skeleton className="h-3 w-40" rounded="xs" />
        <Skeleton className="h-2.5 w-24" rounded="xs" />
      </span>
      <Skeleton className="h-5 w-16" rounded="xs" />
    </span>
  );
}

/** The data table's rows while they load, under a strip where its column heads will be. */
export function SkeletonTable({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-hidden="true">
      <div className="hidden h-[32px] rounded-t-card border-b border-border bg-surface-2 md:block" />
      {Array.from({ length: rows }, (_, i) => (
        <SkeletonRow key={i} variant="table" className="border-b border-border last:border-0" />
      ))}
    </div>
  );
}

/** Announces loading to assistive tech while skeletons show. */
export function LoadingRegion({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string | undefined;
}) {
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}
