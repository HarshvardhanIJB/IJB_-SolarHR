'use client';

import { Check, CloudOff, LayoutGrid, List } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { Children, useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useControllableState } from '../lib/use-controllable';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';
import { SegmentedControl } from '../components/segmented-control';
import {
  Skeleton,
  SkeletonRow,
  SkeletonTable,
  SkeletonText,
  LoadingRegion,
} from '../components/skeleton';
import { Tabs, type TabItem } from '../components/tabs';
import { EmptyState, type EmptyStateProps } from '../components/empty-state';
import { Page, PageFrame, PageHeader, type PageHeaderProps, type PageProps } from './page';

/* ======================================================================================== Collection */
export interface CollectionPageProps {
  header: PageHeaderProps;
  /** Overrides the shell's register, as on `Page`. */
  register?: PageProps['register'];
  /** Table view (usually <DataTable>). */
  table: ReactNode;
  /** Optional card view; when present a Table/Cards switch appears. */
  cards?: ReactNode;
  defaultMode?: 'table' | 'cards';
  /** Controlled view, e.g. kept in the URL so it survives a reload. */
  mode?: 'table' | 'cards';
  onModeChange?: (mode: 'table' | 'cards') => void;
  /** Content above the collection (banners, stat tiles). */
  above?: ReactNode;
}

/** Collection: people, candidates, requests. Table or cards, saved views and filters live in the table. */
export function CollectionPage({
  header,
  register,
  table,
  cards,
  defaultMode = 'table',
  mode: modeProp,
  onModeChange,
  above,
}: CollectionPageProps) {
  const t = useUiT();
  const [mode, setMode] = useControllableState(modeProp, defaultMode, onModeChange);
  return (
    <Page register={register}>
      <PageHeader
        {...header}
        actions={
          <>
            {cards && (
              <SegmentedControl
                aria-label={t('patterns.viewMode')}
                size="sm"
                value={mode}
                onValueChange={setMode}
                options={[
                  {
                    value: 'table',
                    label: '',
                    icon: <List aria-hidden="true" />,
                    ariaLabel: t('patterns.tableView'),
                  },
                  {
                    value: 'cards',
                    label: '',
                    icon: <LayoutGrid aria-hidden="true" />,
                    ariaLabel: t('patterns.cardView'),
                  },
                ]}
              />
            )}
            {header.actions}
          </>
        }
      />
      {above && <div className="mb-6">{above}</div>}
      {mode === 'cards' && cards ? cards : table}
    </Page>
  );
}

/** Responsive card grid. */
export function CardGrid({
  children,
  className,
  min = 260,
}: {
  children: ReactNode;
  className?: string | undefined;
  min?: number;
}) {
  return (
    <div
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${min}px), 1fr))` }}
      className={cn('grid gap-3', className)}
    >
      {Children.toArray(children).map((child, i) => (
        <div key={i} className="min-w-0">
          {child}
        </div>
      ))}
    </div>
  );
}

/* ============================================================================================ Record */
export interface RecordPageProps {
  header: PageHeaderProps;
  /** Overrides the shell's register, as on `Page`. */
  register?: PageProps['register'];
  tabs: TabItem[];
  defaultTab?: string;
  /** Controlled tab, e.g. kept in the URL so it can be linked to. */
  tab?: string;
  onTabChange?: (value: string) => void;
  /** Tab panels: use <TabPanel value="…"> from Tabs. */
  children: ReactNode;
  /** Right column: timeline, approvals, key facts. */
  aside?: ReactNode;
  /** Pinned bar at the bottom (decision bar). */
  decisionBar?: ReactNode;
  /** Above the tabs, below the header: a failed refresh that leaves the record on screen. */
  notice?: ReactNode;
}

/** Record: compact header, one tab row, timeline on the right; optional pinned decision bar. */
export function RecordPage({
  header,
  register,
  tabs,
  defaultTab,
  tab,
  onTabChange,
  children,
  aside,
  decisionBar,
  notice,
}: RecordPageProps) {
  return (
    <Page register={register} className={cn(decisionBar && 'pb-32')}>
      <PageHeader {...header} />
      {notice && <div className="mb-6">{notice}</div>}
      <div
        className={cn(
          'grid grid-cols-[minmax(0,1fr)] gap-8',
          aside && 'lg:grid-cols-[minmax(0,1fr)_320px]',
        )}
      >
        <Tabs
          items={tabs}
          {...(tab !== undefined
            ? { value: tab }
            : { defaultValue: defaultTab ?? tabs[0]?.value ?? '' })}
          {...(onTabChange ? { onValueChange: onTabChange } : {})}
        >
          {children}
        </Tabs>
        {aside && (
          <aside className="flex flex-col gap-6 lg:sticky lg:top-20 lg:self-start">{aside}</aside>
        )}
      </div>
      {decisionBar && <DecisionBar>{decisionBar}</DecisionBar>}
    </Page>
  );
}

/** Bottom-pinned bar for the one decision on a record (advance / reject / offer). */
export function DecisionBar({
  children,
  className,
}: {
  children: ReactNode;
  className?: string | undefined;
}) {
  const spring = usePreset('smooth');
  return (
    <m.div
      initial={{ y: 80, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={spring}
      className={cn(
        'material fixed inset-x-3 bottom-[calc(72px+env(safe-area-inset-bottom))] z-20 mx-auto flex max-w-[760px] items-center gap-2 rounded-sheet border border-border p-2 pl-4 shadow-modal md:bottom-5',
        className,
      )}
    >
      {children}
    </m.div>
  );
}

/* ============================================================================================= Board */
export function BoardPage({
  header,
  register,
  children,
  toolbar,
}: {
  header: PageHeaderProps;
  /** Overrides the shell's register, as on `Page`. */
  register?: PageProps['register'];
  children: ReactNode;
  toolbar?: ReactNode;
}) {
  return (
    <Page width="full" register={register}>
      <div className="mx-auto max-w-(--container-content)">
        <PageHeader {...header} />
        {toolbar && <div className="mb-4 flex flex-wrap items-center gap-2">{toolbar}</div>}
      </div>
      {children}
    </Page>
  );
}

/* ============================================================================================ Wizard */
export interface WizardPageProps {
  header: PageHeaderProps;
  /** Overrides the shell's register, as on `Page`. */
  register?: PageProps['register'];
  stepper: ReactNode;
  /** Changes on each step; animates with direction. */
  stepKey: string;
  direction: 1 | -1;
  children: ReactNode;
  /** Live summary column. */
  summary?: ReactNode;
  /** Footer actions: Back (secondary) and Continue (primary). */
  footer: ReactNode;
}

/**
 * The footer wraps instead of overflowing: on a 360 px phone "Back" and a large "Submit
 * application" do not fit side by side, so the primary action moves above Back (wrap-reverse)
 * and stays on the right.
 */
export const WIZARD_FOOTER_CLASS =
  'flex flex-wrap-reverse items-center justify-between gap-2 border-t border-border px-5 py-4 md:px-8 ' +
  '[&>:last-child]:ml-auto';

/** The sticky header's height: a card whose top is above this line is hidden under it. */
const HEADER_PX = 80;

/** Scrolls a new step's top into view when the one before it left the page further down. */
export function revealStep(
  card: Pick<HTMLElement, 'getBoundingClientRect' | 'scrollIntoView'> | null,
) {
  if (card && card.getBoundingClientRect().top < HEADER_PX) card.scrollIntoView({ block: 'start' });
}

/** Wizard: stepper, one decision per step, live summary alongside. */
export function WizardPage({
  header,
  register,
  stepper,
  stepKey,
  direction,
  children,
  summary,
  footer,
}: WizardPageProps) {
  const spring = usePreset('smooth');
  const card = useRef<HTMLElement>(null);
  const shownStep = useRef(stepKey);
  // A new step starts at its top: the button just pressed belongs to the step that left.
  useEffect(() => {
    if (shownStep.current === stepKey) return;
    shownStep.current = stepKey;
    // Also when the new step has already taken the focus: focusing need not bring its top into view.
    revealStep(card.current);
    const at = document.activeElement;
    // Leave focus alone when the new step has already taken it, or it is elsewhere on the page.
    if (at && at !== document.body && !at.closest('footer')) return;
    [...(card.current?.querySelectorAll<HTMLElement>('[data-step]') ?? [])]
      .find((el) => el.dataset.step === stepKey)
      ?.focus({ preventScroll: true });
  }, [stepKey]);
  return (
    <Page register={register}>
      <PageHeader {...header} size="medium" />
      <div className="mb-6">{stepper}</div>
      <div className={cn('grid gap-6', summary && 'lg:grid-cols-[minmax(0,1fr)_380px]')}>
        <section
          ref={card}
          className="flex min-w-0 scroll-mt-20 flex-col rounded-card border border-border bg-surface"
        >
          <div className="relative min-h-[360px] overflow-hidden p-5 md:p-8">
            <AnimatePresence mode="popLayout" initial={false} custom={direction}>
              <m.div
                key={stepKey}
                data-step={stepKey}
                tabIndex={-1}
                className="outline-none"
                custom={direction}
                variants={{
                  enter: (d: number) => ({ opacity: 0, x: d * 24 }),
                  center: { opacity: 1, x: 0 },
                  exit: (d: number) => ({ opacity: 0, x: d * -24 }),
                }}
                initial="enter"
                animate="center"
                exit="exit"
                transition={spring}
              >
                {children}
              </m.div>
            </AnimatePresence>
          </div>
          <footer className={WIZARD_FOOTER_CLASS}>{footer}</footer>
        </section>
        {summary && <aside className="lg:sticky lg:top-20 lg:self-start">{summary}</aside>}
      </div>
    </Page>
  );
}

/* ========================================================================================= Dashboard */
export function TileGrid({
  children,
  className,
}: {
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div className={cn('grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4', className)}>
      {children}
    </div>
  );
}

/** Tile spanning columns in a TileGrid. */
export function Tile({
  span = 1,
  rows = 1,
  children,
  className,
}: {
  span?: 1 | 2 | 3 | 4;
  rows?: 1 | 2;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div
      className={cn(
        'min-w-0',
        span === 2 && 'sm:col-span-2',
        span === 3 && 'sm:col-span-2 xl:col-span-3',
        span === 4 && 'sm:col-span-2 xl:col-span-4',
        rows === 2 && 'xl:row-span-2',
        className,
      )}
    >
      {children}
    </div>
  );
}

/* ============================================================================================== Form */
export function FormSection({
  title,
  description,
  children,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
}) {
  return (
    <section
      className={cn(
        'grid gap-4 border-b border-border py-8 first:pt-0 last:border-0 md:grid-cols-[240px_minmax(0,1fr)] md:gap-10',
        className,
      )}
    >
      <div>
        <h2 className="text-headline">{title}</h2>
        {description && <p className="mt-1 text-callout text-text-2">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </section>
  );
}

export type AutosaveState = 'idle' | 'saving' | 'saved' | 'error';

/** "Saved ✓" indicator for autosaving forms. */
export function AutosaveStatus({
  state,
  className,
}: {
  state: AutosaveState;
  className?: string | undefined;
}) {
  const t = useUiT();
  const fade = usePreset('fade');
  const [visible, setVisible] = useState(state);
  useEffect(() => setVisible(state), [state]);
  return (
    <span
      role="status"
      aria-live="polite"
      className={cn('inline-flex h-6 items-center text-callout', className)}
    >
      <AnimatePresence mode="wait" initial={false}>
        {visible !== 'idle' && (
          <m.span
            key={visible}
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={fade}
            className="inline-flex items-center gap-1.5"
          >
            {visible === 'saving' && <span className="text-text-2">{t('form.saving')}</span>}
            {visible === 'saved' && (
              <span className="inline-flex items-center gap-1 text-positive-ink">
                <Check aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
                {t('form.saved')}
              </span>
            )}
            {visible === 'error' && (
              <span className="inline-flex items-center gap-1 text-negative-ink">
                <CloudOff aria-hidden="true" className="size-3.5" />
                {t('form.saveFailed')}
              </span>
            )}
          </m.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/* ===================================================================================== Empty / first */
export function FirstRun(props: EmptyStateProps) {
  return (
    <div className="rounded-card border border-border bg-surface px-6">
      <EmptyState {...props} />
    </div>
  );
}

/* =========================================================================================== Loading */
export function PageSkeleton({
  kind,
  label,
}: {
  kind: 'collection' | 'record' | 'dashboard' | 'board';
  label: string;
}) {
  return (
    <LoadingRegion label={label}>
      <PageFrame>
        {/* The page header's own two lines. */}
        <div className="mb-(--sh-header-gap) flex flex-col gap-[4px]">
          <Skeleton className="h-(--sh-page-title-lh) w-72 max-w-full" />
          <Skeleton className="h-[14px] w-48" rounded="xs" />
        </div>
        {kind === 'collection' && (
          <div className="rounded-card border border-border bg-surface">
            <SkeletonTable />
          </div>
        )}
        {kind === 'dashboard' && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton
                key={i}
                className={cn('h-36', i === 4 && 'sm:col-span-2 xl:row-span-2 xl:h-auto')}
                rounded="card"
              />
            ))}
          </div>
        )}
        {kind === 'record' && (
          <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="flex flex-col gap-4">
              <Skeleton className="h-10 w-full" />
              <SkeletonText lines={6} />
              <Skeleton className="h-48 w-full" rounded="card" />
            </div>
            <div className="flex flex-col gap-3">
              {Array.from({ length: 5 }, (_, i) => (
                <SkeletonRow key={i} />
              ))}
            </div>
          </div>
        )}
        {kind === 'board' && (
          <div className="flex gap-3 overflow-hidden">
            {Array.from({ length: 4 }, (_, c) => (
              <div
                key={c}
                className="flex w-[280px] shrink-0 flex-col gap-2 rounded-card bg-surface-2 p-2"
              >
                <Skeleton className="m-1 h-4 w-24" rounded="xs" />
                {Array.from({ length: 4 - (c % 3) }, (_, i) => (
                  <Skeleton key={i} className="h-24 w-full" rounded="card" />
                ))}
              </div>
            ))}
          </div>
        )}
      </PageFrame>
    </LoadingRegion>
  );
}
