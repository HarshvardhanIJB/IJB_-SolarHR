import { useSyncExternalStore } from 'react';

/*
 * Polling that stops when nobody is there. A screen that refreshes itself (the org chart, the hiring
 * board, a letter being made) must not keep the site, and on a host that sleeps idle services the
 * month's credit, running for a tab nobody is looking at. `useUserActive()` is true while the person
 * has touched the page (pointer, key, touch, scroll) in the last few minutes and the tab is visible;
 * it turns false after that and true again on the next input or when the tab becomes visible.
 *
 *   refetchInterval: useUserActive() ? 20_000 : false        // or `usePollEvery(20_000)`
 *   refetchInterval: (q) => (active && waiting(q) ? 3_000 : false)
 *
 * One shared tracker (one set of listeners) serves every screen. Always on, not only in demo mode.
 */

export const IDLE_AFTER_MS = 3 * 60_000;

export interface ActivityTracker {
  /** True while the person is here: input within `idleMs` and the tab visible. */
  isActive(): boolean;
  /** The person did something (pointer, key, touch, scroll). */
  input(): void;
  /** The tab became visible or hidden. Becoming visible counts as being here. */
  visibility(visible: boolean): void;
  subscribe(listener: () => void): () => void;
}

export function createActivityTracker(
  options: {
    idleMs?: number;
    now?: () => number;
    setTimer?: (callback: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
  } = {},
): ActivityTracker {
  const idleMs = options.idleMs ?? IDLE_AFTER_MS;
  const now = options.now ?? Date.now;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as never));
  const listeners = new Set<() => void>();
  let visible = true;
  let lastInput = now();
  let active = true;
  let timer: unknown;

  const set = (next: boolean) => {
    if (next === active) return;
    active = next;
    for (const listener of [...listeners]) listener();
  };
  // One timer, re-armed only when it fires: a stream of mouse moves costs a timestamp each.
  const arm = (after: number) => {
    if (timer !== undefined) clearTimer(timer);
    timer = setTimer(() => {
      timer = undefined;
      const idleFor = now() - lastInput;
      if (idleFor >= idleMs) set(false);
      else arm(idleMs - idleFor);
    }, after);
  };

  return {
    isActive: () => active && visible,
    input() {
      lastInput = now();
      if (!active) set(true);
      if (visible && timer === undefined) arm(idleMs);
    },
    visibility(next) {
      if (next === visible) return;
      visible = next;
      if (next) {
        lastInput = now();
        active = true;
        arm(idleMs);
      } else if (timer !== undefined) {
        clearTimer(timer);
        timer = undefined;
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && visible && timer === undefined) {
        lastInput = now();
        arm(idleMs);
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer !== undefined) {
          clearTimer(timer);
          timer = undefined;
        }
      };
    },
  };
}

const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll'];

let shared: ActivityTracker | undefined;
function browserTracker(): ActivityTracker {
  if (shared) return shared;
  const tracker = createActivityTracker();
  const onInput = () => tracker.input();
  for (const type of INPUT_EVENTS) {
    window.addEventListener(type, onInput, { passive: true, capture: true });
  }
  const sync = () => tracker.visibility(document.visibilityState !== 'hidden');
  document.addEventListener('visibilitychange', sync);
  sync();
  shared = tracker;
  return tracker;
}

/** True while the person is here (see the file comment). Always true on the server. */
export function useUserActive(): boolean {
  return useSyncExternalStore(
    (listener) => browserTracker().subscribe(listener),
    () => browserTracker().isActive(),
    () => true,
  );
}

/** `ms` while the person is here, `false` (no polling) while they are not: for `refetchInterval`. */
export function usePollEvery(ms: number): number | false {
  return useUserActive() ? ms : false;
}
