import type { Rect } from './layout';

/*
 * Pan and zoom arithmetic for the chart. Pure. A view maps chart coordinates to the screen:
 * `screen = chart * scale + (x, y)`. Overlay controls (search, zoom, minimap) occupy "insets" of
 * the viewport; fitting and focusing keep content out of them so no card sits under a control.
 */

export interface View {
  x: number;
  y: number;
  scale: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ZoomLimits {
  min: number;
  max: number;
}

export const ZOOM_LIMITS: ZoomLimits = { min: 0.08, max: 1.6 };
/** Below this zoom, cards condense to dots and departments show headcounts. */
export const CONDENSE_BELOW = 0.45;

export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The part of the viewport no overlay covers. */
export function freeArea(viewport: Size, insets: Insets): Rect {
  return {
    x: insets.left,
    y: insets.top,
    w: Math.max(1, viewport.w - insets.left - insets.right),
    h: Math.max(1, viewport.h - insets.top - insets.bottom),
  };
}

/** The strips the overlays occupy (what no card may sit under at rest). */
export function reservedRects(viewport: Size, insets: Insets): Rect[] {
  const rects: Rect[] = [];
  if (insets.top > 0) rects.push({ x: 0, y: 0, w: viewport.w, h: insets.top });
  if (insets.bottom > 0)
    rects.push({ x: 0, y: viewport.h - insets.bottom, w: viewport.w, h: insets.bottom });
  if (insets.left > 0) rects.push({ x: 0, y: 0, w: insets.left, h: viewport.h });
  if (insets.right > 0)
    rects.push({ x: viewport.w - insets.right, y: 0, w: insets.right, h: viewport.h });
  return rects;
}

/** Fits `content` inside the free area, centred. Never zooms in past `maxFit` (default 1). */
export function fitView(
  content: Size,
  viewport: Size,
  insets: Insets = NO_INSETS,
  options: { padding?: number; limits?: ZoomLimits; maxFit?: number } = {},
): View {
  const limits = options.limits ?? ZOOM_LIMITS;
  const padding = options.padding ?? 16;
  const free = freeArea(viewport, insets);
  const scale = clamp(
    Math.min(
      (free.w - 2 * padding) / Math.max(1, content.w),
      (free.h - 2 * padding) / Math.max(1, content.h),
      options.maxFit ?? 1,
    ),
    limits.min,
    limits.max,
  );
  return {
    scale,
    x: free.x + (free.w - content.w * scale) / 2,
    y: free.y + (free.h - content.h * scale) / 2,
  };
}

/**
 * The view that puts `rect` at the centre of the free area at `zoom`. When the content is wider than
 * the free area the centre still lands on the rect: this is for focusing a seat, not for fitting.
 */
export function focusView(
  rect: Rect,
  viewport: Size,
  insets: Insets,
  zoom: number,
  limits: ZoomLimits = ZOOM_LIMITS,
): View {
  const free = freeArea(viewport, insets);
  const scale = clamp(zoom, limits.min, limits.max);
  return {
    scale,
    x: free.x + free.w / 2 - (rect.x + rect.w / 2) * scale,
    y: free.y + free.h / 2 - (rect.y + rect.h / 2) * scale,
  };
}

/** Puts `rect` at the top centre of the free area at `zoom` (the opening view of a big chart). */
export function topView(
  rect: Rect,
  viewport: Size,
  insets: Insets,
  zoom: number,
  limits: ZoomLimits = ZOOM_LIMITS,
  margin = 24,
): View {
  const free = freeArea(viewport, insets);
  const scale = clamp(zoom, limits.min, limits.max);
  return {
    scale,
    x: free.x + free.w / 2 - (rect.x + rect.w / 2) * scale,
    y: free.y + margin - rect.y * scale,
  };
}

/** Smallest change to the view that brings `rect` fully inside the free area (no zoom change). */
export function revealView(
  view: View,
  rect: Rect,
  viewport: Size,
  insets: Insets,
  margin = 24,
): View {
  const free = freeArea(viewport, insets);
  const left = rect.x * view.scale + view.x;
  const top = rect.y * view.scale + view.y;
  const right = left + rect.w * view.scale;
  const bottom = top + rect.h * view.scale;
  let dx = 0;
  let dy = 0;
  if (left < free.x + margin) dx = free.x + margin - left;
  else if (right > free.x + free.w - margin) dx = free.x + free.w - margin - right;
  if (top < free.y + margin) dy = free.y + margin - top;
  else if (bottom > free.y + free.h - margin) dy = free.y + free.h - margin - bottom;
  return dx === 0 && dy === 0 ? view : { ...view, x: view.x + dx, y: view.y + dy };
}

/** Zooms by `factor` keeping the chart point under `anchor` (screen px) where it is. */
export function zoomAround(
  view: View,
  factor: number,
  anchor: { x: number; y: number },
  limits: ZoomLimits = ZOOM_LIMITS,
): View {
  const scale = clamp(view.scale * factor, limits.min, limits.max);
  const k = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * k, y: anchor.y - (anchor.y - view.y) * k };
}

/** The chart-space rectangle on screen, grown by `margin` screen px on every side. */
export function visibleRect(view: View, viewport: Size, margin = 0): Rect {
  return {
    x: (-view.x - margin) / view.scale,
    y: (-view.y - margin) / view.scale,
    w: (viewport.w + 2 * margin) / view.scale,
    h: (viewport.h + 2 * margin) / view.scale,
  };
}

export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** A chart rectangle in screen pixels. */
export function toScreen(view: View, rect: Rect): Rect {
  return {
    x: rect.x * view.scale + view.x,
    y: rect.y * view.scale + view.y,
    w: rect.w * view.scale,
    h: rect.h * view.scale,
  };
}

/** Pointer position (screen px, relative to the viewport) in chart coordinates. */
export function toChart(view: View, point: { x: number; y: number }) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

export interface MinimapGeometry {
  scale: number;
  w: number;
  h: number;
}

/** Scale that fits the whole chart into a `boxW × boxH` minimap (aspect kept). */
export function minimapGeometry(content: Size, boxW: number, boxH: number): MinimapGeometry {
  const scale = Math.min(boxW / Math.max(1, content.w), boxH / Math.max(1, content.h));
  return { scale, w: content.w * scale, h: content.h * scale };
}
