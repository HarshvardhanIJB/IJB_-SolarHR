'use client';

import {
  Badge,
  Banner,
  Button,
  Chip,
  Combobox,
  CollectionPage,
  DataTable,
  Dialog,
  DialogContent,
  FirstRun,
  Field,
  Input,
  Select,
  Tag,
  createDataTableColumns,
  formatDate,
  toast,
  Page,
  PageHeader,
} from '@solarhr/ui';
import { Sun } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { stageKinds } from '@solarhr/module-recruitment/client';
import { trpc } from '../../trpc/client';
import { NoAccess } from './no-access';
import {
  kindTone,
  PIPELINE_PATHS,
  useCan,
  usePipelineErrorText,
  type RouterOutputs,
} from './pipeline-hooks';
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '../../server/routers/_app';

type RouterInputs = inferRouterInputs<AppRouter>;
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';
import { isId, readParam, writeParams } from '../org/url-params';

type Row = RouterOutputs['pipeline']['pool']['search']['items'][number];
type Input_ = NonNullable<RouterInputs['pipeline']['pool']['search']>;
const helper = createDataTableColumns<Row>();

interface Draft {
  search: string;
  skills: string;
  minExperience: string;
  solar: 'any' | 'yes' | 'no';
  location: string;
  tagIds: string[];
  lastStageKind: string;
  sourceTypeId: string;
}
const emptyDraft: Draft = {
  search: '',
  skills: '',
  minExperience: '',
  solar: 'any',
  location: '',
  tagIds: [],
  lastStageKind: '',
  sourceTypeId: '',
};

const toFilters = (d: Draft): Input_ => ({
  ...(d.search.trim() ? { search: d.search.trim() } : {}),
  ...(d.skills.trim()
    ? {
        skills: d.skills
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 10),
      }
    : {}),
  ...(d.minExperience.trim() && !Number.isNaN(Number(d.minExperience))
    ? { minExperience: Number(d.minExperience) }
    : {}),
  solar: d.solar,
  ...(d.location.trim() ? { location: d.location.trim() } : {}),
  ...(d.tagIds.length ? { tagIds: d.tagIds } : {}),
  ...(d.lastStageKind ? { lastStageKind: d.lastStageKind as 'new' } : {}),
  ...(d.sourceTypeId ? { sourceTypeId: d.sourceTypeId } : {}),
  limit: 100,
});

// The free-text search stays out of the address: it may be a candidate's name or phone number.
const toAddress = (d: Draft): Record<string, string> => ({
  skills: d.skills.trim(),
  minExperience: d.minExperience,
  solar: d.solar === 'any' ? '' : d.solar,
  location: d.location.trim(),
  tagIds: d.tagIds.join(','),
  lastStage: d.lastStageKind,
  source: d.sourceTypeId,
});

const fromAddress = (): Draft => {
  const value = (key: string) => readParam(key) ?? '';
  const solar = value('solar');
  const stage = value('lastStage');
  return {
    search: '',
    skills: value('skills'),
    minExperience: /^\d+(\.\d*)?$/.test(value('minExperience')) ? value('minExperience') : '',
    solar: solar === 'yes' || solar === 'no' ? solar : 'any',
    location: value('location'),
    tagIds: value('tagIds').split(',').filter(isId),
    lastStageKind: (stageKinds as readonly string[]).includes(stage) ? stage : '',
    sourceTypeId: isId(value('source')) ? value('source') : '',
  };
};

/** Hiring → Talent pool: search past candidates, keep searches as views, invite people to apply. */
export function TalentPoolPage() {
  const t = useTranslations('pipeline.pool');
  const tk = useTranslations('pipeline.kind');
  const router = useRouter();
  const errorText = usePipelineErrorText();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [applied, setApplied] = useState<Draft>(emptyDraft);
  const search = trpc.pipeline.pool.search.useQuery(toFilters(applied), {
    retry: false,
    placeholderData: (prev) => prev,
  });
  const views = trpc.pipeline.pool.views.list.useQuery(undefined, { retry: false });
  const tags = trpc.pipeline.settings.tags.list.useQuery(undefined, { retry: false });
  const sources = trpc.hiring.sources.types.useQuery(undefined, { retry: false });
  const saveView = trpc.pipeline.pool.views.save.useMutation({
    onSuccess: () => {
      toast({ title: t('viewSaved'), tone: 'positive' });
      setSaving(false);
      void utils.pipeline.pool.views.list.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const deleteView = trpc.pipeline.pool.views.delete.useMutation({
    onSuccess: () => void utils.pipeline.pool.views.list.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState('');
  const [inviting, setInviting] = useState<string[] | null>(null);

  // The applied filters live in the address, so back from a candidate keeps them.
  const run = (next: Draft) => {
    setApplied(next);
    writeParams(toAddress(next));
  };
  const apply = (next: Draft) => {
    setDraft(next);
    run(next);
  };
  useEffect(() => {
    const found = fromAddress();
    setDraft(found);
    setApplied(found);
  }, []);
  const filtersFromView = (f: Record<string, unknown>): Draft => ({
    search: String(f.search ?? ''),
    skills: Array.isArray(f.skills) ? (f.skills as string[]).join(', ') : '',
    minExperience: f.minExperience != null ? String(f.minExperience) : '',
    solar: (f.solar as Draft['solar']) ?? 'any',
    location: String(f.location ?? ''),
    tagIds: Array.isArray(f.tagIds) ? (f.tagIds as string[]) : [],
    lastStageKind: String(f.lastStageKind ?? ''),
    sourceTypeId: String(f.sourceTypeId ?? ''),
  });

  const columns = useMemo(
    () => [
      helper.accessor('fullName', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <RowLink href={PIPELINE_PATHS.candidate(c.row.original.id)} className="font-medium">
            {c.getValue()}
          </RowLink>
        ),
      }),
      helper.accessor((r) => r.phone ?? '', {
        id: 'phone',
        header: t('cols.phone'),
        cell: (c) => <span className="num text-text-2">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.phone'), export: false },
      }),
      helper.accessor((r) => r.totalExperienceYears ?? -1, {
        id: 'experience',
        header: t('cols.experience'),
        cell: (c) => (
          <span className="num">
            {c.getValue() < 0 ? '—' : t('years', { years: c.getValue() })}
          </span>
        ),
        meta: { label: t('cols.experience'), width: '110px', align: 'right' },
      }),
      helper.accessor((r) => (r.solarExperience ? 'yes' : 'no'), {
        id: 'solar',
        header: t('cols.solar'),
        cell: (c) =>
          c.getValue() === 'yes' ? (
            <Badge tone="positive" icon={<Sun aria-hidden="true" />}>
              {t('solar')}
            </Badge>
          ) : (
            '—'
          ),
        meta: { label: t('cols.solar'), width: '110px' },
      }),
      helper.accessor((r) => r.location ?? '', {
        id: 'location',
        header: t('cols.location'),
        meta: { label: t('cols.location') },
      }),
      helper.accessor((r) => r.skills.join(', '), {
        id: 'skills',
        header: t('cols.skills'),
        cell: (c) => <span className="block max-w-64 truncate">{c.getValue() || '—'}</span>,
        meta: { label: t('cols.skills') },
      }),
      helper.accessor((r) => r.lastStageKind ?? '', {
        id: 'lastStage',
        header: t('cols.lastStage'),
        cell: (c) => {
          const kind = c.row.original.lastStageKind as keyof typeof kindTone | null;
          return kind ? <Badge tone={kindTone[kind]}>{tk(kind)}</Badge> : '—';
        },
        meta: { label: t('cols.lastStage'), exportValue: (r) => (r as Row).lastStageKind ?? '' },
      }),
      helper.accessor((r) => r.lastSource ?? '', {
        id: 'source',
        header: t('cols.source'),
        meta: { label: t('cols.source') },
      }),
      helper.accessor((r) => r.lastAppliedAt ?? '', {
        id: 'applied',
        header: t('cols.applied'),
        cell: (c) => (c.getValue() ? <span className="num">{formatDate(c.getValue())}</span> : '—'),
        meta: { label: t('cols.applied'), width: '120px', align: 'right' },
      }),
      helper.accessor((r) => r.tags.map((x) => x.name).join(', '), {
        id: 'tags',
        header: t('cols.tags'),
        cell: (c) => (
          <span className="flex flex-wrap gap-1">
            {c.row.original.tags.map((tag) => (
              <Tag key={tag.id} {...(tag.tint ? { tint: tag.tint as 1 } : {})}>
                {tag.name}
              </Tag>
            ))}
          </span>
        ),
        meta: { label: t('cols.tags') },
      }),
    ],
    [t, tk],
  );

  if (search.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(search.error.data?.code ?? '')) {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const rows = search.data?.items ?? [];
  // The last search's rows are kept as placeholder data: they are not the answer to the new one.
  const searching = search.isLoading || search.isPlaceholderData;
  const activeFilters = Object.values(toFilters(applied)).length > 2;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: search.data
            ? t('subtitle', { count: search.data.total })
            : t('subtitleLoading'),
          tabs: <HiringSectionNav inHeader />,
          actions: can('recruitment.pool.read') ? (
            <Button disabled={!activeFilters} onClick={() => setSaving(true)}>
              {t('saveView')}
            </Button>
          ) : undefined,
        }}
        above={
          <div className="flex flex-col gap-4">
            {search.data?.retentionMonths != null && (
              <Banner
                tone="info"
                title={t('retentionTitle', { months: search.data.retentionMonths })}
              >
                {t('retentionBody')}
              </Banner>
            )}
            <form
              role="search"
              aria-label={t('filters')}
              className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3"
              onSubmit={(e) => {
                e.preventDefault();
                run(draft);
              }}
            >
              <Field label={t('f.search')}>
                <Input
                  value={draft.search}
                  onChange={(e) => setDraft({ ...draft, search: e.target.value })}
                />
              </Field>
              <Field label={t('f.skills')} hint={t('f.skillsHint')}>
                <Input
                  value={draft.skills}
                  onChange={(e) => setDraft({ ...draft, skills: e.target.value })}
                />
              </Field>
              <Field label={t('f.location')}>
                <Input
                  value={draft.location}
                  onChange={(e) => setDraft({ ...draft, location: e.target.value })}
                />
              </Field>
              <Field label={t('f.minExperience')}>
                <Input
                  inputMode="decimal"
                  value={draft.minExperience}
                  onChange={(e) =>
                    setDraft({ ...draft, minExperience: e.target.value.replace(/[^\d.]/g, '') })
                  }
                />
              </Field>
              <Field label={t('f.solar')}>
                <Select
                  aria-label={t('f.solar')}
                  value={draft.solar}
                  onValueChange={(v) => setDraft({ ...draft, solar: v as Draft['solar'] })}
                  options={[
                    { value: 'any', label: t('f.any') },
                    { value: 'yes', label: t('f.solarYes') },
                    { value: 'no', label: t('f.solarNo') },
                  ]}
                />
              </Field>
              <Field label={t('f.tags')}>
                <Combobox
                  multiple
                  aria-label={t('f.tags')}
                  value={draft.tagIds}
                  onValueChange={(tagIds) => setDraft({ ...draft, tagIds })}
                  placeholder={t('f.any')}
                  options={(tags.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
                />
              </Field>
              <Field label={t('f.lastStage')}>
                <Select
                  aria-label={t('f.lastStage')}
                  value={draft.lastStageKind || 'any'}
                  onValueChange={(v) => setDraft({ ...draft, lastStageKind: v === 'any' ? '' : v })}
                  options={[
                    { value: 'any', label: t('f.any') },
                    ...stageKinds.map((k) => ({ value: k, label: tk(k) })),
                  ]}
                />
              </Field>
              <Field label={t('f.source')}>
                <Select
                  aria-label={t('f.source')}
                  value={draft.sourceTypeId || 'any'}
                  onValueChange={(v) => setDraft({ ...draft, sourceTypeId: v === 'any' ? '' : v })}
                  options={[
                    { value: 'any', label: t('f.any') },
                    ...(sources.data ?? []).map((s) => ({ value: s.id, label: s.name })),
                  ]}
                />
              </Field>
              <div className="flex items-end gap-2">
                <Button type="submit" variant="primary">
                  {t('search')}
                </Button>
                <Button type="button" variant="ghost" onClick={() => apply(emptyDraft)}>
                  {t('clear')}
                </Button>
              </div>
            </form>
            {(views.data?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-2" aria-label={t('views')}>
                <span className="text-callout text-text-2">{t('views')}</span>
                {views.data!.map((v) => (
                  <Chip
                    key={v.id}
                    onClick={() => apply(filtersFromView(v.filters))}
                    {...(v.mine ? { onRemove: () => deleteView.mutate({ id: v.id }) } : {})}
                    icon={v.shared ? undefined : undefined}
                  >
                    {v.name}
                  </Chip>
                ))}
              </div>
            )}
            {search.isError && (
              <LoadError query={search} title={t('loadFailed')}>
                {errorText(search.error)}
              </LoadError>
            )}
          </div>
        }
        table={
          search.isLoadingError ? null : !searching && rows.length === 0 ? (
            <FirstRun
              illustration="inbox"
              title={activeFilters ? t('noMatchTitle') : t('emptyTitle')}
              description={activeFilters ? t('noMatchBody') : t('emptyBody')}
            />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={searching}
              exportFileName="talent-pool"
              onRowOpen={(r) => router.push(PIPELINE_PATHS.candidate(r.id))}
              bulkActions={(ids, clear) =>
                can('recruitment.message.send') ? (
                  <>
                    <Button size="sm" onClick={() => setInviting(ids)}>
                      {t('invite')}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={clear}>
                      {t('clearSelection')}
                    </Button>
                  </>
                ) : undefined
              }
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.fullName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {[r.location, r.skills.slice(0, 3).join(', ')].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </span>
              )}
            />
          )
        }
      />
      <Dialog open={saving} onOpenChange={setSaving}>
        <DialogContent
          title={t('saveTitle')}
          description={t('saveBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setSaving(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={saveView.isPending}
                disabled={viewName.trim().length < 2}
                onClick={() => {
                  const filters: Record<string, unknown> = { ...toFilters(applied) };
                  delete filters.limit;
                  saveView.mutate({
                    name: viewName.trim(),
                    shared: false,
                    filters: filters as never,
                  });
                }}
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <Field label={t('viewName')} required>
            <Input value={viewName} maxLength={60} onChange={(e) => setViewName(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
      <InviteDialog ids={inviting} onClose={() => setInviting(null)} />
    </>
  );
}

function InviteDialog({ ids, onClose }: { ids: string[] | null; onClose: () => void }) {
  const t = useTranslations('pipeline.pool.inviteDialog');
  const tc = useTranslations('pipeline.common');
  const errorText = usePipelineErrorText();
  const openings = trpc.hiring.openings.list.useQuery(undefined, {
    enabled: ids !== null,
    retry: false,
  });
  const templates = trpc.pipeline.settings.messageTemplates.list.useQuery(
    { purpose: 'invite_to_apply' },
    { enabled: ids !== null, retry: false },
  );
  const [openingId, setOpeningId] = useState('');
  const [templateId, setTemplateId] = useState('');
  const utils = trpc.useUtils();
  const invite = trpc.pipeline.pool.invite.useMutation({
    onSuccess: (results) => {
      const ok = results.filter((r) => r.ok).length;
      toast({
        title: t('sent', { ok, total: results.length }),
        tone: ok === results.length ? 'positive' : 'warning',
      });
      void utils.pipeline.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const live = (openings.data ?? []).filter((o) => o.live);
  return (
    <Dialog open={ids !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title', { count: ids?.length ?? 0 })}
        description={t('body')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={invite.isPending}
              disabled={!openingId || !templateId}
              onClick={() => invite.mutate({ candidateIds: ids ?? [], openingId, templateId })}
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {openings.isLoadingError && <LoadError query={openings} />}
          {live.length === 0 && !openings.isLoading && !openings.isLoadingError && (
            <Banner tone="warning" title={t('noOpenings')} />
          )}
          <Field label={t('opening')} required>
            <Select
              aria-label={t('opening')}
              value={openingId}
              onValueChange={setOpeningId}
              placeholder={t('openingPlaceholder')}
              options={live.map((o) => ({ value: o.id, label: o.publicTitle }))}
            />
          </Field>
          <Field label={t('template')} required>
            <Select
              aria-label={t('template')}
              value={templateId}
              onValueChange={setTemplateId}
              placeholder={t('templatePlaceholder')}
              options={(templates.data ?? []).map((x) => ({
                value: x.id,
                label: x.name,
                meta: x.channel,
              }))}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
