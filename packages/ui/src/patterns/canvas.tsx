'use client';

import { Maximize, Minus, Plus } from 'lucide-react';
import { animate, m, useMotionValue, useMotionValueEvent } from 'motion/react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type WheelEvent,
} from 'react';
import { cn } from '../lib/cn';
import { springs, timings } from '../motion/presets';
import { useReducedMotionPref } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from '../components/button';

export interface CanvasRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MinimapItem extends CanvasRect {
  id: string;
  kind?: 'filled' | 'vacant' | 'cluster';
}

export interface CanvasHandle {
  focus: (r: CanvasRect, zoom?: number) => void;
  fit: () => void;
}

export interface CanvasProps {
  /** Natural size of the content in px. Children are laid out absolutely inside it. */
  width: number;
  height: number;
  children: (state: { zoom: number }) => ReactNode;
  minimap?: MinimapItem[];
  minZoom?: number;
  maxZoom?: number;
  label: string;
  /** Start at this zoom, centred horizontally at the top, instead of fitting everything. */
  initialZoom?: number | undefined;
  /** Overlaid top-left (e.g. search-to-focus). */
  toolbar?: ReactNode;
  className?: string | undefined;
}

/**
 * Canvas: pan (drag / wheel / arrows) and zoom (pinch / ⌘+wheel / + −), minimap, focus-on-rect.
 * Transform only. Children receive the current zoom so they can condense when zoomed out.
 */
export const Canvas = forwardRef<CanvasHandle, CanvasProps>(function Canvas(
  {
    width,
    height,
    children,
    minimap,
    minZoom = 0.2,
    maxZoom = 1.6,
    initialZoom,
    label,
    toolbar,
    className,
  },
  ref,
) {
  const t = useUiT();
  const reduced = useReducedMotionPref();
  const frame = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const s = useMotionValue(1);
  const [zoom, setZoom] = useState(1);
  const [view, setView] = useState({ x: 0, y: 0, s: 1, w: 0, h: 0 });
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  // Motion values change outside React; mirror them into state at most once per frame.
  const frameReq = useRef<number | null>(null);
  const sync = useCallback(() => {
    if (frameReq.current !== null) return;
    frameReq.current = requestAnimationFrame(() => {
      frameReq.current = null;
      const el = frame.current;
      setView({
        x: x.get(),
        y: y.get(),
        s: s.get(),
        w: el?.clientWidth ?? 0,
        h: el?.clientHeight ?? 0,
      });
      setZoom(Math.round(s.get() * 100) / 100);
    });
  }, [x, y, s]);
  useEffect(
    () => () => {
      if (frameReq.current !== null) cancelAnimationFrame(frameReq.current);
    },
    [],
  );
  useMotionValueEvent(x, 'change', sync);
  useMotionValueEvent(y, 'change', sync);
  useMotionValueEvent(s, 'change', sync);

  const to = useCallback(
    (nx: number, ny: number, ns: number, instant = false) => {
      const tr = instant ? { duration: 0 } : reduced ? timings.reducedFade : springs.gentle;
      animate(x, nx, tr);
      animate(y, ny, tr);
      animate(s, ns, tr);
    },
    [x, y, s, reduced],
  );

  const fit = useCallback(
    (instant = false) => {
      const el = frame.current;
      if (!el) return;
      const ns = Math.max(
        minZoom,
        Math.min(1, (el.clientWidth - 48) / width, (el.clientHeight - 48) / height),
      );
      to((el.clientWidth - width * ns) / 2, (el.clientHeight - height * ns) / 2, ns, instant);
    },
    [width, height, minZoom, to],
  );

  const focus = useCallback(
    (r: CanvasRect, z = 1) => {
      const el = frame.current;
      if (!el) return;
      const ns = Math.max(minZoom, Math.min(maxZoom, z));
      to(el.clientWidth / 2 - (r.x + r.w / 2) * ns, el.clientHeight / 2 - (r.y + r.h / 2) * ns, ns);
    },
    [minZoom, maxZoom, to],
  );

  useImperativeHandle(ref, () => ({ focus, fit: () => fit() }), [focus, fit]);

  useEffect(() => {
    const el = frame.current;
    if (initialZoom && el) {
      const ns = initialZoom;
      to(Math.max(24, (el.clientWidth - width * ns) / 2), 72, ns, true);
    } else fit(true);
    if (!el) return;
    const ro = new ResizeObserver(() => sync());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fit, sync]);

  const zoomAt = (factor: number, cx?: number, cy?: number, instant = false) => {
    const el = frame.current;
    if (!el) return;
    const px = cx ?? el.clientWidth / 2;
    const py = cy ?? el.clientHeight / 2;
    const cur = s.get();
    const ns = Math.max(minZoom, Math.min(maxZoom, cur * factor));
    const k = ns / cur;
    to(px - (px - x.get()) * k, py - (py - y.get()) * k, ns, instant);
  };

  const onWheel = (e: WheelEvent) => {
    const el = frame.current;
    if (!el) return;
    if (e.ctrlKey || e.metaKey) {
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top, true);
    } else {
      x.set(x.get() - e.deltaX);
      y.set(y.get() - e.deltaY);
    }
  };

  const onKey = (e: KeyboardEvent) => {
    const step = 80;
    const map: Record<string, () => void> = {
      ArrowLeft: () => to(x.get() + step, y.get(), s.get()),
      ArrowRight: () => to(x.get() - step, y.get(), s.get()),
      ArrowUp: () => to(x.get(), y.get() + step, s.get()),
      ArrowDown: () => to(x.get(), y.get() - step, s.get()),
      '+': () => zoomAt(1.25),
      '=': () => zoomAt(1.25),
      '-': () => zoomAt(0.8),
      '0': () => fit(),
    };
    const fn = map[e.key];
    if (fn && e.target === e.currentTarget) {
      e.preventDefault();
      fn();
    }
  };

  // Minimap geometry
  const MM_W = 180;
  const mmScale = MM_W / width;
  const MM_H = height * mmScale;
  const vp = view.s
    ? {
        x: (-view.x / view.s) * mmScale,
        y: (-view.y / view.s) * mmScale,
        w: (view.w / view.s) * mmScale,
        h: (view.h / view.s) * mmScale,
      }
    : null;

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-hero border border-border bg-surface-2/50',
        className,
      )}
    >
      <div
        ref={frame}
        role="application"
        aria-label={label}
        aria-roledescription={t('canvas.role')}
        tabIndex={0}
        onKeyDown={onKey}
        onWheel={onWheel}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button, a, input, [data-canvas-no-pan]')) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { px: e.clientX, py: e.clientY, x: x.get(), y: y.get() };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          x.set(drag.current.x + e.clientX - drag.current.px);
          y.set(drag.current.y + e.clientY - drag.current.py);
        }}
        onPointerUp={() => (drag.current = null)}
        className="relative h-full min-h-[480px] cursor-grab touch-none outline-none select-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        style={{
          backgroundImage: 'radial-gradient(var(--sh-border) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      >
        <m.div
          style={{ x, y, scale: s, originX: 0, originY: 0, width, height }}
          className="absolute left-0 top-0"
        >
          {children({ zoom })}
        </m.div>
      </div>
      {toolbar && (
        <div className="absolute left-3 top-3 z-10 flex items-center gap-2">{toolbar}</div>
      )}
      <div className="material absolute bottom-3 left-3 z-10 flex items-center gap-0.5 rounded-card border border-border p-1 shadow-popover">
        <IconButton
          size="sm"
          label={t('canvas.zoomOut')}
          shortcut="-"
          icon={<Minus />}
          onClick={() => zoomAt(0.8)}
        />
        <span className="num w-11 text-center text-caption text-text-2" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <IconButton
          size="sm"
          label={t('canvas.zoomIn')}
          shortcut="+"
          icon={<Plus />}
          onClick={() => zoomAt(1.25)}
        />
        <IconButton
          size="sm"
          label={t('canvas.fit')}
          shortcut="0"
          icon={<Maximize />}
          onClick={() => fit()}
        />
      </div>
      {minimap && (
        <div
          data-canvas-no-pan
          aria-hidden="true"
          className="material absolute bottom-3 right-3 z-10 hidden overflow-hidden rounded-card border border-border shadow-popover md:block"
          style={{ width: MM_W, height: MM_H }}
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const cx = (e.clientX - r.left) / mmScale;
            const cy = (e.clientY - r.top) / mmScale;
            focus({ x: cx, y: cy, w: 0, h: 0 }, s.get());
          }}
        >
          <svg width={MM_W} height={MM_H}>
            {minimap.map((m) => (
              <rect
                key={m.id}
                x={m.x * mmScale}
                y={m.y * mmScale}
                width={Math.max(1.5, m.w * mmScale)}
                height={Math.max(1.5, m.h * mmScale)}
                rx={m.kind === 'cluster' ? 3 : 1}
                className={cn(
                  m.kind === 'cluster' && 'fill-surface-3',
                  m.kind === 'filled' && 'fill-text-3',
                  m.kind === 'vacant' && 'fill-accent',
                )}
              />
            ))}
            {vp && (
              <rect
                x={vp.x}
                y={vp.y}
                width={vp.w}
                height={vp.h}
                rx={2}
                className="fill-accent/10 stroke-accent"
                strokeWidth={1.5}
              />
            )}
          </svg>
        </div>
      )}
    </div>
  );
});
