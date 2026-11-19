'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export interface InspectorState {
  title: ReactNode;
  description?: ReactNode;
  content: ReactNode;
  actions?: ReactNode;
  /** Identifies the record shown, so lists can highlight it. */
  key: string;
}

interface ShellContextValue {
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  paletteOpen: boolean;
  setPaletteOpen: (v: boolean) => void;
  shortcutsOpen: boolean;
  setShortcutsOpen: (v: boolean) => void;
  inspector: InspectorState | null;
  openInspector: (s: InspectorState) => void;
  closeInspector: () => void;
  /** Title shown in the top bar once the page's large title scrolls away. */
  compactTitle: ReactNode | null;
  setCompactTitle: (t: ReactNode | null) => void;
  titleCollapsed: boolean;
  setTitleCollapsed: (v: boolean) => void;
}

const ShellContext = createContext<ShellContextValue | null>(null);

export function ShellProvider({
  children,
  defaultCollapsed = false,
}: {
  children: ReactNode;
  defaultCollapsed?: boolean;
}) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(defaultCollapsed);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [inspector, setInspector] = useState<InspectorState | null>(null);
  const [compactTitle, setCompactTitle] = useState<ReactNode | null>(null);
  const [titleCollapsed, setTitleCollapsed] = useState(false);
  const openInspector = useCallback((s: InspectorState) => setInspector(s), []);
  const closeInspector = useCallback(() => setInspector(null), []);
  const value = useMemo(
    () => ({
      sidebarCollapsed,
      setSidebarCollapsed,
      paletteOpen,
      setPaletteOpen,
      shortcutsOpen,
      setShortcutsOpen,
      inspector,
      openInspector,
      closeInspector,
      compactTitle,
      setCompactTitle,
      titleCollapsed,
      setTitleCollapsed,
    }),
    [
      sidebarCollapsed,
      paletteOpen,
      shortcutsOpen,
      inspector,
      openInspector,
      closeInspector,
      compactTitle,
      titleCollapsed,
    ],
  );
  return <ShellContext.Provider value={value}>{children}</ShellContext.Provider>;
}

export function useShell(): ShellContextValue {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error('useShell must be used inside <AppShell>');
  return ctx;
}

export function useShellOptional(): ShellContextValue | null {
  return useContext(ShellContext);
}

/** Open the inspector for a record. On phones it becomes a full-height sheet. */
export function useInspector() {
  const shell = useShell();
  return { open: shell.openInspector, close: shell.closeInspector, current: shell.inspector };
}
