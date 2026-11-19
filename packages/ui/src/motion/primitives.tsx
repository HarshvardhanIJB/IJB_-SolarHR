'use client';

import {
  animate,
  AnimatePresence,
  m,
  useMotionValue,
  useMotionValueEvent,
  type HTMLMotionProps,
} from 'motion/react';
import {
  Children,
  ViewTransition,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn';
import { PAGE_RISE, staggerDelay, timings } from './presets';
import { usePreset, useReducedMotionPref } from './provider';

/* ------------------------------------------------------------------------------------------------
 * Page change: cross-fade with 8 px rise (~250 ms) via the View Transitions API.
 * Wrap the content of each page (not the layout) so the shell stays still.
 * ---------------------------------------------------------------------------------------------- */
export function PageTransition({ children }: { children: ReactNode }) {
  return (
    <ViewTransition enter="sh-page" exit="sh-page" default="none">
      {children}
    </ViewTransition>
  );
}

/**
 * Shared element across routes (list → detail). Give the row's avatar/name and the detail header the
 * same `name`; the browser morphs one into the other on navigation.
 */
export function SharedElement({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ViewTransition name={name} share="sh-morph" default="none">
      {children}
    </ViewTransition>
  );
}

/** Build a stable shared-element name from a record kind and id. */
export function sharedName(kind: string, id: string, part: 'avatar' | 'title' = 'avatar'): string {
  return `sh-${kind}-${id}-${part}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/* ------------------------------------------------------------------------------------------------
 * Enter: fade with 8 px rise. Used for in-page reveals (cards, sections) and as the page fallback.
 * ---------------------------------------------------------------------------------------------- */
export function FadeRise({
  children,
  delay = 0,
  className,
  ...rest
}: HTMLMotionProps<'div'> & { delay?: number }) {
  const t = usePreset('gentle');
  return (
    <m.div
      initial={{ opacity: 0, y: PAGE_RISE }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...t, delay }}
      className={className}
      {...rest}
    >
      {children}
    </m.div>
  );
}

/* ------------------------------------------------------------------------------------------------
 * List load: rows stagger in 20 ms apart, capped at 10.
 * ---------------------------------------------------------------------------------------------- */
export function Stagger({
  children,
  as = 'div',
  className,
  itemClassName,
  role,
}: {
  children: ReactNode;
  as?: 'div' | 'ul' | 'ol';
  className?: string | undefined;
  itemClassName?: string;
  role?: string;
}) {
  const t = usePreset('smooth');
  const Comp = as;
  const Item = as === 'div' ? m.div : m.li;
  return (
    <Comp className={className} role={role}>
      {Children.toArray(children).map((child, i) => (
        <Item
          key={i}
          className={itemClassName}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...t, delay: staggerDelay(i) }}
        >
          {child}
        </Item>
      ))}
    </Comp>
  );
}

/** Props for a single staggered item when you render the list yourself (e.g. table rows). */
export function useStaggerItem(index: number) {
  const t = usePreset('smooth');
  return {
    initial: { opacity: 0, y: 6 },
    animate: { opacity: 1, y: 0 },
    transition: { ...t, delay: staggerDelay(index) },
  } as const;
}

/* ------------------------------------------------------------------------------------------------
 * Numbers: totals count to their value over 400 ms when they change.
 * ---------------------------------------------------------------------------------------------- */
export interface CountUpProps {
  value: number | bigint;
  /** Formats the in-flight and final value (e.g. formatMoney). */
  format?: (n: number | bigint) => string;
  className?: string | undefined;
  /** Start from zero on first mount. Default true. */
  fromZero?: boolean;
}

export function CountUp({ value, format, className, fromZero = true }: CountUpProps) {
  const reduced = useReducedMotionPref();
  const target = Number(value);
  const mv = useMotionValue(fromZero ? 0 : target);
  const fmt = useCallback(
    (n: number | bigint) => (format ? format(n) : Math.round(Number(n)).toLocaleString('en-IN')),
    [format],
  );
  const [text, setText] = useState(() => fmt(fromZero ? 0 : value));

  useMotionValueEvent(mv, 'change', (latest) => setText(fmt(Math.round(latest))));

  useEffect(() => {
    if (reduced) {
      mv.set(target);
      setText(fmt(value));
      return;
    }
    const controls = animate(mv, target, {
      ...timings.count,
      onComplete: () => setText(fmt(value)), // exact final value (bigint-safe)
    });
    return () => controls.stop();
  }, [target, value, reduced, mv, fmt]);

  return (
    <span className={cn('num', className)}>
      {/* Screen readers get the final value only, not every frame. */}
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{fmt(value)}</span>
    </span>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Success: a check mark that draws itself. The stroke is revealed by a mask whose rect scales
 * from 0 → 1 along x, so only transform animates.
 * ---------------------------------------------------------------------------------------------- */
export function CheckDraw({
  size = 56,
  className,
  tone = 'positive',
  label,
}: {
  size?: number;
  className?: string | undefined;
  tone?: 'positive' | 'accent';
  label?: string;
}) {
  const id = useId().replace(/:/g, '');
  const t = usePreset('draw');
  const pop = usePreset('snappy');
  return (
    <m.svg
      width={size}
      height={size}
      viewBox="0 0 56 56"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn(tone === 'positive' ? 'text-positive' : 'text-accent', className)}
      initial={{ scale: 0.8, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={pop}
    >
      <defs>
        <mask id={`m${id}`}>
          <m.rect
            x="0"
            y="0"
            width="56"
            height="56"
            fill="white"
            style={{ originX: 0 }}
            initial={{ scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ ...t, delay: 0.08 }}
          />
        </mask>
      </defs>
      <circle cx="28" cy="28" r="26" fill="currentColor" opacity="0.14" />
      <path
        d="M17 29.5l7.5 7.5L39.5 21"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        mask={`url(#m${id})`}
      />
    </m.svg>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Celebration beat: the solar gradient blooms once behind a big moment, then fades.
 * Never carries text; place it behind content as a decorative layer.
 * ---------------------------------------------------------------------------------------------- */
export function SolarBloom({ show, className }: { show: boolean; className?: string | undefined }) {
  const reduced = useReducedMotionPref();
  return (
    <AnimatePresence>
      {show && (
        <m.div
          aria-hidden="true"
          className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 1, 0] }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0.15 : 0.5, times: [0, 0.35, 1], ease: 'easeOut' }}
        >
          <m.div
            className="bg-solar absolute left-1/2 top-1/2 size-[140%] -translate-x-1/2 -translate-y-1/2 rounded-full opacity-25 blur-[64px]"
            initial={{ scale: reduced ? 1 : 0.4 }}
            animate={{ scale: 1 }}
            transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          />
        </m.div>
      )}
    </AnimatePresence>
  );
}

/* ------------------------------------------------------------------------------------------------
 * Hold-to-confirm: a deliberate press for irreversible actions (payroll lock).
 * Pointer or keyboard (Space/Enter held). Progress fill is a scaleX transform.
 * ---------------------------------------------------------------------------------------------- */
export function useHoldToConfirm(durationMs: number, onConfirm: () => void, disabled = false) {
  const progress = useMotionValue(0);
  const controls = useRef<ReturnType<typeof animate> | null>(null);
  const [holding, setHolding] = useState(false);
  const confirmRef = useRef(onConfirm);
  confirmRef.current = onConfirm;

  const start = useCallback(() => {
    if (disabled) return;
    setHolding(true);
    controls.current?.stop();
    controls.current = animate(progress, 1, {
      duration: (durationMs / 1000) * (1 - progress.get()),
      ease: 'linear',
      onComplete: () => {
        setHolding(false);
        confirmRef.current();
      },
    });
  }, [disabled, durationMs, progress]);

  const cancel = useCallback(() => {
    setHolding(false);
    controls.current?.stop();
    controls.current = animate(progress, 0, timings.fade);
  }, [progress]);

  useEffect(() => () => controls.current?.stop(), []);

  return { progress, holding, start, cancel };
}

/* ------------------------------------------------------------------------------------------------
 * Scan beam: a soft band sweeping down a document while it is being read (transform only).
 * Place inside a `relative overflow-hidden` container.
 * ---------------------------------------------------------------------------------------------- */
export function ScanBeam({
  active,
  className,
}: {
  active: boolean;
  className?: string | undefined;
}) {
  const reduced = useReducedMotionPref();
  if (!active) return null;
  return (
    <m.span
      aria-hidden="true"
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 h-16 bg-linear-to-b from-transparent via-accent-soft to-transparent',
        className,
      )}
      initial={{ y: '-100%', opacity: reduced ? 0.6 : 1 }}
      animate={reduced ? { opacity: [0.3, 0.8, 0.3] } : { y: '2400%' }}
      transition={{ duration: 1.2, ease: 'linear', repeat: Infinity }}
    />
  );
}
