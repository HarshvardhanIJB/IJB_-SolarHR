'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DatePicker,
  DescriptionList,
  EmptyState,
  Field,
  GradePill,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  Page,
  PageSkeleton,
  RecordPage,
  TabPanel,
  Tag,
  Textarea,
  Timeline,
  formatDate,
  toast,
} from '@solarhr/ui';
import { MoreHorizontal, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { failedToLoad } from '../../lib/load-error-kind';
import { ApprovalPanel } from './approval-panel';
import { useCan, useErrorText, useLookups, type RouterOutputs } from './hooks';
import { NoAccess } from './no-access';
import { PositionFormSheet } from './position-form';
import { LoadError } from '../load-error';

type StatusChange = 'freeze' | 'unfreeze' | 'close';

const tone = {
  active: 'positive',
  frozen: 'neutral',
  planned: 'accent',
  closed: 'neutral',
} as const;

/** Position record: overview, job description with version history, and holders and changes. */
export function PositionRecord({ id }: { id: string }) {
  const today = useOrgToday();
  const t = useTranslations('org.record');
  const tp = useTranslations('org.positions');
  const errorText = useErrorText();
  const { can } = useCan();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  const position = trpc.org.positions.get.useQuery({ id }, { retry: false });
  const history = trpc.org.positions.history.useQuery({ id }, { retry: false });
  const manager = trpc.org.positions.managerOf.useQuery({ id }, { retry: false });
  const reports = trpc.org.positions.reportsOf.useQuery({ id }, { retry: false });
  const [editing, setEditing] = useState(false);
  const [statusChange, setStatusChange] = useState<StatusChange | null>(null);
  const [effective, setEffective] = useState(today);

  const propose = trpc.org.positions.propose.useMutation({
    onSuccess: () => {
      setStatusChange(null);
      toast({ title: t('sent'), description: t('sentBody'), tone: 'positive' });
      void utils.org.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const confirmLine = trpc.org.positions.confirmLine.useMutation({
    onSuccess: () => {
      toast({ title: t('lineConfirmed'), tone: 'positive' });
      void utils.org.positions.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  if (position.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(position))
    return (
      <Page>
        <LoadError query={position} />
      </Page>
    );
  if (position.isLoadingError || !position.data) {
    const forbidden = position.error?.data?.code === 'FORBIDDEN';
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
                  <Link href="/staff/organisation">{t('back')}</Link>
                </Button>
              }
            />
          </Card>
        )}
      </Page>
    );
  }
  const p = position.data;
  const occupancy = p.status === 'active' ? (p.filled ? 'filled' : 'vacant') : p.status;
  const pending = (history.data?.changes ?? []).filter(
    (c) => c.status === 'pending' || c.status === 'sent_back',
  );
  const canManage = can('org.position.manage');
  const runStatus = () => {
    if (!statusChange) return;
    propose.mutate({ kind: statusChange, positionId: id, effectiveFrom: effective });
  };

  return (
    <>
      <RecordPage
        notice={position.isError ? <LoadError query={position} /> : undefined}
        header={{
          title: p.title,
          subtitle: `${p.code} · ${lookups.department(p.departmentId)}`,
          back: { href: '/staff/organisation', label: t('back') },
          meta: (
            <>
              <GradePill grade={lookups.grade(p.gradeId)} />
              <Badge
                tone={
                  occupancy === 'filled'
                    ? 'positive'
                    : occupancy === 'vacant'
                      ? 'warning'
                      : tone[p.status]
                }
              >
                {tp(`status.${occupancy}`)}
              </Badge>
              <Tag>{lookups.department(p.departmentId)}</Tag>
            </>
          ),
          actions: canManage ? (
            <>
              <Button variant="primary" leading={<Pencil />} onClick={() => setEditing(true)}>
                {t('propose')}
              </Button>
              <Menu>
                <MenuTrigger asChild>
                  <Button aria-label={t('more')} className="w-9 px-0">
                    <MoreHorizontal aria-hidden="true" />
                  </Button>
                </MenuTrigger>
                <MenuContent>
                  {p.status === 'active' && (
                    <MenuItem onSelect={() => setStatusChange('freeze')}>{t('freeze')}</MenuItem>
                  )}
                  {p.status === 'frozen' && (
                    <MenuItem onSelect={() => setStatusChange('unfreeze')}>
                      {t('unfreeze')}
                    </MenuItem>
                  )}
                  {p.status !== 'closed' && (
                    <MenuItem destructive onSelect={() => setStatusChange('close')}>
                      {t('close')}
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            </>
          ) : undefined,
        }}
        tabs={[
          { value: 'overview', label: t('tabs.overview') },
          { value: 'job', label: t('tabs.job') },
          { value: 'history', label: t('tabs.history') },
        ]}
        aside={
          pending.length > 0 ? (
            <>
              {pending.map((change) =>
                change.approvalRequestId ? (
                  <div key={change.id} className="flex flex-col gap-2">
                    <p className="text-callout text-text-2">
                      {t('pendingChange', { kind: t(`kind.${change.kind}`) })}
                    </p>
                    <ApprovalPanel requestId={change.approvalRequestId} />
                  </div>
                ) : null,
              )}
            </>
          ) : undefined
        }
      >
        <TabPanel value="overview">
          <div className="flex flex-col gap-4">
            {p.reportsToInferred && p.reportsToPositionId && (
              <Banner
                tone="warning"
                title={t('inferredTitle')}
                action={
                  canManage ? (
                    <Button
                      size="sm"
                      loading={confirmLine.isPending}
                      onClick={() => confirmLine.mutate({ id })}
                    >
                      {t('confirmLine')}
                    </Button>
                  ) : undefined
                }
              >
                {t('inferredBody')}
              </Banner>
            )}
            <Card>
              <CardHeader title={t('about')} />
              <DescriptionList
                columns={2}
                items={[
                  { label: tp('cols.department'), value: lookups.department(p.departmentId) },
                  { label: tp('cols.grade'), value: lookups.grade(p.gradeId) },
                  { label: tp('cols.entity'), value: lookups.entityName(p.legalEntityId) || '—' },
                  { label: tp('location'), value: lookups.location(p.locationId) || '—' },
                  { label: tp('costCentre'), value: lookups.costCentre(p.costCentreId) || '—' },
                  {
                    label: tp('since'),
                    value: <span className="num">{formatDate(p.effectiveFrom)}</span>,
                  },
                ]}
              />
            </Card>
            <Card>
              <CardHeader title={t('holder')} />
              {p.holder ? (
                <DescriptionList
                  columns={2}
                  items={[
                    { label: t('name'), value: p.holder.fullName },
                    { label: t('workEmail'), value: p.holder.workEmail ?? '—' },
                    {
                      label: t('phone'),
                      value: p.holder.phone ? (
                        <span className="num">
                          {p.holder.phone}
                          {p.holder.phoneMasked && (
                            <span className="ml-2 text-callout text-text-2">{t('masked')}</span>
                          )}
                        </span>
                      ) : (
                        '—'
                      ),
                    },
                    {
                      label: t('holderSince'),
                      value: <span className="num">{formatDate(p.holder.startDate)}</span>,
                    },
                  ]}
                />
              ) : (
                <p className="text-body text-text-2">
                  {p.filled
                    ? tp('hidden')
                    : p.status === 'active'
                      ? t('vacantBody')
                      : t('notOpenBody')}
                </p>
              )}
            </Card>
            <Card>
              <CardHeader title={t('line')} />
              <DescriptionList
                columns={2}
                items={[
                  {
                    label: t('manager'),
                    value: manager.isLoadingError ? (
                      <LoadError query={manager} />
                    ) : manager.data?.manager ? (
                      <Link
                        className="text-accent-ink hover:underline"
                        href={`/staff/organisation/positions/${manager.data.manager.positionId}`}
                      >
                        {manager.data.manager.title}
                      </Link>
                    ) : (
                      '—'
                    ),
                  },
                  {
                    label: t('reports'),
                    value: reports.isLoadingError ? (
                      <LoadError query={reports} />
                    ) : (reports.data ?? []).length > 0 ? (
                      <ul className="flex flex-col gap-1">
                        {(reports.data ?? []).map((r) => (
                          <li key={r.positionId}>
                            <Link
                              className="text-accent-ink hover:underline"
                              href={`/staff/organisation/positions/${r.positionId}`}
                            >
                              {r.title}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      '—'
                    ),
                  },
                ]}
              />
              {(manager.data?.skippedVacant.length ?? 0) > 0 && (
                <p className="mt-3 text-callout text-text-2">
                  {t('skippedVacant', { count: manager.data!.skippedVacant.length })}
                </p>
              )}
            </Card>
          </div>
        </TabPanel>
        <TabPanel value="job">
          <JobDescription id={id} canManage={canManage} />
        </TabPanel>
        <TabPanel value="history">
          <HistoryTab
            history={history.data}
            loading={history.isLoading}
            failed={history.isLoadingError ? <LoadError query={history} /> : null}
            nameOfDepartment={lookups.department}
            nameOfGrade={lookups.grade}
          />
        </TabPanel>
      </RecordPage>
      <PositionFormSheet open={editing} onOpenChange={setEditing} position={p} />
      <ConfirmDialog
        open={statusChange !== null}
        onOpenChange={(o) => !o && setStatusChange(null)}
        title={statusChange ? t(`confirm.${statusChange}.title`) : ''}
        description={
          <span className="flex flex-col gap-3">
            <span>{statusChange ? t(`confirm.${statusChange}.body`) : ''}</span>
            <Field label={t('effectiveFrom')}>
              <DatePicker
                clearable={false}
                value={effective}
                onValueChange={(v) => setEffective(v ?? today)}
              />
            </Field>
          </span>
        }
        confirmLabel={t('sendForApproval')}
        destructive={statusChange === 'close'}
        onConfirm={runStatus}
      />
    </>
  );
}

function JobDescription({ id, canManage }: { id: string; canManage: boolean }) {
  const t = useTranslations('org.job');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const jd = trpc.org.positions.jobDescription.get.useQuery({ id }, { retry: false });
  const [editing, setEditing] = useState(false);
  const [summary, setSummary] = useState('');
  const [lines, setLines] = useState('');
  const [requirements, setRequirements] = useState('');
  useEffect(() => {
    if (editing) {
      setSummary(jd.data?.current?.summary ?? '');
      setLines((jd.data?.current?.responsibilities ?? []).join('\n'));
      setRequirements(jd.data?.current?.requirements ?? '');
    }
  }, [editing, jd.data]);
  const save = trpc.org.positions.jobDescription.save.useMutation({
    onSuccess: () => {
      setEditing(false);
      toast({ title: t('saved'), tone: 'positive' });
      void utils.org.positions.jobDescription.get.invalidate({ id });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (jd.isLoadingError) return <LoadError query={jd} />;
  if (jd.isLoading)
    return (
      <Card>
        <p className="text-text-2">{t('loading')}</p>
      </Card>
    );
  const current = jd.data?.current;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader
          title={t('title')}
          subtitle={
            current
              ? t('version', { version: current.version, date: formatDate(current.effectiveFrom) })
              : undefined
          }
          action={
            canManage && !editing ? (
              <Button size="sm" onClick={() => setEditing(true)}>
                {current ? t('edit') : t('add')}
              </Button>
            ) : undefined
          }
        />
        {editing ? (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({
                id,
                summary,
                responsibilities: lines
                  .split('\n')
                  .map((l) => l.trim())
                  .filter(Boolean),
                requirements: requirements.trim() || null,
              });
            }}
          >
            <Field label={t('summary')} required>
              <Textarea rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} />
            </Field>
            <Field label={t('responsibilities')} hint={t('responsibilitiesHint')}>
              <Textarea rows={6} value={lines} onChange={(e) => setLines(e.target.value)} />
            </Field>
            <Field label={t('requirements')} optionalLabel={t('optional')}>
              <Textarea
                rows={3}
                value={requirements}
                onChange={(e) => setRequirements(e.target.value)}
              />
            </Field>
            <div className="flex gap-2">
              <Button
                type="submit"
                variant="primary"
                loading={save.isPending}
                disabled={!summary.trim()}
              >
                {t('save')}
              </Button>
              <Button type="button" onClick={() => setEditing(false)}>
                {t('cancel')}
              </Button>
            </div>
          </form>
        ) : current ? (
          <div className="flex flex-col gap-4">
            <p className="text-body">{current.summary}</p>
            {current.responsibilities.length > 0 && (
              <div>
                <h4 className="mb-2 text-callout font-medium text-text-2">
                  {t('responsibilities')}
                </h4>
                <ul className="list-disc pl-5 text-body">
                  {current.responsibilities.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
            {current.requirements && (
              <div>
                <h4 className="mb-2 text-callout font-medium text-text-2">{t('requirements')}</h4>
                <p className="text-body">{current.requirements}</p>
              </div>
            )}
          </div>
        ) : (
          <EmptyState
            compact
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        )}
      </Card>
      {(jd.data?.history.length ?? 0) > 1 && (
        <Card>
          <CardHeader title={t('history')} />
          <Timeline
            items={(jd.data?.history ?? []).map((v) => ({
              id: v.id,
              title: t('versionLine', { version: v.version }),
              time: formatDate(v.effectiveFrom),
              body: v.summary,
            }))}
          />
        </Card>
      )}
    </div>
  );
}

function HistoryTab({
  history,
  loading,
  failed,
  nameOfDepartment,
  nameOfGrade,
}: {
  history: RouterOutputs['org']['positions']['history'] | undefined;
  loading: boolean;
  /** The error (with a retry) when the history could not be loaded at all. */
  failed: ReactNode;
  nameOfDepartment: (id: string) => string;
  nameOfGrade: (id: string) => string;
}) {
  const t = useTranslations('org.history');
  const tr = useTranslations('org.record');
  if (failed) return <>{failed}</>;
  if (loading || !history)
    return (
      <Card>
        <p className="text-text-2">{t('loading')}</p>
      </Card>
    );
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader title={t('holders')} />
        {history.holders.length === 0 ? (
          <p className="text-body text-text-2">{t('noHolders')}</p>
        ) : (
          <Timeline
            items={[...history.holders].reverse().map((h) => ({
              id: h.employmentId,
              title: h.fullName,
              time: `${formatDate(h.startDate)} → ${h.endDate ? formatDate(h.endDate) : t('present')}`,
              ...(h.endDate ? {} : { tone: 'positive' as const }),
            }))}
          />
        )}
      </Card>
      <Card>
        <CardHeader title={t('versions')} subtitle={t('versionsHint')} />
        <Timeline
          items={[...history.versions].reverse().map((v) => ({
            id: v.id,
            title: v.title,
            time: `${formatDate(v.effectiveFrom)} → ${v.effectiveTo ? formatDate(v.effectiveTo) : t('present')}`,
            body: `${nameOfDepartment(v.departmentId)} · ${nameOfGrade(v.gradeId)} · ${tr(`kindStatus.${v.status}`)}${v.changeReason ? ` · ${v.changeReason}` : ''}`,
          }))}
        />
      </Card>
      <Card>
        <CardHeader title={t('changes')} />
        {history.changes.length === 0 ? (
          <p className="text-body text-text-2">{t('noChanges')}</p>
        ) : (
          <Timeline
            items={history.changes.map((c) => ({
              id: c.id,
              title: tr(`kind.${c.kind}`),
              time: formatDate(c.createdAt),
              body: `${tr(`changeStatus.${c.status}`)} · ${t('effective', { date: formatDate(c.effectiveFrom) })}${c.reason ? ` · ${c.reason}` : ''}`,
            }))}
          />
        )}
      </Card>
    </div>
  );
}
