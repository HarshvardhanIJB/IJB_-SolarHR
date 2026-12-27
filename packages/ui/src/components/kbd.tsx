'use client';

import { useEffect, useState } from 'react';
import { cn } from '../lib/cn';
import { formatHotkey, hotkeyParts } from '../lib/use-hotkey';

const platformKeys = new Set(['mod', 'alt', 'shift', 'ctrl']);

/** Keyboard shortcut hint. `combo` like "mod+k" renders ⌘K on macOS, Ctrl K elsewhere. */
export function Kbd({ combo, className }: { combo: string; className?: string | undefined }) {
  // Render the non-mac form on the server, then correct after hydration to avoid a mismatch.
  const [keys, setKeys] = useState(() => formatHotkey(combo, false));
  useEffect(() => setKeys(formatHotkey(combo)), [combo]);
  return (
    <kbd className={cn('inline-flex items-center gap-0.5 font-sans', className)}>
      {keys.map((k, i) => (
        <span
          key={i}
          className={cn(
            'num inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-border bg-surface-2 px-1 text-caption text-text-2',
            // Platform-dependent keys (⌘ vs Ctrl) get a fixed width so hydration never shifts layout.
            platformKeys.has(hotkeyParts(combo)[i]?.toLowerCase() ?? '') && 'w-8',
          )}
        >
          {k}
        </span>
      ))}
    </kbd>
  );
}
