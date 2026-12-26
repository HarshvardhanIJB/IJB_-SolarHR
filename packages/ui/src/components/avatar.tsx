'use client';

import { Avatar as A } from 'radix-ui';
import { cn } from '../lib/cn';
import { initials, tintFor } from '../lib/format';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

const sizes: Record<AvatarSize, string> = {
  xs: 'size-5 text-[11px]',
  sm: 'size-7 text-[11px]',
  md: 'size-9 text-callout',
  lg: 'size-12 text-headline',
  xl: 'size-20 text-title-2',
};

const tints = {
  1: 'bg-tint-1-wash text-tint-1-ink',
  2: 'bg-tint-2-wash text-tint-2-ink',
  3: 'bg-tint-3-wash text-tint-3-ink',
  4: 'bg-tint-4-wash text-tint-4-ink',
  5: 'bg-tint-5-wash text-tint-5-ink',
  6: 'bg-tint-6-wash text-tint-6-ink',
  7: 'bg-tint-7-wash text-tint-7-ink',
  8: 'bg-tint-8-wash text-tint-8-ink',
} as const;

export interface AvatarProps {
  name: string;
  src?: string | undefined;
  size?: AvatarSize;
  className?: string | undefined;
  /** Presence dot. */
  status?: 'in' | 'away' | 'off' | undefined;
  /** Decorative when the name is printed next to it. */
  decorative?: boolean;
}

/** Avatar: photo, or initials on a tint derived from the name. */
export function Avatar({
  name,
  src,
  size = 'md',
  className,
  status,
  decorative = false,
}: AvatarProps) {
  const tint = tintFor(name);
  return (
    <span className={cn('relative inline-flex shrink-0', className)}>
      <A.Root
        className={cn(
          'inline-flex select-none items-center justify-center overflow-hidden rounded-full font-semibold',
          sizes[size],
          tints[tint],
        )}
        aria-hidden={decorative || undefined}
        role={decorative ? undefined : 'img'}
        aria-label={decorative ? undefined : name}
      >
        {src && <A.Image src={src} alt="" className="size-full object-cover" />}
        <A.Fallback delayMs={src ? 300 : 0} className="leading-none">
          {initials(name)}
        </A.Fallback>
      </A.Root>
      {status && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute bottom-0 right-0 size-[28%] min-h-2 min-w-2 rounded-full ring-2 ring-surface',
            status === 'in' && 'bg-positive',
            status === 'away' && 'bg-warning',
            status === 'off' && 'bg-text-3',
          )}
        />
      )}
    </span>
  );
}

export interface AvatarStackProps {
  people: { name: string; src?: string }[];
  max?: number;
  size?: AvatarSize;
  className?: string | undefined;
  /** Accessible summary, e.g. "Riya, Kabir and 4 others". */
  label: string;
}

export function AvatarStack({ people, max = 4, size = 'sm', className, label }: AvatarStackProps) {
  const shown = people.slice(0, max);
  const rest = people.length - shown.length;
  return (
    <span role="img" aria-label={label} className={cn('inline-flex items-center', className)}>
      {shown.map((p, i) => (
        <span key={p.name + i} className={cn('rounded-full ring-2 ring-surface', i > 0 && '-ml-2')}>
          <Avatar name={p.name} src={p.src} size={size} decorative />
        </span>
      ))}
      {rest > 0 && (
        <span
          aria-hidden="true"
          className={cn(
            '-ml-2 inline-flex items-center justify-center rounded-full bg-surface-2 font-medium text-text-2 ring-2 ring-surface num',
            sizes[size],
          )}
        >
          +{rest}
        </span>
      )}
    </span>
  );
}
