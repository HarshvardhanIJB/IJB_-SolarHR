'use client';

import { Button } from '@solarhr/ui';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';

export interface SignaturePadHandle {
  /** The drawing as the base64 of a PNG, or null when nothing was drawn. */
  toPngBase64: () => string | null;
  clear: () => void;
}

/**
 * A pad to draw a signature with a finger or a mouse. Pointer events only (touch, pen and mouse), the
 * page does not scroll while drawing. The stroke colour follows the text colour, but the PNG is made
 * on white in black ink, so it reads the same on the signed letter in either theme.
 */
export function SignaturePad({
  label,
  clearLabel,
  hint,
  onChange,
  handle,
}: {
  label: string;
  clearLabel: string;
  hint: string;
  onChange: (hasInk: boolean) => void;
  handle: Ref<SignaturePadHandle>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    el.width = el.clientWidth * ratio;
    el.height = el.clientHeight * ratio;
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // The pad is paper (light in either theme): ink is the paper's text colour.
    ctx.strokeStyle = getComputedStyle(el).color;
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const clear = () => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, el.width, el.height);
    ctx.restore();
    setHasInk(false);
    onChange(false);
  };

  useImperativeHandle(handle, () => ({
    clear,
    toPngBase64: () => {
      const el = canvas.current;
      if (!el || !hasInk) return null;
      // Flatten on white so the PNG has no transparency.
      const out = document.createElement('canvas');
      out.width = el.width;
      out.height = el.height;
      const ctx = out.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = getComputedStyle(el).backgroundColor;
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(el, 0, 0);
      return out.toDataURL('image/png').split(',')[1] ?? null;
    },
  }));

  return (
    <div className="flex flex-col gap-2">
      <div className="relative">
        <canvas
          ref={canvas}
          role="img"
          aria-label={label}
          data-testid="signature-pad"
          className="sh-paper h-40 w-full touch-none rounded-control border border-dashed border-border-strong bg-surface"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = true;
            const ctx = e.currentTarget.getContext('2d');
            const p = point(e);
            ctx?.beginPath();
            ctx?.moveTo(p.x, p.y);
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            const ctx = e.currentTarget.getContext('2d');
            const p = point(e);
            ctx?.lineTo(p.x, p.y);
            ctx?.stroke();
            if (!hasInk) {
              setHasInk(true);
              onChange(true);
            }
          }}
          onPointerUp={() => {
            drawing.current = false;
          }}
          onPointerCancel={() => {
            drawing.current = false;
          }}
        />
        {!hasInk && (
          <span className="pointer-events-none absolute inset-0 grid place-items-center text-callout text-text-2">
            {hint}
          </span>
        )}
      </div>
      <Button size="sm" variant="ghost" onClick={clear} className="self-start">
        {clearLabel}
      </Button>
    </div>
  );
}
