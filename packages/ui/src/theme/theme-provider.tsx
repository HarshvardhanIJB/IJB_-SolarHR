'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { DENSITY_STORAGE_KEY, THEME_STORAGE_KEY } from './theme-script';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type Density = 'comfortable' | 'compact';

interface ThemeContextValue {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (p: ThemePreference) => void;
  density: Density;
  setDensity: (d: Density) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

function systemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(t: ResolvedTheme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', t);
  root.style.colorScheme = t;
}

/** Holds theme and density. The inline theme script has already applied both before hydration. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPref] = useState<ThemePreference>('system');
  const [resolved, setResolved] = useState<ResolvedTheme>('light');
  const [density, setDens] = useState<Density>('comfortable');

  useEffect(() => {
    const pref = readStored(THEME_STORAGE_KEY, ['light', 'dark', 'system'] as const, 'system');
    setPref(pref);
    setResolved(pref === 'system' ? systemTheme() : pref);
    setDens(readStored(DENSITY_STORAGE_KEY, ['comfortable', 'compact'] as const, 'comfortable'));
  }, []);

  useEffect(() => {
    if (preference !== 'system') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      const t = systemTheme();
      setResolved(t);
      applyTheme(t);
    };
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [preference]);

  const setPreference = useCallback((p: ThemePreference) => {
    setPref(p);
    const t = p === 'system' ? systemTheme() : p;
    setResolved(t);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, p);
    } catch {
      /* storage unavailable: theme still applies for this page */
    }
    // Suppress transitions for one frame so every surface switches together.
    const root = document.documentElement;
    root.setAttribute('data-theme-switching', '');
    applyTheme(t);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => root.removeAttribute('data-theme-switching')),
    );
  }, []);

  const setDensity = useCallback((d: Density) => {
    setDens(d);
    const root = document.documentElement;
    if (d === 'compact') root.setAttribute('data-density', 'compact');
    else root.removeAttribute('data-density');
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, d);
    } catch {
      /* ignore */
    }
  }, []);

  const value = useMemo(
    () => ({ preference, resolved, setPreference, density, setDensity }),
    [preference, resolved, setPreference, density, setDensity],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>');
  return ctx;
}

/** Like useTheme, but returns null outside a provider (for components usable anywhere). */
export function useThemeOptional(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
