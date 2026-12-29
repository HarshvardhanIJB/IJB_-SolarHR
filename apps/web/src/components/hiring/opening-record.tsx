'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Page,
  PageSkeleton,
  RecordPage,
  Select,
  Switch,
  TabPanel,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { ExternalLink, Globe, Save } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { OpeningDetail } from '../careers/opening-detail';
import { OpeningApplications } from './opening-applications';
import { OpeningLinks } from './opening-links';
import { ReasonDialog } from './reason-dialog';
import {
  openingTone,
  SECTION_PATHS,
  useCan,
  useHiringErrorText,
  useLookups,
  type RouterOutputs,
} from './hooks';
import { NoAccess } from './no-access';
import { openingTabs } from './opening-tabs';

type Opening = RouterOutputs['hiring']['openings']['get'];

const TYPES = ['full_time', 'part_time', 'contract', 'internship'] as const;
const NONE = '__none__';

/** Opening record: what candidates see, publish controls, the preview, tracking links and applications. */
export function OpeningRecord({ id }: { id: string }) {
  const t = useTranslations('hiring.opening');
  const to = useTranslations('hiring.openings');
  const errorText = useHiringErrorText();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const query = trpc.hiring.openings.get.useQuery({ id }, { retry: false });
  const [ask, setAsk] = useState<'unpublish' | 'close' | null>(null);

  const refresh = () => void utils.hiring.invalidate();
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const publish = trpc.hiring.openings.publish.useMutation({
    onSuccess: () => {
      toast({ title: t('published'), tone: 'positive' });
      refresh();
    },
    onError,
  });
  const unpublish = trpc.hiring.openings.unpublish.useMutation({
    onSuccess: () => {
      setAsk(null);
      toast({ title: t('unpublished') });
      refresh();
    },
    onError,
  });
  const close = trpc.hiring.openings.close.useMutation({
    onSuccess: () => {
      setAsk(null);
      toast({ title: t('closed') });
      refresh();
    },
    onError,
  });

  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(query))
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  if (query.isLoadingError || !query.data) {
    const forbidden = query.error?.data?.code === 'FORBIDDEN';
    return (
      <Page>
        {forbidden ? (
          <NoAccess />
        ) : (
          <Card>
            <EmptyState
              illustration="search"
              title={t('notFoundTitle')}
              description={t('notFoundBody')}
              action={
                <Button asChild>
                  <Link href={SECTION_PATHS.openings}>{t('back')}</Link>
                </Button>
              }
            />
          </Card>
        )}
      </Page>
    );
  }
  const o = query.data;
  const manage = can('recruitment.opening.manage');
  const editable = manage && (o.status === 'draft' || o.status === 'unpublished');

  return (
    <>
      <RecordPage
        notice={query.isError ? <LoadError query={query} /> : undefined}
        header={{
          title: o.publicTitle,
          subtitle: (
            <>
              <span className="code">{o.requisitionNumber}</span>
              {o.departmentName && ` · ${o.departmentName}`}
            </>
          ),
          meta: (
            <>
              <span data-testid="opening-status">
                <Badge tone={openingTone[o.status]}>{to(`status.${o.status}`)}</Badge>
              </span>
              {o.closesOn && (
                <span className="num text-callout text-text-2">
                  {t('closesOn', { date: formatDate(o.closesOn) })}
                </span>
              )}
              <span className="num text-callout text-text-2">
                {to('applicationsCount', { count: o.applicationCount })}
              </span>
            </>
          ),
          back: { href: SECTION_PATHS.openings, label: t('back') },
          actions: manage ? (
            <>
              {(o.status === 'draft' || o.status === 'unpublished') && (
                <Button
                  variant="primary"
                  leading={<Globe />}
                  loading={publish.isPending}
                  disabled={o.blockers.length > 0}
                  onClick={() => publish.mutate({ id })}
                >
                  {t('publish')}
                </Button>
              )}
              {o.status === 'published' && (
                <Button onClick={() => setAsk('unpublish')}>{t('unpublish')}</Button>
              )}
              {o.live && o.publicPath && (
                <Button asChild leading={<ExternalLink />}>
                  <a href={o.publicPath} target="_blank" rel="noreferrer">
                    {t('viewPage')}
                  </a>
                </Button>
              )}
              {o.status !== 'closed' && (
                <Button variant="destructive-quiet" onClick={() => setAsk('close')}>
                  {t('close')}
                </Button>
              )}
            </>
          ) : undefined,
        }}
        tabs={openingTabs(can).map((value) => ({ value, label: t(`tabs.${value}`) }))}
      >
        <TabPanel value="content">
          <div className="max-w-3xl">
            {o.blockers.length > 0 && manage && (
              <Banner tone="warning" title={t('blockersTitle')} className="mb-4">
                <ul className="list-disc pl-5">
                  {o.blockers.map((b) => (
                    <li key={b}>{t(`blockers.${b as 'title'}`)}</li>
                  ))}
                </ul>
              </Banner>
            )}
            {o.status === 'published' && (
              <Banner tone="info" title={t('frozenTitle')} className="mb-4">
                {t('frozenBody')}
              </Banner>
            )}
            {o.status === 'closed' && (
              <Banner tone="info" title={t('closedTitle')} className="mb-4">
                {o.closeReason ?? t('closedBody')}
              </Banner>
            )}
            <ContentForm
              key={`${o.id}-${o.status}`}
              opening={o}
              editable={editable}
              canManage={manage}
            />
          </div>
        </TabPanel>
        <TabPanel value="preview">
          <RecordSection title={t('previewTitle')} subtitle={t('previewNote')}>
            <div className="rounded-card border border-border bg-bg p-5 md:p-8">
              <OpeningDetail
                opening={{
                  slug: o.publicPath?.replace('/careers/', '') ?? 'preview',
                  title: o.publicTitle,
                  summary: o.summary,
                  department: o.departmentName,
                  location: o.locationLabel || t('locationMissing'),
                  employmentType: o.employmentType,
                  experience: { min: o.experienceMinYears, max: o.experienceMaxYears },
                  keyRequirements: o.keyRequirements,
                  description: {
                    summary: o.jdSummary,
                    responsibilities: o.jdResponsibilities,
                    requirements: o.jdRequirements,
                  },
                  closesOn: o.closesOn,
                  pay: o.showPay && o.payText ? o.payText : null,
                  publishedAt: o.publishedAt,
                }}
              />
            </div>
          </RecordSection>
        </TabPanel>
        <TabPanel value="links">
          <OpeningLinks opening={o} canManage={manage} />
        </TabPanel>
        <TabPanel value="applications">
          <OpeningApplications opening={o} />
        </TabPanel>
      </RecordPage>

      <ConfirmDialog
        open={ask === 'unpublish'}
        onOpenChange={(open) => !open && setAsk(null)}
        title={t('confirm.unpublishTitle')}
        description={t('confirm.unpublishBody')}
        confirmLabel={t('unpublish')}
        onConfirm={() => unpublish.mutate({ id })}
      />
      <ReasonDialog
        open={ask === 'close'}
        onOpenChange={(open) => !open && setAsk(null)}
        title={t('confirm.closeTitle')}
        description={t('confirm.closeBody')}
        confirmLabel={t('close')}
        destructive
        pending={close.isPending}
        onConfirm={(reason) => close.mutate({ id, reason })}
      />
    </>
  );
}

/** The text and settings candidates see, and where the job description comes from. */
function ContentForm({
  opening: o,
  editable,
  canManage,
}: {
  opening: Opening;
  editable: boolean;
  canManage: boolean;
}) {
  const t = useTranslations('hiring.opening');
  const errorText = useHiringErrorText();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  const templates = trpc.hiring.jd.list.useQuery(undefined, { retry: false, enabled: editable });

  const [title, setTitle] = useState(o.publicTitle);
  const [summary, setSummary] = useState(o.summary);
  const [locationId, setLocationId] = useState(o.locationId ?? NONE);
  const [locationLabel, setLocationLabel] = useState(o.locationLabel);
  const [type, setType] = useState<(typeof TYPES)[number]>(o.employmentType);
  const [minYears, setMinYears] = useState(o.experienceMinYears?.toString() ?? '');
  const [maxYears, setMaxYears] = useState(o.experienceMaxYears?.toString() ?? '');
  const [requirements, setRequirements] = useState(o.keyRequirements.join('\n'));
  const [closesOn, setClosesOn] = useState<string | null>(o.closesOn);
  const [showPay, setShowPay] = useState(o.showPay);
  const [payText, setPayText] = useState(o.payText ?? '');
  const [templateVersion, setTemplateVersion] = useState<string | null>(null);

  useEffect(() => {
    if (locationId !== NONE) {
      const name = lookups.location(locationId);
      if (name) setLocationLabel(name);
    }
  }, [locationId, lookups]);

  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const update = trpc.hiring.openings.update.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.hiring.invalidate();
    },
    onError,
  });
  const applyJd = trpc.hiring.openings.applyJobDescription.useMutation({
    onSuccess: () => {
      toast({ title: t('jd.applied'), tone: 'positive' });
      void utils.hiring.invalidate();
    },
    onError,
  });

  const toNumber = (v: string) => (v.trim() === '' ? null : Number(v));
  const save = () => {
    const keyRequirements = requirements
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    update.mutate({
      id: o.id,
      patch: editable
        ? {
            publicTitle: title.trim(),
            summary: summary.trim(),
            locationId: locationId === NONE ? null : locationId,
            locationLabel: locationLabel.trim(),
            employmentType: type,
            experienceMinYears: toNumber(minYears),
            experienceMaxYears: toNumber(maxYears),
            keyRequirements,
            closesOn,
            showPay,
            payText: showPay ? payText.trim() || null : null,
          }
        : { closesOn },
    });
  };
  const disabled = !editable;
  const versions = (templates.data ?? [])
    .filter((tpl) => tpl.active && tpl.latest)
    .map((tpl) => ({ value: tpl.latest!.id, label: `${tpl.name} · v${tpl.latest!.version}` }));

  return (
    <>
      <RecordSection title={t('content.title')} subtitle={t('content.subtitle')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('content.publicTitle')} required className="sm:col-span-2">
            <Input
              value={title}
              disabled={disabled}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
            />
          </Field>
          <Field
            label={t('content.summary')}
            hint={t('content.summaryHint')}
            required
            className="sm:col-span-2"
          >
            <Textarea
              value={summary}
              disabled={disabled}
              onChange={(e) => setSummary(e.target.value)}
              rows={3}
              maxLength={600}
            />
          </Field>
          <Field label={t('content.location')} optionalLabel={t('optional')}>
            <Select
              value={locationId}
              disabled={disabled}
              onValueChange={setLocationId}
              options={[
                { value: NONE, label: t('content.typedLocation') },
                ...lookups.locations.map((l) => ({ value: l.id, label: l.name })),
              ]}
            />
          </Field>
          <Field label={t('content.locationLabel')} required>
            <Input
              value={locationLabel}
              disabled={disabled}
              onChange={(e) => setLocationLabel(e.target.value)}
              maxLength={120}
            />
          </Field>
          <Field label={t('content.type')}>
            <Select
              value={type}
              disabled={disabled}
              onValueChange={(v) => setType(v as (typeof TYPES)[number])}
              options={TYPES.map((x) => ({ value: x, label: t(`types.${x}`) }))}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('content.minYears')} optionalLabel={t('optional')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={minYears}
                disabled={disabled}
                onChange={(e) => setMinYears(e.target.value)}
              />
            </Field>
            <Field label={t('content.maxYears')} optionalLabel={t('optional')}>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={60}
                value={maxYears}
                disabled={disabled}
                onChange={(e) => setMaxYears(e.target.value)}
              />
            </Field>
          </div>
          <Field
            label={t('content.requirements')}
            hint={t('content.requirementsHint')}
            optionalLabel={t('optional')}
            className="sm:col-span-2"
          >
            <Textarea
              value={requirements}
              disabled={disabled}
              onChange={(e) => setRequirements(e.target.value)}
              rows={4}
            />
          </Field>
          <Field label={t('content.closesOn')} optionalLabel={t('optional')}>
            <DatePicker
              value={closesOn}
              disabled={!canManage || o.status === 'closed'}
              onValueChange={setClosesOn}
            />
          </Field>
          <div className="flex flex-col gap-3 sm:col-span-2">
            <Switch
              checked={showPay}
              disabled={disabled}
              onCheckedChange={setShowPay}
              label={t('content.showPay')}
              description={t('content.showPayHint')}
            />
            {showPay && (
              <Field label={t('content.payText')} hint={t('content.payTextHint')}>
                <Input
                  value={payText}
                  disabled={disabled}
                  onChange={(e) => setPayText(e.target.value)}
                  maxLength={80}
                />
              </Field>
            )}
          </div>
        </div>
        {canManage && o.status !== 'closed' && (
          <div className="mt-5 flex justify-end">
            <Button
              variant="primary"
              leading={<Save />}
              loading={update.isPending}
              onClick={save}
              data-testid="save-opening"
            >
              {t('save')}
            </Button>
          </div>
        )}
      </RecordSection>

      <RecordSection
        title={t('jd.title')}
        subtitle={o.jdSource ? t('jd.source', { source: o.jdSource }) : t('jd.none')}
      >
        {o.jdSummary && <p className="text-body">{o.jdSummary}</p>}
        {o.jdResponsibilities.length > 0 && (
          <ul className="mt-2 list-disc space-y-1 pl-5 text-body">
            {o.jdResponsibilities.map((line, i) => (
              <li key={`${i}-${line}`}>{line}</li>
            ))}
          </ul>
        )}
        {o.jdRequirements && <p className="mt-2 text-callout text-text-2">{o.jdRequirements}</p>}
        {editable && (
          <div className="mt-4 flex flex-wrap items-end gap-3">
            <Field label={t('jd.library')} className="min-w-64 flex-1">
              <Select
                value={templateVersion ?? ''}
                onValueChange={setTemplateVersion}
                placeholder={t('jd.pick')}
                options={versions}
              />
            </Field>
            <Button
              disabled={!templateVersion}
              loading={applyJd.isPending}
              onClick={() =>
                templateVersion &&
                applyJd.mutate({
                  id: o.id,
                  source: { source: 'template', templateVersionId: templateVersion },
                })
              }
            >
              {t('jd.useLibrary')}
            </Button>
            <Button onClick={() => applyJd.mutate({ id: o.id, source: { source: 'position' } })}>
              {t('jd.useSeat')}
            </Button>
          </div>
        )}
      </RecordSection>
    </>
  );
}
