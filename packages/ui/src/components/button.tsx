'use client';

import { Slot } from 'radix-ui';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Tooltip } from './tooltip';
import { Kbd } from './kbd';
import { useUiT } from '../i18n/use-ui-t';

export type ButtonVariant =
  'primary' | 'secondary' | 'ghost' | 'destructive' | 'destructive-quiet' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

const base =
  'relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-medium ' +
  'transition-[transform,background-color,color,opacity] duration-150 ease-snappy ' +
  'active:scale-[0.97] disabled:pointer-events-none disabled:opacity-40 aria-disabled:pointer-events-none aria-disabled:opacity-40 ' +
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus reduced:active:scale-100';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-primary-fill text-on-primary hover:bg-primary-fill-hover',
  secondary: 'border border-border-strong bg-surface text-text hover:bg-surface-2',
  ghost: 'text-text hover:bg-hover active:bg-pressed',
  destructive:
    'bg-negative-fill text-on-negative hover:bg-[color-mix(in_srgb,var(--sh-negative-fill)_88%,var(--sh-text))]',
  // Opens the confirm step (Reject, Cancel request); the filled red is for the confirm itself.
  'destructive-quiet':
    'border border-border-strong bg-surface text-negative-ink hover:bg-surface-2',
  link: 'text-accent-ink underline-offset-4 hover:underline px-0 h-auto active:scale-100',
};

/* Heights come from the register: 28 / 32 / 40 operational, 44 at least on personal screens. */
const sizes: Record<ButtonSize, string> = {
  sm: 'h-(--sh-control-sm) px-[10px] text-callout rounded-control [&_svg]:size-4',
  md: 'h-(--sh-control-md) px-[14px] text-body rounded-control [&_svg]:size-4',
  lg: 'h-(--sh-control-lg) px-5 text-headline rounded-control [&_svg]:size-5',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a quiet in-place activity indicator and blocks clicks; width does not change. */
  loading?: boolean;
  /** Render the child element (e.g. a Link) with button styling. */
  asChild?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
}

/**
 * Button. One `primary` per view; everything else is secondary or ghost.
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    loading = false,
    asChild = false,
    leading,
    trailing,
    className,
    children,
    disabled,
    type,
    onClick,
    ...rest
  },
  ref,
) {
  const classes = cn(base, sizes[size], variants[variant], className);
  if (asChild) {
    return (
      <Slot.Root ref={ref} className={classes} onClick={onClick} {...rest}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      ref={ref}
      type={type ?? 'button'}
      className={classes}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      {...rest}
      // `pointer-events-none` only stops a mouse. Enter and Space still click, so the click is
      // refused here; preventDefault also stops a submit button from sending the form again.
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClick?.(e);
      }}
    >
      <span className={cn('inline-flex items-center gap-2', loading && 'opacity-0')}>
        {leading}
        {children}
        {trailing}
      </span>
      {loading && (
        <>
          <ActivityDots className="absolute inset-0 m-auto" />
          <LoadingText />
        </>
      )}
    </button>
  );
});

/** The words behind the dots. A component of its own, so only a loading button needs translations. */
function LoadingText() {
  const t = useUiT();
  return <span className="sr-only">{t('working')}</span>;
}

/** Three softly pulsing dots: activity inside a control, where a skeleton cannot fit. */
export function ActivityDots({ className }: { className?: string | undefined }) {
  return (
    <span className={cn('flex items-center justify-center gap-1', className)} aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="size-1.5 rounded-full bg-current opacity-30 motion-safe:animate-[sh-dot_900ms_ease-in-out_infinite]"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'leading' | 'trailing' | 'children'> {
  /** Accessible name; also shown as tooltip. Required: icon-only controls must be labelled. */
  label: string;
  icon: ReactNode;
  /** Keyboard shortcut shown in the tooltip, e.g. "mod+k". */
  shortcut?: string;
  tooltip?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, shortcut, tooltip = true, size = 'md', variant = 'ghost', className, ...rest },
  ref,
) {
  const sq =
    size === 'sm'
      ? 'w-(--sh-control-sm) px-0'
      : size === 'lg'
        ? 'w-(--sh-control-lg) px-0'
        : 'w-(--sh-control-md) px-0';
  const btn = (
    <Button
      ref={ref}
      aria-label={label}
      size={size}
      variant={variant}
      className={cn(sq, className)}
      {...rest}
    >
      {icon}
    </Button>
  );
  if (!tooltip) return btn;
  return (
    <Tooltip
      content={
        <span className="inline-flex items-center gap-2">
          {label}
          {/* A key to press means nothing to a finger. */}
          {shortcut && <Kbd combo={shortcut} className="pointer-coarse:hidden" />}
        </span>
      }
    >
      {btn}
    </Tooltip>
  );
});
