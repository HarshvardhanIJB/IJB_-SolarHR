'use client';

import { useEffect } from 'react';

export type Register = 'operational' | 'personal';

/** A mounted page's own register wins over the shell's; within a level, the latest one. */
type Level = 'shell' | 'page';

const held: Record<Level, { register: Register }[]> = { shell: [], page: [] };

function apply(dataset: DOMStringMap) {
  const current = held.page.at(-1) ?? held.shell.at(-1);
  if (current) dataset.register = current.register;
  else delete dataset.register;
}

/** Holds a register on `<body>` until the returned function is called, whatever order they come in. */
export function holdRegister(dataset: DOMStringMap, register: Register, level: Level) {
  const entry = { register };
  held[level].push(entry);
  apply(dataset);
  return () => {
    held[level] = held[level].filter((e) => e !== entry);
    apply(dataset);
  };
}

/**
 * Dialogs, sheets, menus and toasts open in a portal under <body>, outside the shell's own root, so the
 * shell's register is set on <body> too while the shell is on screen (styles/registers.css). A `Page`
 * with a register of its own takes over while it is mounted, so what it opens has the page's scale.
 */
export function useBodyRegister(register: Register | undefined, level: Level = 'shell') {
  useEffect(
    () => (register ? holdRegister(document.body.dataset, register, level) : undefined),
    [register, level],
  );
}
