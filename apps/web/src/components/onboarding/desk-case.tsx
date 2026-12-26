'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Page,
  PageHeader,
  Skeleton,
  Timeline,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Check, ExternalLink, FileText, PencilLine, RotateCcw, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../hiring/no-access';
import { KIT_PATHS } from './kit-shared';
import { LoadError } from '../load-error';
import { ReasonDialog } from '../org/reason-dialog';
import { StatusBadge } from './fields';
import {
  caseTone,
  ONBOARDING_PATHS,
  useOnboardingError,
  useT,
  type DeskCase,
  type DeskItem,
} from './hooks';
import { SectionData } from './section-data';
import { JoiningLinks } from '../joining/entry';

/*
 * The verification desk (ONB-07): a case with its items on the left and, for the item chosen, the
 * document beside the data the candidate entered. Keys: J and K move between items, A accepts, R sends
 * back with a reason, O records "original seen". Whoever entered an item cannot accept it, and identity
 * numbers and bank accounts are decided through the people module's approval.
 */

export function DeskCasePage({ caseId }: { caseId: string }) {
  const t = useT('desk');
  const query = trpc.onboarding.case.useQuery({ caseId }, { retry: false });
  if (query.isLoading) {
    return (
      <Page>
        <Skeleton className="mb-6 h-10 w-1/2" />
        <Skeleton className="h-96 w-full" rounded="card" />
      </Page>
    );
  }
  if (query.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(query.error.data?.code ?? ''))
    return <NoAccess />;
  if (query.isLoadingError || !query.data) {
    return (
      <Page>
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('loadFailedTitle')}
            description={t('loadFailedBody')}
          />
        </Card>
      </Page>
    );
  }
  // A refresh that failed keeps the case on screen, with the error above it.
  const failed = query.isError ? (
    <LoadError query={query} title={t('loadFailedTitle')}>
      {t('loadFailedBody')}
    </LoadError>
  ) : null;
  return <Desk view={query.data} caseId={caseId} failed={failed} />;
}

function useItemTitle() {
  const s = useT('s');
  return (item: { key: string; label: string; kind: string }) =>
    item.kind === 'document' ? item.label : s(`${item.key}.title`);
}

function Desk({ view, caseId, failed }: { view: DeskCase; caseId: string; failed: ReactNode }) {
  const t = useT('desk');
  const tc = useT('caseStatus');
  const twi = useT('waitingInline');
  const ts = useT('steps');
  const title = useItemTitle();
  const utils = trpc.useUtils();
  const errorText = useOnboardingError();
  const first = view.items.find((i) => i.status === 'submitted') ?? view.items[0];
  const [selected, setSelected] = useState<string>(first?.key ?? '');
  const [reject, setReject] = useState(false);
  const [reopenOpen, setReopenOpen] = useState<null | 'item' | 'step' | 'case'>(null);
  const [revealing, setRevealing] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const item = view.items.find((i) => i.key === selected) ?? first;

  const decide = trpc.onboarding.decide.useMutation();
  const seen = trpc.onboarding.originalSeen.useMutation();
  const reopen = trpc.onboarding.reopen.useMutation();
  const reveal = trpc.onboarding.reveal.useMutation();
  const refresh = () => void utils.onboarding.invalidate();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const keys = view.items.map((i) => i.key);
  const move = useCallback(
    (delta: number) => {
      const index = keys.indexOf(selected);
      const next = keys[Math.min(keys.length - 1, Math.max(0, index + delta))];
      if (next) setSelected(next);
    },
    [keys, selected],
  );

  const accept = useCallback(async () => {
    if (!item?.canDecide) return;
    try {
      await decide.mutateAsync({ caseId, key: item.key, decision: 'accept' });
      toast({ title: t('acceptedToast'), tone: 'positive' });
      refresh();
      // On to the next thing that waits for a decision.
      const next = view.items.find(
        (i) => i.key !== item.key && i.status === 'submitted' && i.canDecide,
      );
      if (next) setSelected(next.key);
    } catch (error) {
      fail(error);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item, caseId, view.items]);

  // Keyboard: only when no field has the focus and no dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest(
          'input, textarea, select, [role="dialog"], [role="alertdialog"], [role="menu"]',
        ) ||
          target.isContentEditable)
      )
        return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'j') move(1);
      else if (k === 'k') move(-1);
      else if (k === 'a') void accept();
      else if (k === 'r' && item?.canDecide) setReject(true);
      else if (k === 'o' && item?.originalRequired && view.can.verify) {
        void seen.mutateAsync({ caseId, key: item.key }).then(refresh, fail);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move, accept, item, view.can.verify]);

  const grouped = useMemo(() => {
    const out: { step: string; items: DeskItem[] }[] = [];
    for (const i of view.items) {
      const last = out[out.length - 1];
      if (last && last.step === i.step) last.items.push(i);
      else out.push({ step: i.step, items: [i] });
    }
    return out;
  }, [view.items]);

  const summary = view.summary;
  return (
    <Page>
      {failed}
      <PageHeader
        back={{ href: ONBOARDING_PATHS.queue, label: t('back') }}
        title={summary.candidateName}
        subtitle={t('subtitle', {
          position: summary.positionTitle,
          date: formatDate(summary.joiningDate),
        })}
        meta={
          <span className="flex flex-wrap items-center gap-2" data-testid="case-meta">
            <Badge tone={caseTone[summary.status]}>{tc(summary.status)}</Badge>
            {summary.waitingOn !== 'nobody' && (
              <span className="text-callout text-text-2">
                {t('waitingOn', { who: twi(summary.waitingOn) })}
              </span>
            )}
            <span
              className={`text-callout ${summary.overdue ? 'text-negative-ink' : 'text-text-2'}`}
            >
              {summary.daysToJoining >= 0
                ? t('daysLeft', { count: summary.daysToJoining })
                : t('joined')}
            </span>
            {view.caseInfo.esiApplies && <Badge tone="neutral">{t('esi')}</Badge>}
            <JoiningLinks personId={summary.personId} />
          </span>
        }
        actions={
          view.can.manage && summary.status !== 'cancelled' ? (
            <>
              <CompanyFormsButton caseId={caseId} />
              <Button asChild variant="secondary" leading={<PencilLine aria-hidden="true" />}>
                <Link href={ONBOARDING_PATHS.assist(caseId)} data-testid="fill-for-candidate">
                  {t('fill')}
                </Link>
              </Button>
              <Menu>
                <MenuTrigger asChild>
                  <Button
                    variant="secondary"
                    leading={<RotateCcw aria-hidden="true" />}
                    data-testid="reopen-menu"
                  >
                    {t('reopen')}
                  </Button>
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem onSelect={() => setReopenOpen('item')} disabled={!item}>
                    {t('reopenItem')}
                  </MenuItem>
                  <MenuItem onSelect={() => setReopenOpen('step')} disabled={!item}>
                    {t('reopenStep')}
                  </MenuItem>
                  <MenuItem onSelect={() => setReopenOpen('case')}>{t('reopenCase')}</MenuItem>
                </MenuContent>
              </Menu>
            </>
          ) : undefined
        }
      />
      {view.caseInfo.reopenReason && summary.status === 'open' && (
        <Banner tone="info" title={t('reopenedTitle')} className="mb-4">
          {view.caseInfo.reopenReason}
        </Banner>
      )}
      {summary.status === 'verified' && (
        <Banner tone="positive" title={t('verifiedTitle')} className="mb-4">
          <span data-testid="case-verified">
            {t('verifiedBody', {
              who: view.caseInfo.verifiedByName ?? '',
              date: view.caseInfo.verifiedAt
                ? formatDate(view.caseInfo.verifiedAt.slice(0, 10))
                : '',
            })}
          </span>
        </Banner>
      )}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <nav
          aria-label={t('itemsLabel')}
          className="flex min-w-0 flex-col gap-4"
          data-testid="item-list"
        >
          {grouped.map((g) => (
            <section key={g.step} className="flex flex-col gap-1">
              <h2 className="px-1 text-caption font-medium uppercase tracking-wide text-text-2">
                {ts(`${g.step}.title`)}
              </h2>
              {g.items.map((i) => (
                <button
                  key={i.key}
                  type="button"
                  onClick={() => setSelected(i.key)}
                  aria-current={i.key === selected ? 'true' : undefined}
                  data-testid={`item-${i.key}`}
                  data-status={i.status}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-control px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-accent-soft ${i.key === selected ? 'bg-accent-soft' : 'hover:bg-hover'}`}
                >
                  <span className="min-w-0 flex-1 truncate text-callout">{title(i)}</span>
                  {i.enteredVia === 'hr' && <Badge tone="warning">{t('byHr')}</Badge>}
                  <StatusBadge status={i.status} />
                </button>
              ))}
            </section>
          ))}
        </nav>
        <div className="min-w-0">
          {item ? (
            <ItemPanel
              key={item.key}
              caseId={caseId}
              item={item}
              view={view}
              onAccept={() => void accept()}
              onReject={() => setReject(true)}
              onSeen={() =>
                void seen.mutateAsync({ caseId, key: item.key }).then(() => {
                  refresh();
                  toast({ title: t('seenToast') });
                }, fail)
              }
              onReveal={(recordId) => setRevealing(recordId)}
              onSelect={setSelected}
            />
          ) : (
            <Card>
              <EmptyState illustration="inbox" title={t('noItems')} description="" />
            </Card>
          )}
          <h2 className="mb-3 mt-8 text-title-3">{t('history')}</h2>
          <Timeline
            items={view.events.slice(0, 40).map((e) => ({
              id: e.id,
              title: <EventText kind={e.kind} itemKey={e.itemKey} items={view.items} />,
              time: new Date(e.at).toLocaleString('en-IN', {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
              dateTime: e.at,
              ...(e.actorName ? { actor: e.actorName } : {}),
              ...(e.reason ? { body: e.reason } : {}),
            }))}
          />
        </div>
      </div>

      <ReasonDialog
        open={reject}
        onOpenChange={setReject}
        title={t('rejectTitle')}
        description={t('rejectBody')}
        label={t('reasonLabel')}
        confirmLabel={t('sendBack')}
        cancelLabel={t('cancel')}
        maxLength={300}
        destructive
        pending={decide.isPending}
        testId="reject"
        onConfirm={(reason) =>
          void decide
            .mutateAsync({ caseId, key: item!.key, decision: 'reject', reason })
            .then(() => {
              setReject(false);
              toast({ title: t('rejectedToast') });
              refresh();
            }, fail)
        }
      />
      <ReasonDialog
        open={reopenOpen !== null}
        onOpenChange={(o) => !o && setReopenOpen(null)}
        title={t(`reopenTitle.${reopenOpen ?? 'item'}`)}
        description={t('reopenBody')}
        label={t('reasonLabel')}
        confirmLabel={t('reopen')}
        cancelLabel={t('cancel')}
        maxLength={300}
        pending={reopen.isPending}
        testId="reopen"
        onConfirm={(reason) => {
          const scope = reopenOpen!;
          void reopen
            .mutateAsync({
              caseId,
              scope,
              reason,
              ...(scope === 'case' ? {} : { key: scope === 'step' ? item!.step : item!.key }),
            })
            .then(() => {
              setReopenOpen(null);
              toast({ title: t('reopenedToast') });
              refresh();
            }, fail);
        }}
      />
      <ReasonDialog
        open={revealing !== null}
        onOpenChange={(o) => !o && setRevealing(null)}
        title={t('revealTitle')}
        description={t('revealBody')}
        label={t('reasonLabel')}
        confirmLabel={t('reveal')}
        cancelLabel={t('cancel')}
        maxLength={300}
        pending={reveal.isPending}
        testId="reveal"
        onConfirm={(reason) =>
          void reveal.mutateAsync({ caseId, recordId: revealing!, reason }).then((r) => {
            setRevealing(null);
            setShown(r.value);
          }, fail)
        }
      />
      <Dialog open={shown !== null} onOpenChange={(o) => !o && setShown(null)}>
        <DialogContent
          title={t('revealedTitle')}
          description={t('revealedBody')}
          size="sm"
          footer={<Button onClick={() => setShown(null)}>{t('close')}</Button>}
        >
          <p className="num break-all text-title-2" data-testid="revealed-value">
            {shown}
          </p>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function EventText({
  kind,
  itemKey,
  items,
}: {
  kind: string;
  itemKey: string | null;
  items: DeskItem[];
}) {
  const t = useT('event');
  const title = useItemTitle();
  const item = items.find((i) => i.key === itemKey);
  const what = item ? title(item) : '';
  return <>{t.has(kind) ? t(kind, { item: what }) : t('other', { kind })}</>;
}

// -------------------------------------------------------------------------------- the item panel

function ItemPanel({
  caseId,
  item,
  view,
  onAccept,
  onReject,
  onSeen,
  onReveal,
  onSelect,
}: {
  caseId: string;
  item: DeskItem;
  view: DeskCase;
  onAccept: () => void;
  onReject: () => void;
  onSeen: () => void;
  onReveal: (recordId: string) => void;
  onSelect: (key: string) => void;
}) {
  const t = useT('desk');
  const title = useItemTitle();
  const detail = trpc.onboarding.item.useQuery({ caseId, key: item.key }, { retry: false });
  const isDoc = item.kind === 'document';
  // A document is shown beside the data it proves; a section beside its documents.
  const related = view.items.filter((i) => i.kind === 'document' && i.relatesTo === item.key);
  const proves = item.relatesTo;
  const proved = trpc.onboarding.item.useQuery(
    { caseId, key: proves ?? '' },
    { retry: false, enabled: isDoc && !!proves },
  );
  const data = isDoc ? proved.data?.section?.data : detail.data?.section?.data;
  // The query the data pane reads from: when it fails, say so instead of "nothing yet".
  const shown = isDoc ? proved : detail;
  const approvals = detail.data?.approvals ?? [];
  const sealed = item.key === 'identity' || item.key === 'bank';
  const canApprove =
    approvals.length === 0 || approvals.every((a) => a.canDecide || a.requestStatus !== 'pending');
  const why = !view.can.verify
    ? t('cannotVerify')
    : item.mine
      ? t('mineCannotDecide')
      : item.status !== 'submitted'
        ? t(`notWaiting.${item.status}`)
        : sealed && !canApprove
          ? t('needsApprover')
          : null;
  const needsOriginal = item.originalRequired && !item.originalSeenAt;

  return (
    <Card
      className="flex flex-col gap-5"
      data-testid="item-panel"
      data-key={item.key}
      data-status={item.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-title-3" data-testid="item-title">
            {title(item)}
          </h2>
          <p className="text-callout text-text-2">
            {item.enteredByName ? t('enteredBy', { who: item.enteredByName }) : t('notEntered')}
            {item.submittedAt
              ? ` · ${t('sentOn', { date: formatDate(item.submittedAt.slice(0, 10)) })}`
              : ''}
          </p>
        </div>
        <StatusBadge status={item.status} />
      </div>
      {item.enteredVia === 'hr' && (
        <Banner tone="warning" title={t('byHrTitle')}>
          {t('byHrBody')}
        </Banner>
      )}
      {item.returnReason && item.status === 'rejected' && (
        <Banner tone="warning" title={t('returnedTitle')}>
          {item.returnReason}
        </Banner>
      )}
      {item.status === 'to_follow' && (
        <Banner tone="info" title={t('promisedTitle')}>
          {item.toFollowDue ? t('promisedBody', { date: formatDate(item.toFollowDue) }) : null}
        </Banner>
      )}
      {item.originalRequired && (
        <p className="text-callout" data-testid="original-state">
          {item.originalSeenAt
            ? t('originalSeen', { date: formatDate(item.originalSeenAt.slice(0, 10)) })
            : t('originalNeeded')}
        </p>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <section aria-label={t('documentPane')} className="min-w-0">
          <DocumentPane
            caseId={caseId}
            keys={isDoc ? [item.key] : related.map((r) => r.key)}
            labels={Object.fromEntries(
              view.items.filter((i) => i.kind === 'document').map((i) => [i.key, i.label]),
            )}
            formKind={
              [
                'pf_declaration',
                'pf_nomination',
                'gratuity_nomination',
                'esi_declaration',
              ].includes(item.key)
                ? item.key
                : null
            }
            onSelect={onSelect}
            canOpen={view.can.documents}
          />
        </section>
        <section aria-label={t('dataPane')} className="min-w-0">
          {isDoc && proves && <p className="mb-2 text-callout text-text-2">{t('provesData')}</p>}
          {data ? (
            <SectionData data={data} onReveal={view.can.verify ? onReveal : undefined} />
          ) : shown.isLoadingError ? (
            <LoadError query={shown} />
          ) : detail.isLoading ? (
            <Skeleton className="h-40 w-full" rounded="card" />
          ) : (
            <p className="text-callout text-text-2">{isDoc ? t('noData') : t('nothingYet')}</p>
          )}
          {sealed && approvals.length > 0 && (
            <p className="mt-3 text-callout text-text-2" data-testid="approval-note">
              {t('approvalNote')}
            </p>
          )}
        </section>
      </div>
      <div
        className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between"
        data-testid="decision-bar"
      >
        <p className="text-callout text-text-2" data-testid="decision-why">
          {why ?? t('keys')}
        </p>
        <div className="flex flex-wrap gap-2">
          {item.originalRequired && view.can.verify && !item.originalSeenAt && (
            <Button
              variant="secondary"
              leading={<Check aria-hidden="true" />}
              onClick={onSeen}
              data-testid="original-seen"
            >
              {t('seen')}
            </Button>
          )}
          <Button
            variant="secondary"
            leading={<X aria-hidden="true" />}
            disabled={!item.canDecide}
            onClick={onReject}
            data-testid="reject"
          >
            {t('sendBack')}
          </Button>
          <Button
            variant="primary"
            leading={<Check aria-hidden="true" />}
            disabled={!item.canDecide || needsOriginal}
            onClick={onAccept}
            data-testid="accept"
          >
            {t('accept')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------------- the documents

function DocumentPane({
  caseId,
  keys,
  labels,
  formKind,
  onSelect,
  canOpen,
}: {
  caseId: string;
  keys: string[];
  /** Names of the document items, so a button says which document it opens. */
  labels: Record<string, string>;
  formKind: string | null;
  onSelect: (key: string) => void;
  canOpen: boolean;
}) {
  const t = useT('desk');
  const errorText = useOnboardingError();
  const link = trpc.onboarding.documentLink.useMutation();
  const formLink = trpc.onboarding.formLink.useMutation();
  const [files, setFiles] = useState<
    {
      key: string;
      label: string;
      version: number;
      documentId: string;
      fileName: string | null;
      mediaType: string | null;
    }[]
  >([]);
  const [shown, setShown] = useState<{
    url: string;
    mediaType: string | null;
    fileName: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const utils = trpc.useUtils();

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const all: typeof files = [];
      for (const key of keys) {
        const d = await utils.onboarding.item.fetch({ caseId, key });
        for (const [version, f] of d.files.entries())
          all.push({
            key,
            label: labels[key] ?? key,
            version,
            documentId: f.documentId,
            fileName: f.fileName,
            mediaType: f.mediaType,
          });
      }
      if (!cancelled) setFiles(all);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, keys.join(',')]);

  const open = useCallback(
    async (f: (typeof files)[number]) => {
      setError(null);
      try {
        const r = await link.mutateAsync({ caseId, key: f.key, documentId: f.documentId });
        setShown({ url: r.url, mediaType: f.mediaType, fileName: r.fileName });
      } catch (e) {
        setError(errorText(e));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [caseId],
  );
  // The newest file opens by itself; the others are one click away.
  useEffect(() => {
    if (canOpen && files[0] && !shown) void open(files[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, canOpen]);

  if (formKind) {
    return (
      <div className="flex flex-col gap-3" data-testid="form-pane">
        <p className="text-callout text-text-2">{t('formPane')}</p>
        {canOpen && (
          <Button
            variant="secondary"
            leading={<ExternalLink aria-hidden="true" />}
            className="self-start"
            loading={formLink.isPending}
            onClick={() =>
              void formLink.mutateAsync({ caseId, kind: formKind as 'pf_declaration' }).then(
                (r) => window.open(r.url, '_blank', 'noopener'),
                (e) => setError(errorText(e)),
              )
            }
            data-testid="open-form"
          >
            {t('openForm')}
          </Button>
        )}
        {files.length > 0 && (
          <p className="text-callout" data-testid="paper-scan">
            {t('paperScan')}
          </p>
        )}
        {error && <Banner tone="negative" title={error} />}
      </div>
    );
  }
  if (keys.length === 0)
    return (
      <p className="text-callout text-text-2" data-testid="no-documents">
        {t('noDocuments')}
      </p>
    );
  if (!canOpen) return <p className="text-callout text-text-2">{t('cannotOpen')}</p>;
  return (
    <div className="flex flex-col gap-3" data-testid="document-pane">
      {files.length === 0 ? (
        <p className="text-callout text-text-2" data-testid="no-files">
          {t('noFiles')}
        </p>
      ) : (
        <>
          <ul className="flex flex-wrap gap-2">
            {files.map((f) => (
              <li key={f.documentId}>
                <Button
                  variant={shown?.fileName === f.fileName ? 'primary' : 'secondary'}
                  size="sm"
                  leading={<FileText aria-hidden="true" />}
                  onClick={() => (f.key !== keys[0] ? onSelect(f.key) : void open(f))}
                >
                  {f.version === 0 ? f.label : t('earlierVersion', { name: f.label })}
                </Button>
              </li>
            ))}
          </ul>
          {error && <Banner tone="negative" title={error} />}
          {shown && (shown.mediaType ?? '').startsWith('image/') ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={shown.url}
              alt={shown.fileName ?? ''}
              className="max-h-[70vh] w-full rounded-card border border-border object-contain"
              data-testid="document-image"
            />
          ) : shown ? (
            <iframe
              src={shown.url}
              title={shown.fileName ?? t('documentPane')}
              className="h-[70vh] w-full rounded-card border border-border bg-surface"
              data-testid="document-frame"
            />
          ) : (
            <Skeleton className="h-64 w-full" rounded="card" />
          )}
        </>
      )}
    </div>
  );
}

/** The company's own forms of this joiner, offered only where the company has defined them. */
function CompanyFormsButton({ caseId }: { caseId: string }) {
  const t = useT('kit.desk');
  const kit = trpc.joiningKit.desk.get.useQuery({ caseId }, { retry: false });
  if (!kit.data?.configured) return null;
  return (
    <Button asChild variant="secondary" leading={<FileText aria-hidden="true" />}>
      <Link href={KIT_PATHS.desk(caseId)} data-testid="company-forms">
        {t('open')}
      </Link>
    </Button>
  );
}
