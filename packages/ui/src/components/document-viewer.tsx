'use client';

import { Maximize2, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import { m, useMotionValue } from 'motion/react';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { IconButton } from './button';

export interface DocumentViewerProps {
  /** Image URL, or custom content (e.g. a rendered document) via children. */
  src?: string;
  alt: string;
  children?: ReactNode;
  className?: string | undefined;
  /** Highlight a region (0–1 fractions) — e.g. the field being verified. */
  highlight?: { x: number; y: number; w: number; h: number } | null;
  toolbarExtra?: ReactNode;
}

const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

/** Document viewer: zoom, rotate, pan by drag. Keys: + − 0 r. Transform only. */
export function DocumentViewer({
  src,
  alt,
  children,
  className,
  highlight,
  toolbarExtra,
}: DocumentViewerProps) {
  const t = useUiT();
  const spring = usePreset('smooth');
  const [zoom, setZoom] = useState(1);
  const [rotate, setRotate] = useState(0);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const frame = useRef<HTMLDivElement>(null);

  const step = (dir: 1 | -1) => {
    const i = STEPS.findIndex((s) => s >= zoom);
    const next =
      STEPS[Math.max(0, Math.min(STEPS.length - 1, (i < 0 ? STEPS.length - 1 : i) + dir))] ?? 1;
    setZoom(next);
    if (next <= 1) {
      x.set(0);
      y.set(0);
    }
  };
  const reset = () => {
    setZoom(1);
    setRotate(0);
    x.set(0);
    y.set(0);
  };

  // Arrow keys do what dragging does, held to the same edges.
  const pan = (dx: number, dy: number) => {
    const el = frame.current;
    if (!el) return;
    const hold = (v: number, size: number) => {
      const max = (size * (zoom - 1)) / 2;
      return Math.max(-max, Math.min(max, v));
    };
    x.set(hold(x.get() + dx, el.clientWidth));
    y.set(hold(y.get() + dy, el.clientHeight));
  };

  const onKey = (e: KeyboardEvent) => {
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [48, 0],
      ArrowRight: [-48, 0],
      ArrowUp: [0, 48],
      ArrowDown: [0, -48],
    };
    const arrow = zoom > 1 && e.target === e.currentTarget ? arrows[e.key] : undefined;
    if (arrow) pan(...arrow);
    else if (e.key === '+' || e.key === '=') step(1);
    else if (e.key === '-') step(-1);
    else if (e.key === '0') reset();
    else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey) setRotate((r) => r + 90);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className={cn(
        'flex min-h-0 flex-col overflow-hidden rounded-card border border-border bg-surface-2',
        className,
      )}
    >
      <div className="flex items-center gap-1 border-b border-border bg-surface px-2 py-1.5">
        <IconButton
          size="sm"
          label={t('viewer.zoomOut')}
          shortcut="-"
          icon={<ZoomOut />}
          onClick={() => step(-1)}
        />
        <span className="num w-12 text-center text-callout text-text-2" aria-live="polite">
          {Math.round(zoom * 100)}%
        </span>
        <IconButton
          size="sm"
          label={t('viewer.zoomIn')}
          shortcut="+"
          icon={<ZoomIn />}
          onClick={() => step(1)}
        />
        <IconButton
          size="sm"
          label={t('viewer.rotate')}
          shortcut="r"
          icon={<RotateCw />}
          onClick={() => setRotate((r) => r + 90)}
        />
        <IconButton
          size="sm"
          label={t('viewer.fit')}
          shortcut="0"
          icon={<Maximize2 />}
          onClick={reset}
        />
        <div className="ml-auto flex items-center gap-1">{toolbarExtra}</div>
      </div>
      <div
        ref={frame}
        tabIndex={0}
        // As an image its insides are hidden from screen readers; custom content must stay readable.
        role={src ? 'img' : 'group'}
        aria-label={alt}
        onKeyDown={onKey}
        className="relative min-h-0 flex-1 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <m.div
          drag={zoom > 1}
          dragConstraints={frame}
          dragElastic={0.1}
          style={{ x, y }}
          animate={{ scale: zoom, rotate }}
          transition={spring}
          className={cn(
            'relative grid size-full place-items-center p-6',
            zoom > 1 ? 'cursor-grab active:cursor-grabbing' : '',
          )}
        >
          <div className="relative max-h-full max-w-full">
            {src ? (
              <img
                src={src}
                alt=""
                draggable={false}
                className="max-h-full max-w-full rounded-xs shadow-card select-none"
              />
            ) : (
              children
            )}
            {highlight && (
              <m.span
                aria-hidden="true"
                data-viewer-highlight
                layout
                transition={spring}
                // Ring drawn inside the box so it never spills onto neighbouring text (labels).
                className="absolute rounded-xs ring-2 ring-inset ring-accent"
                style={{
                  left: `${highlight.x * 100}%`,
                  top: `${highlight.y * 100}%`,
                  width: `${highlight.w * 100}%`,
                  height: `${highlight.h * 100}%`,
                  background: 'var(--sh-accent-soft)',
                }}
              />
            )}
          </div>
        </m.div>
      </div>
    </div>
  );
}
