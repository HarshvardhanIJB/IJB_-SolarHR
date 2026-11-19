'use client';

import { useEffect, useRef } from 'react';

export interface HotkeyOptions {
  /** Fire even when focus is in a text field. Default false. */
  allowInInputs?: boolean;
  enabled?: boolean;
  preventDefault?: boolean;
}

const isMac = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Parse "mod+k", "shift+?", "a", "g h" (sequence) and test a KeyboardEvent against it.
 * `mod` is ⌘ on macOS and Ctrl elsewhere.
 */
export function matchesHotkey(combo: string, e: KeyboardEvent): boolean {
  const parts = combo.toLowerCase().split('+');
  const key = parts.pop() ?? '';
  const want = new Set(parts);
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  if (want.has('mod') !== mod) return false;
  if (!want.has('mod')) {
    if (want.has('ctrl') !== e.ctrlKey) return false;
    if (want.has('meta') !== e.metaKey) return false;
  }
  if (want.has('alt') !== e.altKey) return false;
  if (want.has('shift') && !e.shiftKey) return false;
  const pressed = e.key.toLowerCase();
  if (key === 'esc' || key === 'escape') return pressed === 'escape';
  if (key === 'enter') return pressed === 'enter';
  if (key === 'space') return pressed === ' ';
  return pressed === key;
}

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

/** Register a global keyboard shortcut. Sequences ("g h") are supported with a 900 ms window. */
export function useHotkey(
  combo: string | string[],
  handler: (e: KeyboardEvent, combo: string) => void,
  options: HotkeyOptions = {},
): void {
  const { allowInInputs = false, enabled = true, preventDefault = true } = options;
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const combos = Array.isArray(combo) ? combo : [combo];
  const key = combos.join('|');

  useEffect(() => {
    if (!enabled) return;
    let buffer: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!allowInInputs && isTypingTarget(e.target)) return;
      for (const c of key.split('|')) {
        const steps = c.split(' ');
        if (steps.length === 1) {
          if (matchesHotkey(c, e)) {
            if (preventDefault) e.preventDefault();
            handlerRef.current(e, c);
            return;
          }
          continue;
        }
        const next = [...buffer, e.key.toLowerCase()];
        const prefix = steps.slice(0, next.length).join(' ');
        if (prefix === next.join(' ')) {
          if (next.length === steps.length) {
            buffer = [];
            if (preventDefault) e.preventDefault();
            handlerRef.current(e, c);
            return;
          }
          buffer = next;
          clearTimeout(timer);
          timer = setTimeout(() => (buffer = []), 900);
          return;
        }
      }
      buffer = [];
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      clearTimeout(timer);
    };
  }, [key, allowInInputs, enabled, preventDefault]);
}

/** Render a shortcut for display: "mod+k" → "⌘K" on macOS, "Ctrl K" elsewhere. */
export function formatHotkey(combo: string, mac = isMac()): string[] {
  return combo.split('+').map((p) => {
    const k = p.toLowerCase();
    if (k === 'mod') return mac ? '⌘' : 'Ctrl';
    if (k === 'shift') return mac ? '⇧' : 'Shift';
    if (k === 'alt') return mac ? '⌥' : 'Alt';
    if (k === 'ctrl') return mac ? '⌃' : 'Ctrl';
    if (k === 'enter') return '↵';
    if (k === 'esc' || k === 'escape') return 'Esc';
    return p.length === 1 ? p.toUpperCase() : p;
  });
}
