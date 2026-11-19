import { useId } from 'react';
import { cn } from '../lib/cn';

/**
 * SolarHR mark: a rising sun over a horizon line inside a rounded tile. Original artwork.
 * The solar gradient is allowed here (logo); the wordmark sits beside it, never on it.
 */
export function LogoMark({
  size = 28,
  className,
}: {
  size?: number;
  className?: string | undefined;
}) {
  const id = useId().replace(/:/g, '');
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn('shrink-0', className)}
    >
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--sh-solar-from)" />
          <stop offset="1" stopColor="var(--sh-solar-to)" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8.5" fill={`url(#g${id})`} />
      <path
        d="M8.5 20.5a7.5 7.5 0 0 1 15 0"
        fill="none"
        stroke="#fff"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M6 24h20"
        stroke="#fff"
        strokeOpacity="0.85"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M16 8.2v2.6M9.3 11l1.6 1.6M22.7 11l-1.6 1.6"
        stroke="#fff"
        strokeOpacity="0.9"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Logo({
  className,
  collapsed = false,
  label = 'SolarHR',
}: {
  className?: string | undefined;
  collapsed?: boolean;
  label?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark />
      {!collapsed && <span className="text-headline tracking-tight">{label}</span>}
    </span>
  );
}
