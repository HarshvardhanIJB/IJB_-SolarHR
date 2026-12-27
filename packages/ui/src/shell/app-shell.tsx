'use client';

import {
  Bell,
  ChevronsLeft,
  ChevronsRight,
  Command as CommandIcon,
  Ellipsis,
  LogOut,
  Monitor,
  Moon,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup, m } from 'motion/react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useIsPhone } from '../lib/use-media-query';
import { useHotkey } from '../lib/use-hotkey';
import { onLeaveAsked, requestLeave } from '../lib/unsaved-changes';
import { usePreset } from '../motion/provider';
import { useThemeOptional, type ThemePreference } from '../theme/theme-provider';
import { useUiT } from '../i18n/use-ui-t';
import { Avatar } from '../components/avatar';
import { CountBadge } from '../components/badge';
import { Button, IconButton } from '../components/button';
import { CommandPalette, type CommandItem } from '../components/command-palette';
import { Dialog, DialogContent } from '../components/dialog';
import { Kbd } from '../components/kbd';
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '../components/menu';
import { Popover, PopoverContent, PopoverTrigger } from '../components/popover';
import { Sheet, SheetContent } from '../components/sheet';
import { Tooltip } from '../components/tooltip';
import { Toaster } from '../components/toast';
import { Logo } from './logo';
import { HEADER_END_ID } from '../patterns/page';
import { ShellProvider, useShell } from './shell-context';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  icon: ReactNode;
  /** Unread/attention count. */
  badge?: number;
  /** Sequence shortcut, e.g. "g h". */
  shortcut?: string;
  /** Match nested paths as active (default true). */
  matchPrefix?: boolean;
}

export interface NavSection {
  id: string;
  label?: string;
  items: NavItem[];
}

export interface ShellNotification {
  id: string;
  title: string;
  body?: string;
  time: string;
  unread?: boolean;
  href?: string;
}

export interface AppShellProps {
  /** Sidebar sections. Pass only what the signed-in role can use. */
  nav: NavSection[];
  /** Phone tab bar: up to 4 primary items; the rest go under "More". */
  primaryNavIds?: string[];
  user: { name: string; role: string; photo?: string };
  /** Extra palette commands (people, candidates, actions). Navigation commands are added automatically. */
  commands?: CommandItem[];
  notifications?: ShellNotification[];
  onSignOut?: () => void;
  brandLabel?: string;
  children: ReactNode;
  /** Shown at the bottom of the sidebar (e.g. organisation switcher). */
  sidebarFooter?: ReactNode;
}

/**
 * HR app shell: translucent sidebar (collapsible to icons), top bar with shrinking title, ⌘K,
 * notifications, profile; inspector on the right; bottom tab bar on phones.
 */
export function AppShell(props: AppShellProps) {
  return (
    <ShellProvider>
      <ShellFrame {...props} />
    </ShellProvider>
  );
}

function isActive(pathname: string, item: NavItem) {
  if (item.matchPrefix === false) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(item.href + '/');
}

function ShellFrame({
  nav,
  primaryNavIds,
  user,
  commands = [],
  notifications = [],
  onSignOut,
  brandLabel,
  children,
  sidebarFooter,
}: AppShellProps) {
  const shell = useShell();
  const t = useUiT();
  const router = useRouter();
  const allItems = useMemo(() => nav.flatMap((s) => s.items), [nav]);

  // A page change from the palette or the shell's own navigation starts the tab order afresh, so
  // the first Tab is "Skip to content", wherever focus was left. So does any other change that
  // leaves focus nowhere.
  const pathname = usePathname();
  const tabStart = useRef<HTMLSpanElement>(null);
  const shownPath = useRef(pathname);
  const fromShell = useRef(false);
  useEffect(() => {
    // Anything the person does before the page arrives means they have moved on.
    const moved = () => {
      fromShell.current = false;
    };
    window.addEventListener('keydown', moved, true);
    window.addEventListener('pointerdown', moved, true);
    return () => {
      window.removeEventListener('keydown', moved, true);
      window.removeEventListener('pointerdown', moved, true);
    };
  }, []);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    const asked = fromShell.current;
    fromShell.current = false;
    const at = document.activeElement;
    const lost =
      !at || at === document.body || !!at.closest('[data-state="closed"][role="dialog"]');
    // Focus the new page took for itself (a field, an open sheet) is left where it is.
    const taken = !!at?.closest('main#main') || !!at?.closest('[data-state="open"][role="dialog"]');
    if (lost || (asked && !taken)) tabStart.current?.focus({ preventScroll: true });
  }, [pathname]);
  const go = (href: string) =>
    requestLeave(() => {
      fromShell.current = true;
      router.push(href);
    });

  useHotkey('mod+k', () => shell.setPaletteOpen(!shell.paletteOpen), { allowInInputs: true });
  useHotkey('shift+?', () => shell.setShortcutsOpen(true));
  useHotkey('mod+\\', () => shell.setSidebarCollapsed(!shell.sidebarCollapsed));
  useHotkey(
    allItems.filter((i) => i.shortcut).map((i) => i.shortcut as string),
    (_e, combo) => {
      const hit = allItems.find((i) => i.shortcut === combo);
      if (hit) go(hit.href);
    },
  );

  const navCommands: CommandItem[] = allItems.map((i) => ({
    id: `nav-${i.id}`,
    label: i.label,
    group: t('palette.goTo'),
    icon: i.icon,
    ...(i.shortcut ? { shortcut: i.shortcut } : {}),
    onRun: () => go(i.href),
  }));

  return (
    <div
      className="flex min-h-dvh bg-bg text-text"
      // Sidebar, top bar, tab bar, "More" and notification links.
      onClickCapture={(e) => {
        const link = (e.target as Element).closest('a[href]');
        if (link?.closest('[data-sh-chrome], [data-sh-nav]')) fromShell.current = true;
      }}
    >
      {/* Hold first paint until the page header is parsed, so title and chrome appear together
          (one paint, no late LCP). React hoists this into <head>. */}
      <link rel="expect" href={`#${HEADER_END_ID}`} {...{ blocking: 'render' }} />
      <span ref={tabStart} tabIndex={-1} className="sr-only outline-none" />
      <a
        href="#main"
        className="sr-only z-[100] rounded-control bg-surface px-3 py-2 shadow-popover focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        {t('shell.skipToContent')}
      </a>
      <Sidebar nav={nav} brandLabel={brandLabel} footer={sidebarFooter} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          user={user}
          notifications={notifications}
          onSignOut={onSignOut}
          brandLabel={brandLabel}
        />
        <main
          id="main"
          tabIndex={-1}
          className="min-w-0 flex-1 pb-[calc(76px+env(safe-area-inset-bottom))] outline-none md:pb-0"
        >
          {children}
        </main>
      </div>
      <Inspector />
      <TabBar nav={allItems} primaryIds={primaryNavIds} />
      <CommandPalette
        open={shell.paletteOpen}
        onOpenChange={shell.setPaletteOpen}
        items={[...commands, ...navCommands].map((c) => ({
          ...c,
          onRun: () => {
            fromShell.current = true;
            c.onRun();
          },
        }))}
        groupOrder={[
          t('palette.suggested'),
          t('palette.actions'),
          t('palette.people'),
          t('palette.goTo'),
        ]}
      />
      <ShortcutsDialog nav={allItems} />
      <Toaster />
    </div>
  );
}

/* ------------------------------------------------------------------------------------ Sidebar */
function Sidebar({
  nav,
  brandLabel,
  footer,
}: {
  nav: NavSection[];
  brandLabel: string | undefined;
  footer: ReactNode;
}) {
  const shell = useShell();
  const pathname = usePathname();
  const t = useUiT();
  const spring = usePreset('snappy');
  const collapsed = shell.sidebarCollapsed;
  return (
    <aside
      data-sh-chrome
      aria-label={t('shell.navigation')}
      style={{ viewTransitionName: 'sh-sidebar' }}
      className={cn(
        'material sticky top-0 z-30 hidden h-dvh shrink-0 flex-col border-r border-border md:flex',
        collapsed ? 'w-[68px]' : 'w-(--container-sidebar)',
      )}
    >
      <div className={cn('flex h-14 items-center', collapsed ? 'justify-center' : 'px-4')}>
        <Link
          href="/"
          className="rounded-control focus-visible:outline-2 focus-visible:outline-accent"
          aria-label={brandLabel ?? 'SolarHR'}
        >
          <Logo collapsed={collapsed} {...(brandLabel ? { label: brandLabel } : {})} />
        </Link>
      </div>
      <nav className="scrollbar-none flex-1 overflow-y-auto px-3 pb-3">
        <LayoutGroup id="sidebar">
          {nav.map((section) => (
            <div key={section.id} className="mb-3">
              {section.label && !collapsed && (
                <p className="px-2.5 pb-1 pt-3 text-caption text-text-2">{section.label}</p>
              )}
              {section.label && collapsed && (
                <div className="mx-2 my-2 h-px bg-border" aria-hidden="true" />
              )}
              <ul className="flex flex-col gap-0.5">
                {section.items.map((item) => {
                  const active = isActive(pathname, item);
                  const link = (
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      aria-label={collapsed ? item.label : undefined}
                      className={cn(
                        'group relative flex h-9 items-center gap-3 rounded-control text-body outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent',
                        collapsed ? 'justify-center' : 'px-2.5',
                        active
                          ? 'font-medium text-text'
                          : 'text-text-2 hover:bg-hover hover:text-text',
                      )}
                    >
                      {active && (
                        <m.span
                          layoutId="nav-active"
                          transition={spring}
                          className="absolute inset-0 rounded-control bg-pressed"
                        />
                      )}
                      <span
                        className={cn('relative z-10 [&_svg]:size-[18px]', active && 'text-accent')}
                      >
                        {item.icon}
                      </span>
                      {!collapsed && (
                        <span className="relative z-10 flex-1 truncate">{item.label}</span>
                      )}
                      {!collapsed && item.badge ? (
                        <CountBadge count={item.badge} tone="accent" className="relative z-10" />
                      ) : null}
                      {collapsed && item.badge ? (
                        <span
                          aria-hidden="true"
                          className="absolute right-2 top-1.5 size-2 rounded-full bg-accent"
                        />
                      ) : null}
                    </Link>
                  );
                  return (
                    <li key={item.id}>
                      {collapsed ? (
                        <Tooltip content={item.label} side="right">
                          {link}
                        </Tooltip>
                      ) : (
                        link
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </LayoutGroup>
      </nav>
      <div
        className={cn(
          'flex flex-col gap-2 border-t border-border p-3',
          collapsed && 'items-center',
        )}
      >
        {!collapsed && footer}
        <IconButton
          size="sm"
          label={collapsed ? t('shell.expandSidebar') : t('shell.collapseSidebar')}
          shortcut="mod+\"
          icon={collapsed ? <ChevronsRight /> : <ChevronsLeft />}
          onClick={() => shell.setSidebarCollapsed(!collapsed)}
          className={cn(!collapsed && 'self-end')}
        />
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------------------------ Top bar */
function TopBar({
  user,
  notifications,
  onSignOut,
  brandLabel,
}: {
  user: AppShellProps['user'];
  notifications: ShellNotification[];
  onSignOut: (() => void) | undefined;
  brandLabel: string | undefined;
}) {
  const shell = useShell();
  const t = useUiT();
  const theme = useThemeOptional();
  const fade = usePreset('fade');
  const unread = notifications.filter((n) => n.unread).length;
  const [bellOpen, setBellOpen] = useState(false);
  useEffect(() => onLeaveAsked(() => setBellOpen(false)), []);

  return (
    <header
      data-sh-chrome
      style={{ viewTransitionName: 'sh-topbar' }}
      className="material sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border px-4 md:px-6"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {!shell.titleCollapsed && (
          <Link href="/" aria-label={brandLabel ?? 'SolarHR'} className="md:hidden">
            <Logo collapsed />
          </Link>
        )}
        <AnimatePresence initial={false}>
          {shell.titleCollapsed && shell.compactTitle && (
            <m.p
              key="title"
              aria-hidden="true"
              className="truncate text-headline"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={fade}
            >
              {shell.compactTitle}
            </m.p>
          )}
        </AnimatePresence>
      </div>
      <IconButton
        label={t('shell.search')}
        icon={<Search />}
        onClick={() => shell.setPaletteOpen(true)}
        className="md:hidden"
      />
      <button
        type="button"
        onClick={() => shell.setPaletteOpen(true)}
        className="hidden h-8 w-64 md:flex items-center gap-2 rounded-control border border-border bg-surface/60 px-2.5 text-callout text-text-2 transition-colors duration-150 hover:border-border-strong hover:text-text lg:w-80"
      >
        <Search aria-hidden="true" className="size-4" />
        <span className="flex-1 text-left">{t('shell.searchPlaceholder')}</span>
        <Kbd combo="mod+k" />
      </button>
      <Popover open={bellOpen} onOpenChange={setBellOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            className="relative w-9 px-0"
            aria-label={
              unread ? t('shell.notificationsUnread', { count: unread }) : t('shell.notifications')
            }
          >
            <Bell aria-hidden="true" />
            {unread > 0 && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute -right-1.5 -top-1.5 size-2 rounded-full bg-negative ring-2 ring-surface"
              />
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[min(380px,calc(100vw-24px))] p-0">
          <div className="flex items-center justify-between border-b border-border px-4 py-3">
            <p className="text-headline">{t('shell.notifications')}</p>
            {unread > 0 && <CountBadge count={unread} tone="accent" />}
          </div>
          <ul data-sh-nav className="max-h-96 overflow-y-auto overscroll-contain p-1.5">
            {notifications.length === 0 && (
              <li className="px-3 py-8 text-center text-callout text-text-2">
                {t('shell.noNotifications')}
              </li>
            )}
            {notifications.map((n) => (
              <li key={n.id}>
                {n.href ? (
                  <Link
                    href={n.href}
                    onClick={() => setBellOpen(false)}
                    className="flex gap-3 rounded-card px-3 py-2.5 hover:bg-hover"
                  >
                    <NotificationBody n={n} />
                  </Link>
                ) : (
                  <div className="flex gap-3 rounded-card px-3 py-2.5">
                    <NotificationBody n={n} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </PopoverContent>
      </Popover>
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <Avatar name={user.name} src={user.photo} size="sm" decorative />
            <span className="sr-only">{t('shell.profile', { name: user.name })}</span>
          </button>
        </MenuTrigger>
        <MenuContent className="w-60">
          <div className="flex items-center gap-3 px-2 py-2">
            <Avatar name={user.name} src={user.photo} size="md" decorative />
            <div className="min-w-0">
              <p className="truncate text-body font-medium">{user.name}</p>
              <p className="truncate text-callout text-text-2">{user.role}</p>
            </div>
          </div>
          {theme && (
            <>
              <MenuSeparator />
              <MenuLabel>{t('shell.appearance')}</MenuLabel>
              <MenuRadioGroup
                value={theme.preference}
                onValueChange={(v) => theme.setPreference(v as ThemePreference)}
              >
                <MenuRadioItem value="light">
                  <Sun aria-hidden="true" /> {t('shell.light')}
                </MenuRadioItem>
                <MenuRadioItem value="dark">
                  <Moon aria-hidden="true" /> {t('shell.dark')}
                </MenuRadioItem>
                <MenuRadioItem value="system">
                  <Monitor aria-hidden="true" /> {t('shell.system')}
                </MenuRadioItem>
              </MenuRadioGroup>
            </>
          )}
          <MenuSeparator />
          <MenuItem
            icon={<CommandIcon />}
            shortcut="shift+?"
            onSelect={() => shell.setShortcutsOpen(true)}
          >
            {t('shell.shortcuts')}
          </MenuItem>
          {onSignOut && (
            <MenuItem icon={<LogOut />} onSelect={() => requestLeave(onSignOut)}>
              {t('shell.signOut')}
            </MenuItem>
          )}
        </MenuContent>
      </Menu>
    </header>
  );
}

function NotificationBody({ n }: { n: ShellNotification }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'mt-1.5 size-2 shrink-0 rounded-full',
          n.unread ? 'bg-accent' : 'bg-transparent',
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium">{n.title}</span>
        {n.body && <span className="block text-callout text-text-2">{n.body}</span>}
        <span className="num block text-caption text-text-2">{n.time}</span>
      </span>
    </>
  );
}

function isInOverlay(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]',
    )
  );
}

/* ---------------------------------------------------------------------------------- Inspector */
function Inspector() {
  const shell = useShell();
  const phone = useIsPhone();
  const t = useUiT();
  const spring = usePreset('smooth');
  const fade = usePreset('fade');
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const open = !!shell.inspector;

  useEffect(() => {
    if (open && !phone) {
      returnFocus.current ??= document.activeElement as HTMLElement | null;
      requestAnimationFrame(() => panel.current?.focus());
    }
    if (!open && returnFocus.current) {
      returnFocus.current.focus?.();
      returnFocus.current = null;
    }
  }, [open, phone, shell.inspector?.key]);

  // An open overlay or menu takes Escape for itself; the panel under it stays.
  useHotkey('escape', (e) => !isInOverlay(e.target) && shell.closeInspector(), {
    enabled: open && !phone,
    allowInInputs: true,
    preventDefault: false,
  });

  if (phone) {
    return (
      <Sheet open={open} onOpenChange={(o) => !o && shell.closeInspector()}>
        {shell.inspector && (
          <SheetContent
            title={shell.inspector.title}
            {...(shell.inspector.description ? { description: shell.inspector.description } : {})}
            {...(shell.inspector.actions ? { actions: shell.inspector.actions } : {})}
          >
            {shell.inspector.content}
          </SheetContent>
        )}
      </Sheet>
    );
  }

  return (
    <AnimatePresence>
      {open && shell.inspector && (
        <>
          <m.div
            key="dim"
            aria-hidden="true"
            className="pointer-events-none fixed inset-0 z-30 bg-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={fade}
          />
          <m.aside
            key="inspector"
            ref={panel}
            tabIndex={-1}
            role="complementary"
            aria-label={
              typeof shell.inspector.title === 'string'
                ? shell.inspector.title
                : t('shell.inspector')
            }
            initial={{ x: '105%' }}
            animate={{ x: 0 }}
            exit={{ x: '105%' }}
            transition={spring}
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={{ left: 0, right: 0.5 }}
            onDragEnd={(_, info) =>
              (info.offset.x > 120 || info.velocity.x > 600) && shell.closeInspector()
            }
            className="material fixed bottom-2 right-2 top-[64px] z-40 flex w-[min(var(--container-inspector),calc(100vw-16px))] flex-col rounded-sheet border border-border shadow-modal outline-none"
          >
            <header className="flex items-start gap-2 px-5 pb-2 pt-4">
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-headline">{shell.inspector.title}</h2>
                {shell.inspector.description && (
                  <p className="text-callout text-text-2">{shell.inspector.description}</p>
                )}
              </div>
              {shell.inspector.actions}
              <IconButton
                size="sm"
                label={t('close')}
                shortcut="esc"
                icon={<X />}
                onClick={shell.closeInspector}
              />
            </header>
            <m.div
              key={shell.inspector.key}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={fade}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {shell.inspector.content}
            </m.div>
          </m.aside>
        </>
      )}
    </AnimatePresence>
  );
}

/* ------------------------------------------------------------------------------------ Tab bar */
function TabBar({ nav, primaryIds }: { nav: NavItem[]; primaryIds: string[] | undefined }) {
  const pathname = usePathname();
  const t = useUiT();
  const spring = usePreset('snappy');
  const [more, setMore] = useState(false);
  const badgeId = useId();
  const primary = (
    primaryIds
      ? primaryIds.map((id) => nav.find((n) => n.id === id)).filter(Boolean)
      : nav.slice(0, 4)
  ) as NavItem[];
  const rest = nav.filter((n) => !primary.includes(n));
  const moreActive = rest.some((n) => isActive(pathname, n));
  // The unsaved-changes guard takes over a link's click, so it says when to close the sheet.
  useEffect(() => onLeaveAsked(() => setMore(false)), []);
  return (
    <>
      <nav
        data-sh-chrome
        aria-label={t('shell.navigation')}
        style={{ viewTransitionName: 'sh-tabbar' }}
        className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="grid h-[60px] grid-cols-5">
          {primary.map((item) => {
            const active = isActive(pathname, item);
            return (
              <li key={item.id}>
                <Link
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  aria-describedby={item.badge ? `${badgeId}-${item.id}` : undefined}
                  className={cn(
                    'relative flex h-full min-w-0 flex-col items-center justify-center gap-0.5 text-caption',
                    active ? 'text-accent-ink' : 'text-text-2',
                  )}
                >
                  <m.span
                    whileTap={{ scale: 0.85 }}
                    transition={spring}
                    className="relative [&_svg]:size-[22px]"
                  >
                    {item.icon}
                    {item.badge ? (
                      <span
                        aria-hidden="true"
                        className="absolute -right-1 -top-0.5 size-2 rounded-full bg-negative"
                      />
                    ) : null}
                  </m.span>
                  <span className="max-w-full truncate px-0.5">{item.label}</span>
                </Link>
                {item.badge ? (
                  <span id={`${badgeId}-${item.id}`} className="sr-only">
                    {t('shell.unread', { count: item.badge })}
                  </span>
                ) : null}
              </li>
            );
          })}
          <li>
            <button
              type="button"
              onClick={() => setMore(true)}
              className={cn(
                'flex h-full w-full flex-col items-center justify-center gap-0.5 text-caption',
                moreActive ? 'text-accent-ink' : 'text-text-2',
              )}
            >
              <Ellipsis aria-hidden="true" className="size-[22px]" />
              {t('shell.more')}
            </button>
          </li>
        </ul>
      </nav>
      <Sheet open={more} onOpenChange={setMore}>
        <SheetContent title={t('shell.more')}>
          <ul data-sh-nav className="flex flex-col gap-1">
            {rest.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.href}
                  onClick={() => setMore(false)}
                  aria-current={isActive(pathname, item) ? 'page' : undefined}
                  className="flex h-12 items-center gap-3 rounded-card px-3 text-body hover:bg-hover aria-[current=page]:bg-pressed aria-[current=page]:font-medium [&_svg]:size-5 [&_svg]:text-text-2"
                >
                  {item.icon}
                  <span className="flex-1">{item.label}</span>
                  {item.badge ? <CountBadge count={item.badge} tone="accent" /> : null}
                </Link>
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>
    </>
  );
}

/* --------------------------------------------------------------------------- Shortcuts dialog */
function ShortcutsDialog({ nav }: { nav: NavItem[] }) {
  const shell = useShell();
  const t = useUiT();
  const rows: [string, string][] = [
    ['mod+k', t('shortcuts.palette')],
    ['shift+?', t('shortcuts.help')],
    ['mod+\\', t('shortcuts.sidebar')],
    ['esc', t('shortcuts.close')],
    ['j', t('shortcuts.nextRow')],
    ['k', t('shortcuts.prevRow')],
    ['x', t('shortcuts.selectRow')],
    ['enter', t('shortcuts.openRow')],
  ];
  return (
    <Dialog open={shell.shortcutsOpen} onOpenChange={shell.setShortcutsOpen}>
      <DialogContent title={t('shortcuts.title')} size="md">
        <div className="grid gap-6 sm:grid-cols-2">
          <section>
            <h3 className="mb-2 text-caption text-text-2">{t('shortcuts.general')}</h3>
            <dl className="flex flex-col gap-2">
              {rows.map(([k, label]) => (
                <div key={k} className="flex items-center justify-between gap-3">
                  <dt className="text-body">{label}</dt>
                  <dd>
                    <Kbd combo={k} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          <section>
            <h3 className="mb-2 text-caption text-text-2">{t('shortcuts.goTo')}</h3>
            <dl className="flex flex-col gap-2">
              {nav
                .filter((n) => n.shortcut)
                .map((n) => (
                  <div key={n.id} className="flex items-center justify-between gap-3">
                    <dt className="text-body">{n.label}</dt>
                    <dd className="flex gap-1">
                      {n.shortcut?.split(' ').map((k, i) => (
                        <Kbd key={i} combo={k} />
                      ))}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
