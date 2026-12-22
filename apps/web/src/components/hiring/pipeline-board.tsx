'use client';

import {
  Badge,
  BoardPage,
  Button,
  DecisionBar,
  EmptyState,
  Kanban,
  SearchField,
  Skeleton,
  Tag,
  toast,
  type KanbanMove,
} from '@solarhr/ui';
import { checkMove } from '@solarhr/module-recruitment/client';
import { AlertTriangle, CheckCircle2, Circle, Copy, Download, FileText, Sun } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { OfferCardBadge } from '../offers/offer-card-badge';
import { NoAccess } from './no-access';
import { ChoiceDialog, MessageDialog, RejectDialog, TagDialog } from './pipeline-dialogs';
import {
  downloadWorkbook,
  PIPELINE_PATHS,
  useCan,
  usePipelineErrorText,
  type RouterOutputs,
} from './pipeline-hooks';
import { usePollEvery } from '../../lib/user-activity';

type Board = RouterOutputs['pipeline']['board']['get'];
type Card = Board['cards'][number];

/** One card. Memoised so that dragging among 200 cards re-renders only what changed. */
const BoardCard = memo(function BoardCard({
  card,
  overlay,
  selected,
  selecting,
  offerStage,
  offerState,
}: {
  card: Card;
  overlay: boolean;
  selected: boolean;
  selecting: boolean;
  /** The card sits in the offer stage (the offer entry shows there). */
  offerStage: boolean;
  offerState: string | null;
}) {
  const t = useTranslations('pipeline.board');
  const ti = useTranslations('interviews.board');
  return (
    <div
      data-testid="board-card"
      data-application={card.applicationId}
      className={`flex flex-col gap-2 rounded-card border bg-surface p-3 text-left shadow-card ${selected ? 'border-accent' : 'border-border'}`}
    >
      <div className="flex items-start gap-2">
        {selecting && !overlay && (
          <span aria-hidden="true" className="-ml-0.5 mt-0.5 text-accent">
            {selected ? (
              <CheckCircle2 className="size-4" />
            ) : (
              <Circle className="size-4 text-text-3" />
            )}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-callout font-semibold">{card.fullName}</span>
          <span className="num block truncate text-caption text-text-2">{card.number}</span>
        </span>
        {card.hasResume && (
          <FileText aria-label={t('hasResume')} className="size-4 shrink-0 text-text-2" />
        )}
      </div>
      <p className="truncate text-caption text-text-2">
        {[
          card.totalExperienceYears != null
            ? t('years', { years: card.totalExperienceYears })
            : null,
          card.currentLocation,
          card.noticePeriodDays != null ? t('notice', { days: card.noticePeriodDays }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {card.solarExperience && (
          <Badge tone="positive" icon={<Sun aria-hidden="true" />}>
            {t('solar')}
          </Badge>
        )}
        {card.possibleDuplicate && (
          <Badge tone="warning" icon={<Copy aria-hidden="true" />}>
            {t('duplicate')}
          </Badge>
        )}
        {card.knockout.length > 0 && (
          <span title={ti('doesNotMeetList', { list: card.knockout.join('; ') })}>
            <Badge tone="warning" icon={<AlertTriangle aria-hidden="true" />}>
              {ti('doesNotMeet')}
            </Badge>
          </span>
        )}
        {card.tags.slice(0, 2).map((tag) => (
          <Tag key={tag.id} {...(tag.tint ? { tint: tag.tint as 1 } : {})}>
            {tag.name}
          </Tag>
        ))}
        {card.tags.length > 2 && <Tag>+{card.tags.length - 2}</Tag>}
        {(offerStage || offerState) && <OfferCardBadge state={offerState} />}
      </div>
      <p className="text-caption text-text-2">
        {card.sourceName} · {t('daysInStage', { days: card.daysInStage })}
        {card.rejectionReason ? ` · ${card.rejectionReason}` : ''}
      </p>
    </div>
  );
});

/** Hiring → one opening's pipeline: columns by stage, drag or keyboard to move, bulk bar on selection. */
export function PipelineBoard({ openingId }: { openingId: string }) {
  const t = useTranslations('pipeline.board');
  const router = useRouter();
  const errorText = usePipelineErrorText();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const ti = useTranslations('interviews.board');
  const [search, setSearch] = useState('');
  const [knockoutOnly, setKnockoutOnly] = useState(false);
  const deferredSearch = useDeferredValue(search.trim());
  const pollEvery = usePollEvery(30_000);
  const query = trpc.pipeline.board.get.useQuery(
    {
      openingId,
      ...(deferredSearch ? { search: deferredSearch } : {}),
      ...(knockoutOnly ? { knockout: true } : {}),
    },
    { retry: false, refetchOnWindowFocus: true, refetchInterval: pollEvery },
  );
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [reject, setReject] = useState<{ ids: string[]; stageId: string | null } | null>(null);
  const [dialog, setDialog] = useState<'move' | 'tag' | 'message' | null>(null);

  const data = query.data;
  const stageById = useMemo(() => new Map((data?.stages ?? []).map((s) => [s.id, s])), [data]);
  const cardById = useMemo(
    () => new Map((data?.cards ?? []).map((c) => [c.applicationId, c])),
    [data],
  );

  const items = useMemo(() => {
    const byStage: Record<string, Card[]> = {};
    for (const stage of data?.stages ?? []) byStage[stage.id] = [];
    for (const card of data?.cards ?? []) byStage[card.stageId]?.push(card);
    return byStage;
    // `revision` forces a fresh object so the board snaps back after a refused move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, revision]);

  // Offer stage: each card shows where its offer stands (from the offers module; scope applies there).
  const offerCardIds = useMemo(() => {
    const offerStages = new Set(
      (data?.stages ?? []).filter((s) => s.kind === 'offer').map((s) => s.id),
    );
    return (data?.cards ?? [])
      .filter((c) => offerStages.has(c.stageId))
      .map((c) => c.applicationId);
  }, [data]);
  const offerStates = trpc.offers.states.useQuery(
    { applicationIds: offerCardIds },
    { enabled: offerCardIds.length > 0 && can('offers.offer.read'), retry: false },
  );

  const refresh = useCallback(() => {
    setRevision((n) => n + 1);
    void utils.pipeline.board.get.invalidate({ openingId });
  }, [utils, openingId]);

  const move = trpc.pipeline.board.move.useMutation({
    onSuccess: () => {
      toast({ title: t('moved'), tone: 'positive' });
      refresh();
    },
    onError: (error) => {
      toast({ title: errorText(error), tone: 'negative' });
      refresh();
    },
  });
  const bulkMove = trpc.pipeline.bulk.move.useMutation();
  const bulkTag = trpc.pipeline.bulk.tag.useMutation();
  const exporter = trpc.pipeline.bulk.export.useMutation({
    onSuccess: (file) => downloadWorkbook(file.fileName, file.base64),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const onMove = (m: KanbanMove) => {
    const card = cardById.get(m.itemId);
    const from = stageById.get(m.from);
    const to = stageById.get(m.to);
    if (!card || !from || !to || m.from === m.to) {
      setRevision((n) => n + 1);
      return;
    }
    const verdict = checkMove({
      from: from.kind,
      to: to.kind,
      sameStage: false,
      hasReason: true,
    });
    if (!verdict.ok) {
      toast({ title: t(`refused.${verdict.code}`), tone: 'warning' });
      setRevision((n) => n + 1);
      return;
    }
    if (to.kind === 'rejected') {
      setReject({ ids: [card.applicationId], stageId: to.id });
      return;
    }
    move.mutate({
      applicationId: card.applicationId,
      toStageId: to.id,
      expectedVersion: card.version,
    });
  };

  const settleBulk = (results: { id: string; ok: boolean; error?: string | undefined }[]) => {
    const ok = results.filter((r) => r.ok).length;
    const failed = results.find((r) => !r.ok);
    toast({
      title: failed
        ? t('bulkPartial', { ok, total: results.length })
        : t('bulkDone', { count: ok }),
      tone: failed ? 'warning' : 'positive',
    });
    setSelected(new Set());
    refresh();
  };

  const confirmReject = async (reasonId: string, note: string) => {
    if (!reject) return;
    try {
      if (reject.ids.length === 1 && reject.stageId && selected.size === 0) {
        const card = cardById.get(reject.ids[0]!)!;
        await move.mutateAsync({
          applicationId: card.applicationId,
          toStageId: reject.stageId,
          reasonId,
          ...(note ? { note } : {}),
          expectedVersion: card.version,
        });
      } else {
        settleBulk(
          await bulkMove.mutateAsync({
            applicationIds: reject.ids,
            toKind: 'rejected',
            reasonId,
            ...(note ? { note } : {}),
          }),
        );
      }
      setReject(null);
    } catch {
      setReject(null);
    }
  };

  const onSelect = useCallback((id: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? '')) {
    return (
      <BoardPage header={{ title: t('title') }}>
        <div className="mx-auto max-w-(--container-content)">
          <NoAccess />
        </div>
      </BoardPage>
    );
  }
  const ids = [...selected];
  const movable = can('recruitment.pipeline.manage') && (data?.can.move ?? false);
  const stageOptions = (data?.stages ?? [])
    .filter((s) => s.kind !== 'hired' && s.kind !== 'rejected')
    .map((s) => ({ value: s.id, label: s.name }));

  return (
    <BoardPage
      header={{
        title: data ? t('titleFor', { title: data.opening.title }) : t('title'),
        subtitle: data ? t('subtitle', { count: data.cards.length }) : undefined,
        back: { href: PIPELINE_PATHS.opening(openingId), label: t('back') },
        actions: (
          <>
            <Button asChild>
              <Link href={PIPELINE_PATHS.candidates}>{t('allCandidates')}</Link>
            </Button>
            {data?.can.export && (
              <Button
                leading={<Download />}
                loading={exporter.isPending}
                onClick={() => exporter.mutate({ openingId })}
              >
                {t('export')}
              </Button>
            )}
          </>
        ),
      }}
      toolbar={
        <>
          <SearchField
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onValueChange={setSearch}
            className="w-64"
          />
          {(knockoutOnly || (data?.cards ?? []).some((c) => c.knockout.length > 0)) && (
            <Button
              aria-pressed={knockoutOnly}
              variant={knockoutOnly ? 'primary' : 'secondary'}
              onClick={() => setKnockoutOnly((on) => !on)}
            >
              {ti('filter')}
            </Button>
          )}
          {(movable || data?.can.tag || data?.can.message || data?.can.export) && (
            <Button
              aria-pressed={selecting}
              variant={selecting ? 'primary' : 'secondary'}
              onClick={() => {
                setSelecting((on) => !on);
                setSelected(new Set());
              }}
            >
              {selecting ? t('selectDone') : t('selectMode')}
            </Button>
          )}
          {selecting && <span className="text-callout text-text-2">{t('selectHint')}</span>}
          {data?.truncated && <Badge tone="warning">{t('truncated')}</Badge>}
        </>
      }
    >
      {query.isError && !['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? '') && (
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      {query.isLoading && (
        <div className="flex gap-3 px-4 md:px-8">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-96 w-64 shrink-0" rounded="card" />
          ))}
        </div>
      )}
      {data && data.cards.length === 0 && !deferredSearch && (
        <div className="mx-auto max-w-(--container-content)">
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </div>
      )}
      {data && (data.cards.length > 0 || deferredSearch) && (
        <div className="px-4 md:px-8" data-testid="pipeline-board">
          <Kanban<Card>
            label={t('boardLabel')}
            columns={data.stages.map((s) => ({
              id: s.id,
              title: s.name,
              ...(s.tint ? { tint: s.tint as 1 } : {}),
              emptyHint: t('emptyStage'),
            }))}
            items={items}
            getId={(c) => c.applicationId}
            getLabel={(c) => c.fullName}
            onMove={movable ? onMove : () => setRevision((n) => n + 1)}
            onOpen={(c) =>
              selecting
                ? onSelect(c.applicationId, !selected.has(c.applicationId))
                : router.push(PIPELINE_PATHS.candidate(c.candidateId, c.applicationId))
            }
            renderCard={(card, { overlay }) => (
              <BoardCard
                card={card}
                overlay={overlay}
                selected={selected.has(card.applicationId)}
                selecting={selecting}
                offerStage={
                  can('offers.offer.read') && stageById.get(card.stageId)?.kind === 'offer'
                }
                offerState={offerStates.data?.[card.applicationId]?.state ?? null}
              />
            )}
          />
          <p className="mt-2 text-caption text-text-2 max-md:hidden">{t('keyboardHint')}</p>
        </div>
      )}

      {selected.size > 0 && (
        <DecisionBar>
          <span className="num text-callout font-medium" role="status">
            {t('selected', { count: selected.size })}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {movable && (
              <>
                <Button size="sm" onClick={() => setDialog('move')}>
                  {t('bulk.move')}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setReject({ ids, stageId: null })}
                >
                  {t('bulk.reject')}
                </Button>
              </>
            )}
            {data?.can.tag && (
              <Button size="sm" onClick={() => setDialog('tag')}>
                {t('bulk.tag')}
              </Button>
            )}
            {data?.can.message && (
              <Button size="sm" onClick={() => setDialog('message')}>
                {t('bulk.message')}
              </Button>
            )}
            {data?.can.export && (
              <Button size="sm" onClick={() => exporter.mutate({ applicationIds: ids })}>
                {t('bulk.export')}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('bulk.clear')}
            </Button>
          </span>
        </DecisionBar>
      )}

      <RejectDialog
        open={reject !== null}
        onOpenChange={(open) => {
          if (!open) {
            setReject(null);
            setRevision((n) => n + 1);
          }
        }}
        count={reject?.ids.length ?? 0}
        pending={move.isPending || bulkMove.isPending}
        onConfirm={(reasonId, note) => void confirmReject(reasonId, note)}
      />
      <ChoiceDialog
        open={dialog === 'move'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('moveDialog.title', { count: ids.length })}
        label={t('moveDialog.label')}
        confirmLabel={t('moveDialog.confirm')}
        options={stageOptions}
        pending={bulkMove.isPending}
        onConfirm={(stageId) => {
          const stage = stageById.get(stageId);
          void bulkMove
            .mutateAsync({ applicationIds: ids, toStageId: stageId })
            .then((results) => {
              settleBulk(results);
              setDialog(null);
            })
            .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }));
          void stage;
        }}
      />
      <TagDialog
        open={dialog === 'tag'}
        onOpenChange={(open) => !open && setDialog(null)}
        pending={bulkTag.isPending}
        onConfirm={(tagIds) =>
          void bulkTag
            .mutateAsync({ applicationIds: ids, add: tagIds })
            .then(() => {
              toast({ title: t('tagged'), tone: 'positive' });
              setDialog(null);
              setSelected(new Set());
              refresh();
            })
            .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
        }
      />
      <MessageDialog
        open={dialog === 'message'}
        onOpenChange={(open) => !open && setDialog(null)}
        applicationIds={ids}
        onSent={() => {
          setSelected(new Set());
          refresh();
        }}
      />
    </BoardPage>
  );
}
