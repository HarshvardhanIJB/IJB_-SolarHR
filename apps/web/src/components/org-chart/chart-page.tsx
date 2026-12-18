'use client';

import {
  Badge,
  Banner,
  Button,
  Combobox,
  DatePicker,
  EmptyState,
  Page,
  PageHeader,
  SearchField,
  SegmentedControl,
  Skeleton,
  formatDate,
  toast,
  useInspector,
} from '@solarhr/ui';
import { buildTree, pathTo, type ChartNode } from '@solarhr/module-org/chart';
import {
  CircleHelp,
  Hourglass,
  List,
  Network,
  Snowflake,
  UserPlus,
  CalendarClock,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { LoadError } from '../load-error';
import { useCan, useErrorText } from '../org/hooks';
import { NoAccess } from '../org/no-access';
import { OrgSectionNav } from '../org/section-nav';
import { ChartCanvas, type ChartCanvasHandle } from './chart-canvas';
import { OrgOutline } from './outline';
import { ReparentSheet } from './reparent-sheet';
import { RequisitionDraftSheet } from './requisition-sheet';
import { SeatInspector } from './seat-inspector';
import type { SeatActions } from './seat-card';
import { usePollEvery } from '../../lib/user-activity';

type ViewMode = 'chart' | 'outline';

const readParam = (name: string): string | null =>
  typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get(name);

function writeParams(values: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === '') url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  window.history.replaceState(window.history.state, '', url);
}

const toggled = <T,>(set: ReadonlySet<T>, value: T): Set<T> => {
  const next = new Set(set);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  return next;
};

/** Organisation → Chart: the live org chart (and its outline) as of a date, with hire and line-change entry points. */
export function ChartPage() {
  const today = useOrgToday();
  const t = useTranslations('org.chart');
  const locale = useLocale();
  const errorText = useErrorText();
  const { can } = useCan();
  const inspector = useInspector();
  const utils = trpc.useUtils();
  const canvas = useRef<ChartCanvasHandle>(null);

  const [asOf, setAsOf] = useState('');
  const [mode, setMode] = useState<ViewMode | null>(null);
  const [collapsedSeats, setCollapsedSeats] = useState<ReadonlySet<string>>(new Set());
  const [collapsedDepartments, setCollapsedDepartments] = useState<ReadonlySet<string>>(new Set());
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [reparent, setReparent] = useState<{ seatId: string; targetId: string | null } | null>(
    null,
  );
  const [requisitionSeat, setRequisitionSeat] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [searchValue, setSearchValue] = useState<string | null>(null);

  // The date and the view live in the address, so a link shows what you saw.
  useEffect(() => {
    setAsOf(readParam('asOf') ?? '');
    const wanted = readParam('view');
    // On a phone the outline opens first (the hook still holds its server value here).
    const onPhone = window.matchMedia('(max-width: 767.98px)').matches;
    setMode(wanted === 'chart' || wanted === 'outline' ? wanted : onPhone ? 'outline' : 'chart');
  }, []);
  const changeMode = (next: ViewMode) => {
    setMode(next);
    writeParams({ view: next });
  };
  const changeAsOf = (next: string) => {
    setAsOf(next);
    writeParams({ asOf: next === today ? null : next });
  };

  const pollEvery = usePollEvery(20_000);
  const chart = trpc.org.chart.get.useQuery(asOf ? { asOf } : undefined, {
    retry: false,
    refetchInterval: pollEvery,
    refetchOnWindowFocus: true,
  });
  const nodes = chart.data?.nodes;
  const departments = chart.data?.departments;
  const tree = useMemo(() => (nodes ? buildTree(nodes) : null), [nodes]);
  const departmentName = useCallback(
    (id: string) => departments?.find((d) => d.id === id)?.name ?? '',
    [departments],
  );
  const canManage = can('org.position.manage');

  // ── selection follows the inspector ──
  const selectedId = inspector.current?.key ?? null;
  const selectedNode = nodes && selectedId ? nodes.find((n) => n.id === selectedId) : undefined;

  const confirmLine = trpc.org.positions.confirmLine.useMutation({
    onSuccess: () => {
      toast({ title: t('lineConfirmed'), tone: 'positive' });
      void utils.org.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  const actionsRef = useRef<SeatActions>(null as unknown as SeatActions);
  const stable: Pick<SeatActions, 'hire' | 'move' | 'confirmLine'> = useMemo(
    () => ({
      hire: (id) => actionsRef.current.hire(id),
      move: (id) => actionsRef.current.move(id),
      confirmLine: (id) => actionsRef.current.confirmLine(id),
    }),
    [],
  );

  const openSeat = useCallback(
    (id: string) => {
      const node = nodes?.find((n) => n.id === id);
      if (!node || !tree) return;
      const parent = node.parentId ? (tree.nodes.get(node.parentId) ?? null) : null;
      inspector.open({
        key: id,
        title: node.holderName ?? (node.vacant ? t('seat.vacant') : node.title),
        description: node.title,
        content: (
          <SeatInspector
            node={node}
            parent={parent}
            asOf={asOf || undefined}
            departmentName={departmentName(node.departmentId)}
            canManage={canManage}
            reportsCount={(tree.children.get(id) ?? []).length}
            actions={stable}
          />
        ),
      });
    },
    // `inspector.open` is stable; the rest changes what the panel shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes, tree, asOf, departmentName, canManage, stable, t],
  );

  // Keep an open inspector current when the data behind it changes (pending, confirmed, approved).
  const shownRef = useRef<string>('');
  useEffect(() => {
    if (!selectedNode) return;
    const signature = JSON.stringify([selectedNode, asOf, canManage]);
    if (shownRef.current === signature) return;
    shownRef.current = signature;
    openSeat(selectedNode.id);
  }, [selectedNode, asOf, canManage, openSeat]);

  const actions: SeatActions = useMemo(
    () => ({
      open: openSeat,
      hire: (id) => setRequisitionSeat(id),
      move: (id) => setReparent({ seatId: id, targetId: null }),
      confirmLine: (id) => confirmLine.mutate({ id }),
      toggle: (id) => {
        setCollapsedSeats((prev) => toggled(prev, id));
      },
    }),
    [openSeat, confirmLine],
  );
  actionsRef.current = actions;

  // ── search: expand what hides the seat, then pan, zoom and highlight ──
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reveal = useCallback(
    (id: string) => {
      if (!tree) return;
      const node = tree.nodes.get(id);
      if (!node) return;
      const above = pathTo(tree, id).slice(0, -1);
      setCollapsedSeats((prev) =>
        above.some((a) => prev.has(a))
          ? new Set([...prev].filter((p) => !above.includes(p)))
          : prev,
      );
      setCollapsedDepartments((prev) =>
        above.concat(id).some((a) => prev.has(tree.nodes.get(a)?.departmentId ?? ''))
          ? new Set(
              [...prev].filter(
                (d) => !above.concat(id).some((a) => tree.nodes.get(a)?.departmentId === d),
              ),
            )
          : prev,
      );
      setHighlightId(id);
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlightId(null), 6000);
      if (mode === 'chart') canvas.current?.focusSeat(id, { zoom: 1 });
      else {
        setTimeout(() => {
          document.querySelector<HTMLElement>(`[data-outline-id="${CSS.escape(id)}"]`)?.focus();
        }, 60);
      }
      setAnnouncement(
        t('announce.found', { title: node.title, holder: node.holderName ?? t('seat.vacant') }),
      );
    },
    [tree, mode, t],
  );
  useEffect(
    () => () => {
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    },
    [],
  );

  const searchOptions = useMemo(
    () =>
      (nodes ?? []).map((n) => ({
        value: n.id,
        label: n.holderName ?? `${n.title} (${t('seat.vacant')})`,
        hint: `${n.title} · ${departmentName(n.departmentId)}`,
        keywords: [n.code, n.title, departmentName(n.departmentId), n.gradeCode],
      })),
    [nodes, departmentName, t],
  );

  const counts = useMemo(() => {
    const list = (nodes ?? []).filter((n) => !n.context);
    return {
      seats: list.length,
      vacant: list.filter((n) => n.vacant).length,
      filled: list.filter((n) => n.holderPersonId !== null && n.status === 'active').length,
    };
  }, [nodes]);

  if (chart.isError && chart.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <OrgSectionNav />
        <NoAccess />
      </Page>
    );
  }

  const search = (
    <div className="w-full min-w-48 sm:w-64">
      <Combobox
        aria-label={t('search.label')}
        placeholder={t('search.placeholder')}
        searchPlaceholder={t('search.hint')}
        emptyText={t('search.empty')}
        options={searchOptions}
        value={searchValue}
        onValueChange={(id) => {
          // The box stays a search box: choosing the same seat twice finds it twice.
          if (id) reveal(id);
          setSearchValue(null);
        }}
      />
    </div>
  );

  return (
    <Page width="full" className="pb-6">
      <div className="mx-auto max-w-(--container-content)">
        <PageHeader
          title={t('title')}
          subtitle={
            chart.data
              ? t('subtitle', { seats: counts.seats, vacant: counts.vacant })
              : t('subtitleLoading')
          }
          meta={
            chart.data ? (
              <>
                <Badge tone="positive">{t('filled', { count: counts.filled })}</Badge>
                <Badge tone="accent" icon={<UserPlus aria-hidden="true" />}>
                  {t('vacant', { count: counts.vacant })}
                </Badge>
              </>
            ) : undefined
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-44">
                <DatePicker
                  clearable={false}
                  aria-label={`${t('asOf.label')}: ${formatDate(asOf || today, locale)}`}
                  value={asOf || today}
                  onValueChange={(v) => changeAsOf(v ?? today)}
                />
              </div>
              {asOf && asOf !== today && (
                <Button size="sm" onClick={() => changeAsOf(today)}>
                  {t('asOf.today')}
                </Button>
              )}
              {mode && (
                <SegmentedControl<ViewMode>
                  aria-label={t('view.label')}
                  value={mode}
                  onValueChange={changeMode}
                  options={[
                    {
                      value: 'chart',
                      label: t('view.chart'),
                      icon: <Network aria-hidden="true" />,
                    },
                    {
                      value: 'outline',
                      label: t('view.outline'),
                      icon: <List aria-hidden="true" />,
                    },
                  ]}
                />
              )}
            </div>
          }
        />
        <OrgSectionNav />
        {chart.isError && chart.error.data?.code !== 'FORBIDDEN' && (
          <LoadError query={chart} title={t('loadFailed')}>
            {errorText(chart.error)}
          </LoadError>
        )}
        {chart.data?.restricted && (
          <Banner tone="info" title={t('restrictedTitle')} className="mb-4">
            {t('restrictedBody')}
          </Banner>
        )}
      </div>

      {(!mode || chart.isLoading) && <Skeleton className="h-[60dvh] w-full" rounded="card" />}

      {nodes && nodes.length === 0 && (
        <div data-testid="chart-empty" className="mx-auto max-w-(--container-content)">
          <EmptyState illustration="org" title={t('empty.title')} description={t('empty.body')} />
        </div>
      )}

      {mode === 'chart' && nodes && nodes.length > 0 && departments && (
        <>
          <Legend />
          <ChartCanvas
            ref={canvas}
            nodes={nodes}
            departments={departments}
            collapsedSeats={collapsedSeats}
            collapsedDepartments={collapsedDepartments}
            onToggleSeat={(id) => setCollapsedSeats((prev) => toggled(prev, id))}
            onToggleDepartment={(id) => {
              setCollapsedDepartments((prev) => toggled(prev, id));
            }}
            selectedId={selectedId}
            highlightId={highlightId}
            canManage={canManage}
            onOpen={openSeat}
            onHire={(id) => setRequisitionSeat(id)}
            onMove={(id, targetId) => setReparent({ seatId: id, targetId: targetId ?? null })}
            onConfirmLine={(id) => confirmLine.mutate({ id })}
            onAnnounce={setAnnouncement}
            onEscape={() => inspector.close()}
            search={search}
            className="h-[calc(100dvh-380px)] min-h-[520px]"
          />
          <p className="mx-auto mt-3 max-w-(--container-content) text-callout text-text-2">
            {t('hint')}
          </p>
        </>
      )}

      {mode === 'outline' && nodes && nodes.length > 0 && departments && (
        <div className="mx-auto max-w-(--container-content)">
          <div className="mb-4 max-w-md">
            <SearchField
              aria-label={t('outlineFilter.label')}
              placeholder={t('outlineFilter.placeholder')}
              value={filter}
              onValueChange={setFilter}
            />
          </div>
          <OrgOutline
            nodes={nodes}
            departments={departments}
            collapsedSeats={collapsedSeats}
            selectedId={selectedId}
            highlightId={highlightId}
            canManage={canManage}
            query={filter}
            actions={actions}
            onEscape={() => inspector.close()}
          />
        </div>
      )}

      <div role="status" aria-live="polite" className="sr-only" data-testid="chart-announcer">
        {announcement}
      </div>

      {nodes && (
        <ReparentSheet
          seatId={reparent?.seatId ?? null}
          initialTargetId={reparent?.targetId ?? null}
          nodes={nodes}
          departmentName={departmentName}
          defaultDate={asOf || today}
          onClose={() => setReparent(null)}
        />
      )}
      <RequisitionDraftSheet
        seatId={requisitionSeat}
        asOf={asOf || undefined}
        onClose={() => setRequisitionSeat(null)}
      />
    </Page>
  );
}

function Legend() {
  const t = useTranslations('org.chart.legend');
  return (
    <ul
      aria-label={t('label')}
      className="mx-auto mb-3 flex max-w-(--container-content) flex-wrap items-center gap-x-4 gap-y-1 text-caption text-text-2"
    >
      <li className="inline-flex items-center gap-1.5">
        <UserPlus aria-hidden="true" className="size-3.5" />
        {t('vacant')}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <Snowflake aria-hidden="true" className="size-3.5" />
        {t('frozen')}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <CalendarClock aria-hidden="true" className="size-3.5" />
        {t('planned')}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <CircleHelp aria-hidden="true" className="size-3.5" />
        {t('inferred')}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <Hourglass aria-hidden="true" className="size-3.5" />
        {t('pending')}
      </li>
    </ul>
  );
}

export type { ChartNode };
