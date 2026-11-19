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

/** Row placeholder: avatar + two lines + trailing meta, matching list and table rows. */
export function SkeletonRow({ className }: { className?: string | undefined }) {
  return (
    <span aria-hidden="true" className={cn('flex items-center gap-3 py-2.5', className)}>
      <Skeleton className="size-9" rounded="full" />
      <span className="flex flex-1 flex-col gap-1.5">
        <Skeleton className="h-3 w-40" rounded="xs" />
        <Skeleton className="h-2.5 w-24" rounded="xs" />
      </span>
      <Skeleton className="h-5 w-16" rounded="full" />
    </span>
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
