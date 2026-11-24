'use client';

import { Command } from 'cmdk';
import { CornerDownLeft, Search } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { Dialog as D } from 'radix-ui';
import { useMemo, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { MODAL_SCALE } from '../motion/presets';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { rankCommand, scoreCommand } from './command-score';
import { Kbd } from './kbd';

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
}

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

  const groups = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const it of items) map.set(it.group, [...(map.get(it.group) ?? []), it]);
    const names = [...map.keys()].sort((a, b) => {
      const ia = groupOrder.indexOf(a);
      const ib = groupOrder.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    return names.map((n) => [n, map.get(n) ?? []] as const);
  }, [items, groupOrder]);

  // Each item's place in the list as shown (groups in order, then items as given): equal scores keep it.
  const positions = useMemo(() => {
    const map = new Map<string, number>();
    for (const [, list] of groups) for (const it of list) map.set(`${it.group}:${it.id}`, map.size);
    return map;
  }, [groups]);
  // cmdk hands the filter the item's value (used here only as a key for its place) and its keywords,
  // whose first entry is the label and the rest the hint and keywords: the matching never reads the value.
  const filter = useMemo(
    () => (value: string, search: string, keywords?: string[]) => {
      const [label = '', ...others] = keywords ?? [];
      return rankCommand(scoreCommand(search, { label, others }), positions.get(value) ?? 0);
    },
    [positions],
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
                className="fixed inset-0 z-[70] bg-scrim-modal backdrop-blur-[6px]"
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
                  exit={{ opacity: 0, scale: MODAL_SCALE, transition: { duration: 0.12 } }}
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
                        value={query}
                        onValueChange={setQuery}
                        placeholder={placeholder ?? t('palette.placeholder')}
                        className="h-14 flex-1 bg-transparent text-headline font-normal outline-none placeholder:text-text-3"
                      />
                      <Kbd combo="esc" />
                    </div>
                    <Command.List className="max-h-[min(60vh,440px)] overflow-y-auto overscroll-contain p-2">
                      <Command.Empty className="py-12 text-center text-body text-text-2">
                        {t('palette.empty', { query })}
                      </Command.Empty>
                      {groups.map(([name, list]) => (
                        <Command.Group
                          key={name}
                          heading={name}
                          className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-caption [&_[cmdk-group-heading]]:text-text-2"
                        >
                          {list.map((it) => (
                            <Command.Item
                              key={it.id}
                              value={`${it.group}:${it.id}`}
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
                              className="group flex h-11 cursor-default select-none items-center gap-3 rounded-card px-3 text-body data-[selected=true]:bg-accent-fill data-[selected=true]:text-on-accent"
                            >
                              {it.leading ?? (
                                <span className="grid size-7 place-items-center rounded-control bg-surface-2 text-text-2 group-data-[selected=true]:bg-on-accent/20 group-data-[selected=true]:text-on-accent [&_svg]:size-4">
                                  {it.icon}
                                </span>
                              )}
                              <span className="min-w-0 flex-1 truncate">{it.label}</span>
                              {it.hint && (
                                <span className="hidden truncate text-callout text-text-2 group-data-[selected=true]:text-on-accent sm:block">
                                  {it.hint}
                                </span>
                              )}
                              {it.shortcut && (
                                <Kbd
                                  combo={it.shortcut}
                                  className="group-data-[selected=true]:opacity-80"
                                />
                              )}
                              <CornerDownLeft
                                aria-hidden="true"
                                className={cn('hidden size-4 group-data-[selected=true]:block')}
                              />
                            </Command.Item>
                          ))}
                        </Command.Group>
                      ))}
                    </Command.List>
                    <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-caption text-text-2">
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
