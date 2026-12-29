'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Combobox,
  ConfirmDialog,
  DescriptionList,
  Page,
  RecordPage,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Tag,
  TabPanel,
  Textarea,
  Timeline,
  cn,
  formatDate,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { FileText, MessageSquare, Tags } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { checkMove } from '@solarhr/module-recruitment/client';
import { trpc } from '../../trpc/client';
import { DocumentViewerPanel, type DocumentReadAdapter, type DocumentSummary } from '../documents';
import { useEscapeClose } from '../org-chart/use-escape';
import { ApplicationChecksTab } from './application-checks-tab';
import { OfferEntry } from '../offers/offer-entry';
import { ApplicationInterviewsTab } from './application-interviews-tab';
import { ExtractionPanel } from './extraction-panel';
import { NoAccess } from './no-access';
import { MessageDialog, RejectDialog, TagDialog } from './pipeline-dialogs';
import {
  kindTone,
  PIPELINE_PATHS,
  useCan,
  usePipelineErrorText,
  type RouterOutputs,
} from './pipeline-hooks';
import {
  FIELD_KEYS,
  FieldEditor,
  fromEditState,
  toEditState,
  useFieldSummary,
  type EditState,
  type FieldKey,
} from './profile-fields';
import { LoadError } from '../load-error';
import { RECORD_COLUMNS, RecordSection } from '../org/record-section';

type Record_ = RouterOutputs['pipeline']['candidates']['get'];
type TimelineRow = RouterOutputs['pipeline']['candidates']['timeline'][number];

const MENTION = /@\[([^\]]{1,80})\]\(user:[0-9a-f-]{36}\)/g;
/** Notes show a mention as @Name; the markup stays out of the page. */
const plainNote = (body: string) => body.replace(MENTION, '@$1');

/** Candidate → one person: overview, resume with reviewed suggestions, notes; timeline on the right. */
export function CandidateRecord({ id }: { id: string }) {
  const t = useTranslations('pipeline.record');
  const tk = useTranslations('pipeline.kind');
  const ti = useTranslations('interviews.record');
  const { can } = useCan();
  const interviewsOn = can('recruitment.interview.read') || can('recruitment.scorecard.read');
  const errorText = usePipelineErrorText();
  const params = useSearchParams();
  const utils = trpc.useUtils();
  const record = trpc.pipeline.candidates.get.useQuery({ id }, { retry: false });
  const timeline = trpc.pipeline.candidates.timeline.useQuery({ id }, { retry: false });
  const [dialog, setDialog] = useState<
    'message' | 'tags' | 'consent' | 'profile' | 'reject' | null
  >(null);
  const [appId, setAppId] = useState<string | null>(params.get('application'));

  const data = record.data;
  const selected = data?.applications.find((a) => a.id === appId) ?? data?.applications[0];
  const summary = data?.candidate.applications.find((a) => a.id === selected?.id);

  const board = trpc.pipeline.board.get.useQuery(
    { openingId: selected?.openingId ?? '' },
    { enabled: Boolean(selected && data?.can.move), retry: false },
  );
  // A cancelled interview that never left the candidate's calendar: said where they are rejected.
  const calendarCheck = trpc.interviews.forApplication.useQuery(
    { applicationId: selected?.id ?? '' },
    { enabled: Boolean(selected) && can('recruitment.interview.read'), retry: false },
  );
  const stillHolds = Boolean(calendarCheck.data?.some((i) => i.candidateStillHolds));
  const card = board.data?.cards.find((c) => c.applicationId === selected?.id);
  const stages = board.data?.stages ?? [];
  const currentStage = stages.find((s) => s.id === card?.stageId);
  const [target, setTarget] = useState('');

  const move = trpc.pipeline.board.move.useMutation({
    onSuccess: () => {
      toast({ title: t('moved'), tone: 'positive' });
      setTarget('');
      void utils.pipeline.invalidate();
      // Rejecting cancels interviews: the calendar warning above reads them again.
      void utils.interviews.invalidate();
    },
    onError: (error) => {
      toast({ title: errorText(error), tone: 'negative' });
      void utils.pipeline.invalidate();
    },
  });
  const setTags = trpc.pipeline.candidates.setTags.useMutation({
    onSuccess: () => void utils.pipeline.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const withdraw = trpc.pipeline.candidates.withdrawConsent.useMutation({
    onSuccess: () => {
      toast({ title: t('consentRecorded'), tone: 'positive' });
      void utils.pipeline.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const merge = trpc.pipeline.candidates.duplicates.merge.useMutation({
    onSuccess: () => {
      toast({ title: t('merged'), tone: 'positive' });
      void utils.pipeline.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const dismiss = trpc.pipeline.candidates.duplicates.dismiss.useMutation({
    onSuccess: () => {
      toast({ title: t('dismissed') });
      void utils.pipeline.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  // Resume viewer through the document components of WP-12 and a small adapter: the screen's own
  // procedure checks scope and permission and issues the signed link.
  const resumeUrl = trpc.hiring.applications.resumeUrl.useMutation();
  const [viewing, setViewing] = useState<DocumentSummary | null>(null);
  const adapter: DocumentReadAdapter = useMemo(
    () => ({
      async versions(applicationId) {
        const link = await resumeUrl.mutateAsync({ id: applicationId });
        return [
          {
            id: 'current',
            versionNo: link.version.versionNo,
            fileName: link.fileName,
            mediaType: link.version.mediaType,
            sizeBytes: link.version.sizeBytes,
            createdAt: link.version.createdAt,
            purged: false,
          },
        ];
      },
      async download(applicationId) {
        const link = await resumeUrl.mutateAsync({ id: applicationId });
        return { url: link.url, fileName: link.fileName, mediaType: link.version.mediaType };
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  if (record.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(record.error.data?.code ?? '')) {
    return (
      <Page>
        <NoAccess />
      </Page>
    );
  }
  // Any other first-load failure says what happened and offers a retry, not "no access".
  if (record.isLoadingError) {
    return (
      <Page>
        <LoadError query={record} />
      </Page>
    );
  }
  if (!data) {
    return (
      <Page>
        <Skeleton className="mb-6 h-12 w-72" />
        <Skeleton className="h-96" rounded="card" />
      </Page>
    );
  }
  const c = data.candidate;

  const timelineItems: TimelineItem[] = (timeline.data ?? []).map((row) => ({
    id: row.id,
    title: titleOf(row, t, tk),
    time: formatDate(row.at),
    dateTime: row.at,
    ...(row.actorName ? { actor: row.actorName } : {}),
    ...(bodyOf(row, t) ? { body: bodyOf(row, t) } : {}),
    tone:
      row.kind === 'stage' && row.data?.toKind === 'rejected'
        ? 'negative'
        : row.kind === 'stage' && row.data?.toKind === 'hired'
          ? 'positive'
          : 'neutral',
  }));

  const targetStage = stages.find((s) => s.id === target);
  const verdict =
    currentStage && targetStage
      ? checkMove({
          from: currentStage.kind,
          to: targetStage.kind,
          sameStage: currentStage.id === targetStage.id,
          hasReason: true,
        })
      : null;

  return (
    <>
      <RecordPage
        notice={
          record.isError ? (
            <LoadError query={record} />
          ) : stillHolds ? (
            <Banner tone="warning" title={t('stillInCalendar')} />
          ) : undefined
        }
        header={{
          title: c.fullName,
          subtitle: (
            <>
              {summary && (
                <span className="mr-2">
                  <Badge tone={kindTone[summary.stageKind]}>{summary.stageName}</Badge>
                </span>
              )}
              {c.applications[0]?.openingTitle}
            </>
          ),
          back: { href: PIPELINE_PATHS.candidates, label: t('back') },
          leading: <Avatar name={c.fullName} size="lg" />,
          meta: (c.tags.length > 0 || c.possibleDuplicate || c.consentWithdrawnAt) && (
            <>
              {c.tags.map((tag) => (
                <Tag key={tag.id} {...(tag.tint ? { tint: tag.tint as 1 } : {})}>
                  {tag.name}
                </Tag>
              ))}
              {c.possibleDuplicate && <Badge tone="warning">{t('possibleDuplicate')}</Badge>}
              {c.consentWithdrawnAt && <Badge tone="negative">{t('consentWithdrawn')}</Badge>}
            </>
          ),
          actions: (
            <>
              {selected && (
                <OfferEntry applicationId={selected.id} stageKind={summary?.stageKind} />
              )}
              {data.can.message && (
                <Button
                  leading={<MessageSquare />}
                  onClick={() => setDialog('message')}
                  disabled={!selected}
                >
                  {t('message')}
                </Button>
              )}
              {data.can.manage && (
                <Button leading={<Tags />} onClick={() => setDialog('tags')}>
                  {t('tags')}
                </Button>
              )}
              {data.can.manage && !c.consentWithdrawnAt && (
                <Button variant="ghost" onClick={() => setDialog('consent')}>
                  {t('withdrawConsent')}
                </Button>
              )}
            </>
          ),
        }}
        tabs={[
          { value: 'overview', label: t('tabs.overview') },
          { value: 'resume', label: t('tabs.resume') },
          { value: 'notes', label: t('tabs.notes') },
          ...(interviewsOn && selected
            ? [
                { value: 'interviews', label: ti('tabs.interviews') },
                { value: 'checks', label: ti('tabs.checks') },
              ]
            : []),
        ]}
        aside={
          <RecordSection data-testid="candidate-timeline" title={t('timeline')}>
            {timeline.isError && !timeline.isLoadingError && <LoadError query={timeline} />}
            {timeline.isLoadingError ? (
              <LoadError query={timeline} />
            ) : timeline.isLoading ? (
              <Skeleton className="h-40" />
            ) : timelineItems.length === 0 ? (
              <p className="text-callout text-text-2">{t('timelineEmpty')}</p>
            ) : (
              <Timeline items={timelineItems} />
            )}
          </RecordSection>
        }
        decisionBar={
          data.can.move && selected && currentStage && currentStage.kind !== 'hired' ? (
            <>
              <span className="min-w-0 flex-1 truncate text-callout">
                <span className="text-text-2">{t('currentStage')}</span>{' '}
                <span className="font-medium">{currentStage.name}</span>
              </span>
              <div className="w-44">
                <Select
                  aria-label={t('moveTo')}
                  value={target}
                  onValueChange={setTarget}
                  placeholder={t('moveTo')}
                  options={stages
                    .filter((s) => s.id !== currentStage.id && s.kind !== 'hired')
                    .map((s) => ({ value: s.id, label: s.name }))}
                />
              </div>
              <Button
                variant="primary"
                loading={move.isPending}
                disabled={
                  !target ||
                  !card ||
                  (verdict !== null && !verdict.ok) ||
                  targetStage?.kind === 'rejected'
                }
                onClick={() =>
                  card &&
                  move.mutate({
                    applicationId: card.applicationId,
                    toStageId: target,
                    expectedVersion: card.version,
                  })
                }
              >
                {t('move')}
              </Button>
              {currentStage.kind !== 'rejected' && currentStage.kind !== 'withdrawn' && (
                <Button variant="destructive-quiet" onClick={() => setDialog('reject')}>
                  {t('reject')}
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        <TabPanel value="overview">
          <Overview
            data={data}
            selectedId={selected?.id ?? null}
            onSelect={setAppId}
            onEditProfile={() => setDialog('profile')}
            onOpenResume={(a) =>
              setViewing({
                id: a.id,
                title: t('resumeOf', { name: a.fullName }),
                typeKey: 'resume',
                typeName: a.number,
                expiresOn: null,
                expiry: 'none',
                daysLeft: null,
                uploadedAt: a.submittedAt,
              })
            }
            onMerge={(otherId) => merge.mutate({ intoId: id, fromId: otherId })}
            onDismiss={(dupId) => dismiss.mutate({ id: dupId })}
            busy={merge.isPending || dismiss.isPending}
          />
        </TabPanel>
        <TabPanel value="resume">
          <div>
            {selected ? (
              <>
                <RecordSection
                  title={t('resumeTitle')}
                  subtitle={`${selected.number} · ${selected.openingTitle}`}
                  action={
                    selected.resumeDocumentId ? (
                      <Button
                        leading={<FileText />}
                        onClick={() =>
                          setViewing({
                            id: selected.id,
                            title: t('resumeOf', { name: selected.fullName }),
                            typeKey: 'resume',
                            typeName: selected.number,
                            expiresOn: null,
                            expiry: 'none',
                            daysLeft: null,
                            uploadedAt: selected.submittedAt,
                          })
                        }
                      >
                        {t('openResume')}
                      </Button>
                    ) : undefined
                  }
                >
                  {!selected.resumeDocumentId && (
                    <p className="text-callout text-text-2">{t('noResume')}</p>
                  )}
                </RecordSection>
                <ExtractionPanel
                  applicationId={selected.id}
                  canManage={data.can.manage}
                  hasResume={selected.resumeDocumentId !== null}
                />
              </>
            ) : null}
          </div>
        </TabPanel>
        {interviewsOn && selected && (
          <TabPanel value="interviews">
            <ApplicationInterviewsTab
              applicationId={selected.id}
              openingId={selected.openingId}
              label={`${selected.fullName} · ${selected.openingTitle}`}
            />
          </TabPanel>
        )}
        {interviewsOn && selected && (
          <TabPanel value="checks">
            <ApplicationChecksTab applicationId={selected.id} />
          </TabPanel>
        )}
        <TabPanel value="notes">
          <NotesPanel
            candidateId={id}
            canWrite={data.can.manage}
            rows={(timeline.data ?? []).filter((r) => r.kind === 'note')}
            applications={c.applications}
          />
        </TabPanel>
      </RecordPage>

      <DocumentViewerPanel
        document={viewing}
        adapter={adapter}
        onClose={() => setViewing(null)}
        errorText={errorText}
      />
      <MessageDialog
        open={dialog === 'message'}
        onOpenChange={(open) => !open && setDialog(null)}
        {...(selected ? { applicationIds: [selected.id] } : {})}
      />
      <RejectDialog
        open={dialog === 'reject'}
        onOpenChange={(open) => !open && setDialog(null)}
        count={1}
        pending={move.isPending}
        onConfirm={(reasonId, note) => {
          const rejected = stages.find((s) => s.kind === 'rejected');
          if (!card || !rejected) return;
          move.mutate(
            {
              applicationId: card.applicationId,
              toStageId: rejected.id,
              reasonId,
              ...(note ? { note } : {}),
              expectedVersion: card.version,
            },
            { onSuccess: () => setDialog(null) },
          );
        }}
      />
      <TagDialog
        open={dialog === 'tags'}
        onOpenChange={(open) => !open && setDialog(null)}
        pending={setTags.isPending}
        onConfirm={(ids) => {
          const merged = [...new Set([...c.tags.map((x) => x.id), ...ids])];
          setTags.mutate({ id, tagIds: merged }, { onSuccess: () => setDialog(null) });
        }}
      />
      <ConfirmDialog
        open={dialog === 'consent'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('consentTitle')}
        description={t('consentBody')}
        confirmLabel={t('consentConfirm')}
        destructive
        onConfirm={() => withdraw.mutate({ id })}
      />
      <ProfileSheet
        open={dialog === 'profile'}
        onOpenChange={(open) => !open && setDialog(null)}
        candidateId={id}
        profile={data.profile}
      />
    </>
  );
}

function titleOf(
  row: TimelineRow,
  t: ReturnType<typeof useTranslations<'pipeline.record'>>,
  tk: ReturnType<typeof useTranslations<'pipeline.kind'>>,
): string {
  const d = row.data ?? {};
  switch (row.kind) {
    case 'application':
      return t('tl.application', { title: String(d.openingTitle ?? '') });
    case 'stage':
      return t('tl.stage', {
        from: String(d.from ?? ''),
        to: String(d.to ?? ''),
        kind: isKind(d.toKind) ? tk(d.toKind) : '',
      });
    case 'message':
      return t(`tl.message.${d.state as 'queued'}`, {
        channel: t(`channel.${d.channel as 'email'}`),
      });
    case 'note':
      return t('tl.note');
    case 'merge':
      return t('tl.merge', { count: Number(d.count ?? 0) });
    case 'consent':
      return t('tl.consent');
  }
}
const isKind = (v: unknown): v is 'new' =>
  typeof v === 'string' &&
  ['new', 'screening', 'interview', 'offer', 'hired', 'rejected', 'withdrawn', 'on_hold'].includes(
    v,
  );

function bodyOf(
  row: TimelineRow,
  t: ReturnType<typeof useTranslations<'pipeline.record'>>,
): React.ReactNode {
  if (row.kind === 'stage') {
    const parts = [
      row.data?.reason ? t('tl.reason', { reason: String(row.data.reason) }) : null,
      row.detail,
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : undefined;
  }
  if (row.kind === 'message') return row.title ? `${row.title}` : undefined;
  if (row.kind === 'note') return plainNote(row.detail ?? '');
  return undefined;
}

function Overview({
  data,
  selectedId,
  onSelect,
  onEditProfile,
  onOpenResume,
  onMerge,
  onDismiss,
  busy,
}: {
  data: Record_;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEditProfile: () => void;
  onOpenResume: (a: Record_['applications'][number]) => void;
  onMerge: (otherId: string) => void;
  onDismiss: (id: string) => void;
  busy: boolean;
}) {
  const t = useTranslations('pipeline.record');
  const tf = useTranslations('pipeline.profile');
  const summary = useFieldSummary();
  const c = data.candidate;
  const p = data.profile;
  return (
    <div>
      {data.duplicates.map((d) =>
        d.other ? (
          <Banner
            key={d.id}
            className="mb-4"
            tone="warning"
            title={t('duplicateTitle', { name: d.other.fullName })}
            action={
              data.can.manage ? (
                <span className="flex gap-2">
                  <Button size="sm" loading={busy} onClick={() => onMerge(d.other!.id)}>
                    {t('merge')}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDismiss(d.id)}>
                    {t('dismiss')}
                  </Button>
                </span>
              ) : undefined
            }
          >
            <Link
              className="text-accent-ink hover:underline"
              href={PIPELINE_PATHS.candidate(d.other.id)}
            >
              {t('duplicateReason', { reason: t(`reasons.${d.reason as 'emailVariant'}`) })}
            </Link>
          </Banner>
        ) : null,
      )}
      <RecordSection
        title={t('contact')}
        subtitle={c.contactMasked ? t('contactMasked') : undefined}
      >
        <DescriptionList
          columns={2}
          className={RECORD_COLUMNS}
          items={[
            {
              label: t('phone'),
              value: (
                <span className="num" data-testid="candidate-phone">
                  {c.phone ?? '—'}
                </span>
              ),
            },
            {
              label: t('email'),
              value: <span data-testid="candidate-email">{c.email ?? '—'}</span>,
            },
            { label: t('location'), value: c.location ?? '—' },
            { label: t('account'), value: c.hasAccount ? t('hasAccount') : t('noAccount') },
          ]}
        />
      </RecordSection>
      <RecordSection
        title={t('applications')}
        subtitle={t('applicationsSub', { count: data.applications.length })}
      >
        <ul className="divide-y divide-border">
          {data.applications.map((a) => {
            const s = c.applications.find((x) => x.id === a.id);
            const on = a.id === selectedId;
            return (
              <li key={a.id} className="py-3 first:pt-0 last:pb-0">
                {/* With more than one, the tint says which application the record is showing. */}
                <div
                  className={cn(
                    'flex flex-col gap-3 rounded-control',
                    on && data.applications.length > 1 && 'bg-selected p-3',
                  )}
                  data-testid="candidate-application"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => onSelect(a.id)}
                      className="rounded-control text-left text-callout font-semibold hover:underline"
                    >
                      {a.openingTitle}
                    </button>
                    {s && <Badge tone={kindTone[s.stageKind]}>{s.stageName}</Badge>}
                    <span className="code text-callout text-text-2">{a.number}</span>
                    <span className="ml-auto flex gap-2">
                      <Button size="sm" asChild>
                        <Link href={PIPELINE_PATHS.board(a.openingId)}>{t('openBoard')}</Link>
                      </Button>
                      {a.resumeDocumentId && (
                        <Button size="sm" leading={<FileText />} onClick={() => onOpenResume(a)}>
                          {t('resume')}
                        </Button>
                      )}
                    </span>
                  </div>
                  <DescriptionList
                    columns={2}
                    className={RECORD_COLUMNS}
                    items={[
                      {
                        label: t('answers.experience'),
                        value:
                          a.totalExperienceYears != null
                            ? t('answers.years', { years: a.totalExperienceYears })
                            : '—',
                      },
                      { label: t('answers.location'), value: a.currentLocation ?? '—' },
                      {
                        label: t('answers.notice'),
                        value:
                          a.noticePeriodDays != null
                            ? t('answers.days', { days: a.noticePeriodDays })
                            : '—',
                      },
                      {
                        label: t('answers.solar'),
                        value:
                          a.solarExperience == null
                            ? '—'
                            : a.solarExperience
                              ? t('answers.solarYes', { years: a.solarExperienceYears ?? 0 })
                              : t('answers.solarNo'),
                      },
                      {
                        label: t('answers.source'),
                        value: [a.sourceName, a.trackingLabel, a.agencyName]
                          .filter(Boolean)
                          .join(' · '),
                      },
                      { label: t('answers.applied'), value: formatDate(a.submittedAt) },
                    ]}
                  />
                  {a.experienceSummary && (
                    <p className="whitespace-pre-wrap text-callout text-text-2">
                      {a.experienceSummary}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </RecordSection>
      <RecordSection
        title={t('profile')}
        subtitle={
          p.updatedAt ? t('profileConfirmed', { date: formatDate(p.updatedAt) }) : t('profileEmpty')
        }
        action={
          data.can.manage ? <Button onClick={onEditProfile}>{t('editProfile')}</Button> : undefined
        }
      >
        <DescriptionList
          items={FIELD_KEYS.map((key) => ({
            label: tf(`fields.${key}`),
            value: (
              <span className="whitespace-pre-wrap">
                {summary(
                  key,
                  key === 'totalYears'
                    ? p.totalExperienceYears
                    : key === 'location'
                      ? p.location
                      : key === 'skills'
                        ? p.skills
                        : key === 'certifications'
                          ? p.certifications
                          : key === 'education'
                            ? p.education
                            : key === 'experience'
                              ? p.experience
                              : p.solarExperience,
                )}
              </span>
            ),
          }))}
        />
      </RecordSection>
    </div>
  );
}

/** Notes (plain text, newest first) with a person picker that inserts an @mention. */
function NotesPanel({
  candidateId,
  canWrite,
  rows,
  applications,
}: {
  candidateId: string;
  canWrite: boolean;
  rows: TimelineRow[];
  applications: Record_['candidate']['applications'];
}) {
  const t = useTranslations('pipeline.record');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const mentionable = trpc.pipeline.candidates.mentionable.useQuery(
    { id: candidateId },
    { enabled: canWrite, retry: false },
  );
  const [body, setBody] = useState('');
  const [applicationId, setApplicationId] = useState('');
  const add = trpc.pipeline.candidates.addNote.useMutation({
    onSuccess: () => {
      setBody('');
      toast({ title: t('noteAdded'), tone: 'positive' });
      void utils.pipeline.candidates.timeline.invalidate({ id: candidateId });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <RecordSection title={t('notes')} subtitle={t('notesSub')}>
      {canWrite && (
        <div className="mb-4 flex flex-col gap-3">
          <Textarea
            aria-label={t('noteLabel')}
            placeholder={t('notePlaceholder')}
            rows={3}
            maxLength={4000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-56">
              <Combobox
                aria-label={t('mention')}
                placeholder={t('mention')}
                searchPlaceholder={t('mentionSearch')}
                value={null}
                onValueChange={(userId) => {
                  const person = mentionable.data?.find((m) => m.id === userId);
                  if (person)
                    setBody(
                      (b) =>
                        `${b}${b && !b.endsWith(' ') ? ' ' : ''}@[${person.name}](user:${person.id}) `,
                    );
                }}
                options={(mentionable.data ?? []).map((m) => ({ value: m.id, label: m.name }))}
              />
            </div>
            {applications.length > 1 && (
              <div className="w-56">
                <Select
                  aria-label={t('noteApplication')}
                  value={applicationId}
                  onValueChange={setApplicationId}
                  placeholder={t('noteApplication')}
                  options={applications.map((a) => ({
                    value: a.id,
                    label: `${a.number} · ${a.openingTitle}`,
                  }))}
                />
              </div>
            )}
            <Button
              className="ml-auto"
              variant="primary"
              loading={add.isPending}
              disabled={body.trim().length === 0}
              onClick={() =>
                add.mutate({
                  candidateId,
                  body: body.trim(),
                  ...(applicationId ? { applicationId } : {}),
                })
              }
            >
              {t('addNote')}
            </Button>
          </div>
          {body.includes('](user:') && (
            <p className="text-caption text-text-2">{plainNote(body)}</p>
          )}
        </div>
      )}
      {rows.length === 0 ? (
        <p className="text-callout text-text-2">{t('noNotes')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="notes-list">
          {rows.map((n) => (
            <li key={n.id} className="py-3">
              <p className="whitespace-pre-wrap text-body">{plainNote(n.detail ?? '')}</p>
              <p className="mt-1 text-caption text-text-2">
                {n.actorName} · {formatDate(n.at)}
              </p>
            </li>
          ))}
        </ul>
      )}
    </RecordSection>
  );
}

/** Type or correct the profile by hand. Works whether or not resume reading is set up. */
function ProfileSheet({
  open,
  onOpenChange,
  candidateId,
  profile,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  candidateId: string;
  profile: Record_['profile'];
}) {
  const t = useTranslations('pipeline.profile');
  const tc = useTranslations('pipeline.common');
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const initial = (): Record<FieldKey, EditState> => ({
    location: toEditState('location', profile.location),
    totalYears: toEditState('totalYears', profile.totalExperienceYears),
    solarExperience: toEditState(
      'solarExperience',
      profile.solarExperience.has === null ? null : profile.solarExperience,
    ),
    skills: toEditState('skills', profile.skills),
    certifications: toEditState('certifications', profile.certifications),
    experience: toEditState('experience', profile.experience),
    education: toEditState('education', profile.education),
  });
  const [state, setState] = useState(initial);
  useEscapeClose(open, () => onOpenChange(false));
  const save = trpc.pipeline.candidates.updateProfile.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.pipeline.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const submit = () => {
    const patch: Record<string, unknown> = {};
    for (const key of FIELD_KEYS) {
      const value = fromEditState(key, state[key]);
      const blank =
        typeof value === 'string'
          ? value === ''
          : Array.isArray(value)
            ? value.length === 0
            : value === undefined;
      if (!blank) patch[key] = value;
    }
    save.mutate({ id: candidateId, patch });
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (next) setState(initial());
      }}
    >
      <SheetContent
        title={t('editTitle')}
        description={t('editBody')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button variant="primary" loading={save.isPending} onClick={submit}>
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {FIELD_KEYS.map((key) => (
            <FieldEditor
              key={key}
              fieldKey={key}
              idPrefix="profile"
              state={state[key]}
              onChange={(next) => setState((s) => ({ ...s, [key]: next }))}
            />
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}
