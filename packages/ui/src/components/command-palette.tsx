'use client';

import { Command } from 'cmdk';
import { CornerDownLeft, Search } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { Dialog as D } from 'radix-ui';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { cn } from '../lib/cn';
import { MODAL_SCALE } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { rankCommand, scoreCommand } from './command-score';
import { Button } from './button';
import { Kbd } from './kbd';
import { Skeleton } from './skeleton';

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  icon?: ReactNode;
  /** Secondary text: department, code, path. */
  hint?: string;
  shortcut?: string;
  keywords?: string[];
  /** Avatar or leading visual for people/candidates. */
  leading?: ReactNode;
  onRun: () => void;
  /** Listed, but not to be selected or run yet. */
  disabled?: boolean;
}

/**
 * Results that arrive from outside as the person types (a server search). Items given here are
 * already matched: they show whatever they are called, always below what matched in the browser, so
 * an answer arriving late never takes the selection from a page. The app provides it around the
 * shell through `CommandSearchContext`.
 */
export interface CommandSearch {
  /** The typed text, and '' once the palette closes. */
  onQueryChange: (query: string) => void;
  items: CommandItem[];
  status: 'idle' | 'loading' | 'error';
  /** The words for the two states that are not results, and for the empty box. */
  labels: { loading: string; failed: string; retry: string; placeholder?: string };
  onRetry: () => void;
}

export const CommandSearchContext = createContext<CommandSearch | null>(null);

/** Under every tier of `scoreCommand`: what was found elsewhere sorts below what matched here. */
const FOUND_TIER = 10;

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: CommandItem[];
  /** Group order; groups not listed come after. */
  groupOrder?: string[];
  placeholder?: string;
}

/** ⌘K: go anywhere, find any person or candidate, run actions. */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  groupOrder = [],
  placeholder,
}: CommandPaletteProps) {
  const t = useUiT();
  const spring = usePreset('snappy');
  const fade = usePreset('fade');
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const search = useContext(CommandSearchContext);
  const found = search?.items;
  const report = search?.onQueryChange;
  useEffect(() => {
    report?.(open ? query : '');
  }, [report, open, query]);

  // The library picks a selection when the typed text changes, not when what could not be selected
  // becomes selectable (approvals held back until the search answers). Nothing selected while
  // something could be: take the first, as the Home key does.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const box = results.current;
      if (!box || box.querySelector('[cmdk-item][aria-selected="true"]')) return;
      if (!box.querySelector('[cmdk-item]:not([aria-disabled="true"])')) return;
      input.current?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    return () => cancelAnimationFrame(frame);
  }, [open, found]);

  const groups = useMemo(() => {
    const byName = (list: CommandItem[]) => {
      const map = new Map<string, CommandItem[]>();
      for (const it of list) map.set(it.group, [...(map.get(it.group) ?? []), it]);
      return [...map];
    };
    const place = (name: string) => {
      const at = groupOrder.indexOf(name);
      return at < 0 ? 99 : at;
    };
    // Found groups come after every group matched here, in the order they were given, and stay apart
    // from a local group that happens to have the same name.
    return [
      ...byName(items)
        .sort(([a], [b]) => place(a) - place(b))
        .map(([name, list]) => ({ key: `here:${name}`, name, list })),
      ...byName(found ?? []).map(([name, list]) => ({ key: `found:${name}`, name, list })),
    ];
  }, [items, found, groupOrder]);
  const foundKeys = useMemo(
    () => new Set((found ?? []).map((it) => `${it.group}:${it.id}`)),
    [found],
  );

  // Each item's place in the list as shown (groups in order, then items as given): equal scores keep it.
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    for (const { list } of groups) for (const it of list) map.set(`${it.group}:${it.id}`, map.size);
    return map;
  }, [groups]);
  // cmdk hands the filter the item's value (used here only as a key for its place) and its keywords,
  // whose first entry is the label and the rest the hint and keywords: the matching never reads the value.
  const filter = useMemo(
    () => (value: string, search: string, keywords?: string[]) => {
      const [label = '', ...others] = keywords ?? [];
      const tier = foundKeys.has(value) ? FOUND_TIER : scoreCommand(search, { label, others });
      return rankCommand(tier, positions.get(value) ?? 0);
    },
    [positions, foundKeys],
  );

  return (
    <D.Root
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setQuery('');
      }}
    >
      <AnimatePresence>
        {open && (
          <D.Portal forceMount>
            <D.Overlay asChild forceMount>
              <m.div
                className="fixed inset-0 z-[70] bg-scrim-modal"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={fade}
              />
            </D.Overlay>
            <div className="pointer-events-none fixed inset-0 z-[70] flex justify-center px-3 pt-[12vh]">
              <D.Content asChild forceMount aria-describedby={undefined}>
                <m.div
                  className="pointer-events-auto h-fit w-full max-w-[640px] overflow-hidden rounded-sheet border border-border bg-surface text-text shadow-modal outline-none"
                  initial={{ opacity: 0, scale: MODAL_SCALE, y: -8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: MODAL_SCALE, transition: fade }}
                  transition={spring}
                >
                  <D.Title className="sr-only">{t('palette.title')}</D.Title>
                  <Command
                    loop
                    filter={filter}
                    label={t('palette.title')}
                    className="flex flex-col"
                  >
                    <div className="flex items-center gap-3 border-b border-border px-4">
                      <Search aria-hidden="true" className="size-5 text-text-2" />
                      <Command.Input
                        ref={input}
                        value={query}
                        onValueChange={setQuery}
                        placeholder={
                          placeholder ?? search?.labels.placeholder ?? t('palette.placeholder')
                        }
                        className="h-14 flex-1 bg-transparent text-headline font-normal outline-none placeholder:text-text-2"
                      />
                      <Kbd combo="esc" />
                    </div>
                    {/* One scrolling box: the results, then what the search has to say for itself. The
                        list re-orders its own contents as answers arrive, so those rows are not in it. */}
                    <div
                      ref={results}
                      className="max-h-[min(60vh,440px)] overflow-y-auto overscroll-contain p-2"
                    >
                      <Command.List>
                        {/* "Nothing found" only once there is an answer to say it about. */}
                        {(!search || search.status === 'idle') && (
                          <Command.Empty className="py-12 text-center text-body text-text-2">
                            {t('palette.empty', { query })}
                          </Command.Empty>
                        )}
                        {groups.map(({ key, name, list }) => (
                          <Command.Group
                            key={key}
                            value={key}
                            heading={name}
                            className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:text-text-2"
                          >
                            {list.map((it) => (
                              <Command.Item
                                key={it.id}
                                value={`${it.group}:${it.id}`}
                                disabled={it.disabled ?? false}
                                keywords={[
                                  it.label,
                                  ...(it.hint ? [it.hint] : []),
                                  ...(it.keywords ?? []),
                                ]}
                                onSelect={() => {
                                  onOpenChange(false);
                                  setQuery('');
                                  it.onRun();
                                }}
                                className="group flex h-11 cursor-default select-none items-center gap-3 rounded-control px-3 text-body data-[selected=true]:bg-primary-fill data-[selected=true]:text-on-primary"
                              >
                                {it.leading ?? (
                                  <span className="grid size-7 place-items-center rounded-control bg-surface-2 text-text-2 group-data-[selected=true]:bg-on-primary/20 group-data-[selected=true]:text-on-primary [&_svg]:size-4">
                                    {it.icon}
                                  </span>
                                )}
                                <span className="min-w-0 flex-1 truncate">{it.label}</span>
                                {it.hint && (
                                  <span className="max-w-[45%] truncate text-callout text-text-2 group-data-[selected=true]:text-on-primary">
                                    {it.hint}
                                  </span>
                                )}
                                {it.shortcut && <Kbd combo={it.shortcut} />}
                                <CornerDownLeft
                                  aria-hidden="true"
                                  className={cn('hidden size-4 group-data-[selected=true]:block')}
                                />
                              </Command.Item>
                            ))}
                          </Command.Group>
                        ))}
                      </Command.List>
                      {/* At the end, one row high, so what is above does not move. */}
                      {search?.status === 'loading' && (
                        <div
                          data-search-status="loading"
                          aria-hidden="true"
                          className="flex h-11 items-center gap-3 px-3"
                        >
                          <Skeleton className="size-7" />
                          <Skeleton className="h-3 w-48" rounded="xs" />
                        </div>
                      )}
                      {search?.status === 'error' && (
                        <div
                          data-search-status="error"
                          className="flex min-h-11 items-center gap-3 px-3 text-body"
                        >
                          <span className="min-w-0 flex-1 text-text-2">{search.labels.failed}</span>
                          <Button
                            variant="secondary"
                            size="sm"
                            // The button goes away as the search starts again: the focus goes back to
                            // the box first, or it would be left on the dialog, deaf to arrows and typing.
                            onClick={() => {
                              input.current?.focus();
                              search.onRetry();
                            }}
                            // Enter here presses this button, not the selected result.
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.stopPropagation();
                            }}
                          >
                            {search.labels.retry}
                          </Button>
                        </div>
                      )}
                    </div>
                    <div role="status" className="sr-only">
                      {search?.status === 'loading' && search.labels.loading}
                      {search?.status === 'error' && search.labels.failed}
                    </div>
                    {/* Key hints mean nothing to a finger. */}
                    <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-caption text-text-2 pointer-coarse:hidden">
                      <span className="flex items-center gap-1.5">
                        <Kbd combo="↑" />
                        <Kbd combo="↓" />
                        {t('palette.navigate')}
                      </span>
                      <span className="flex items-center gap-1.5">
                        <Kbd combo="enter" />
                        {t('palette.open')}
                      </span>
                      <span className="ml-auto flex items-center gap-1.5">
                        <Kbd combo="shift+?" />
                        {t('palette.shortcuts')}
                      </span>
                    </div>
                  </Command>
                </m.div>
              </D.Content>
            </div>
          </D.Portal>
        )}
      </AnimatePresence>
    </D.Root>
  );
}
