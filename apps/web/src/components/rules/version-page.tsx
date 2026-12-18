'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  formatDate,
  Page,
  PageSkeleton,
  RecordPage,
  TabPanel,
  Tag,
  toast,
} from '@solarhr/ui';
import { Copy, Pencil, Send, ShieldCheck, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { ApprovalPanel } from '../org/approval-panel';
import { useCan } from '../org/hooks';
import { ChangeList } from './change-diff';
import { CreateDraftDialog } from './create-draft-dialog';
import { FieldCard } from './field-card';
import { FormulaTestButton, type VariableDecl } from './formula-test-panel';
import { useRulesError } from './hooks';
import { IssueText } from './issues';
import { NoAccess } from './no-access';
import { VersionStatusBadge } from './status';

/**
 * One version of a pack. For a draft this is where it is reviewed: exactly what changes (before
 * and after of every field, the dates, the versions it ends or replaces) next to the approval,
 * so the approver sees what they are deciding.
 */
export function VersionPage({ id }: { id: string }) {
  const today = useOrgToday();
  const t = useTranslations('rules.version');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const utils = trpc.useUtils();
  const { can } = useCan();
  const [copying, setCopying] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const summary = trpc.rules.versions.summary.useQuery({ id }, { retry: false });
  const pack = trpc.rules.packs.get.useQuery(
    { key: (summary.data?.version.packKey ?? '').replace(/:regime$/, '') || 'x', asOf: today },
    { enabled: !!summary.data, retry: false },
  );
  const refresh = () => {
    void utils.rules.versions.invalidate();
    void utils.rules.packs.invalidate();
  };
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const submit = trpc.rules.versions.submit.useMutation({
    onSuccess: (result) => {
      if (result.ok) toast({ title: t('submitted'), tone: 'positive' });
      else toast({ title: t('hasProblems'), tone: 'negative' });
      refresh();
    },
    onError,
  });
  const discard = trpc.rules.versions.discard.useMutation({
    onSuccess: () => {
      toast({ title: t('discarded') });
      router.push('/staff/settings/rules/changes');
    },
    onError,
  });

  if (summary.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(summary))
    return (
      <Page>
        <LoadError query={summary} />
      </Page>
    );
  if (summary.isLoadingError || !summary.data) {
    return summary.error?.data?.code === 'FORBIDDEN' ? (
      <NoAccess />
    ) : (
      <Page>
        <Card>
          <EmptyState
            illustration="search"
            title={t('notFoundTitle')}
            description={t('notFoundBody')}
            action={
              <Button asChild>
                <Link href="/staff/settings/rules">{t('back')}</Link>
              </Button>
            }
          />
        </Card>
      </Page>
    );
  }
  const { version, base, closes, retires, changes, dateChange, issues } = summary.data;
  const packDef = pack.data?.pack;
  const baseKey = version.packKey.replace(/:regime$/, '');
  const labels = Object.fromEntries(
    (packDef?.fields ?? []).map((f) => [f.name, f.label ?? f.name]),
  );
  const place = version.scope.state
    ? `${ts(version.scope.state as never)} (${version.scope.state})`
    : t('allIndia');
  const editable = version.status === 'draft' && version.submission !== 'pending';
  const canManage = can('rules.version.manage');
  const canVerify = can('rules.value.verify');
  const variablesOf = (name: string): VariableDecl[] =>
    (packDef?.fields.find((f) => f.name === name) as { variables?: VariableDecl[] } | undefined)
      ?.variables ?? [];
  const reviewing = version.status === 'draft' || !!base;

  return (
    <>
      <RecordPage
        notice={summary.isError ? <LoadError query={summary} /> : undefined}
        header={{
          title: t('title', {
            pack: packDef?.label ?? baseKey,
            date: formatDate(version.effectiveFrom),
          }),
          subtitle: `${place}${version.regime ? ` · ${t(`regime.${version.regime}`)}` : ''}`,
          back: { href: `/staff/settings/rules/${baseKey}`, label: t('backToPack') },
          meta: (
            <>
              <Tag>{version.versionKey}</Tag>
              <VersionStatusBadge version={version} />
              {version.replacesBase && <Badge tone="accent">{t('correction')}</Badge>}
            </>
          ),
          actions: (
            <>
              {editable && canManage && (
                <>
                  <Button asChild leading={<Pencil />}>
                    <Link href={`/staff/settings/rules/versions/${id}/edit`}>{t('edit')}</Link>
                  </Button>
                  <Button
                    variant="primary"
                    leading={<Send />}
                    loading={submit.isPending}
                    disabled={issues.length > 0}
                    onClick={() => submit.mutate({ id })}
                  >
                    {t('submit')}
                  </Button>
                  <Button
                    aria-label={t('discard')}
                    leading={<Trash2 />}
                    onClick={() => setDiscarding(true)}
                  >
                    {t('discard')}
                  </Button>
                </>
              )}
              {version.status === 'approved' && canManage && (
                <Button leading={<Copy />} onClick={() => setCopying(true)}>
                  {t('change')}
                </Button>
              )}
              {version.status === 'approved' && canVerify && version.unverifiedCount > 0 && (
                <Button asChild variant="primary" leading={<ShieldCheck />}>
                  <Link href={`/staff/settings/rules/versions/${id}/signoff`}>{t('signoff')}</Link>
                </Button>
              )}
            </>
          ),
        }}
        defaultTab={reviewing ? 'changes' : 'values'}
        tabs={[
          { value: 'changes', label: t('tabs.changes'), count: changes.length },
          { value: 'values', label: t('tabs.values') },
        ]}
        aside={
          <>
            <Card>
              <CardHeader title={t('about')} />
              <DescriptionList
                items={[
                  {
                    label: t('effective'),
                    value: (
                      <span className="num">
                        {formatDate(version.effectiveFrom)} →{' '}
                        {version.effectiveTo ? formatDate(version.effectiveTo) : t('open')}
                      </span>
                    ),
                  },
                  { label: t('madeBy'), value: version.createdByName ?? '—' },
                  { label: t('approvedBy'), value: version.approvedByName ?? '—' },
                  { label: t('origin'), value: t(`origins.${version.origin}` as never) },
                ]}
              />
            </Card>
          </>
        }
      >
        <TabPanel value="changes">
          <div className="flex flex-col gap-4">
            {version.request && version.status === 'draft' ? (
              <ApprovalPanel requestId={version.request.id} onDecided={refresh} />
            ) : null}
            {version.status === 'draft' && issues.length > 0 && (
              <Banner tone="negative" title={t('problemsTitle', { count: issues.length })}>
                <ul className="mt-1 flex flex-col gap-1">
                  {issues.map((issue, i) => (
                    <li key={i}>
                      <span className="font-mono text-caption">{issue.field}</span>:{' '}
                      <IssueText issue={issue} />
                    </li>
                  ))}
                </ul>
              </Banner>
            )}
            {version.submission === 'sent_back' && (
              <Banner tone="warning" title={t('sentBackTitle')}>
                {t('sentBackBody')}
              </Banner>
            )}
            {version.submission === 'rejected' && (
              <Banner tone="warning" title={t('rejectedTitle')}>
                {t('rejectedBody')}
              </Banner>
            )}
            {version.changeNote && (
              <Card>
                <CardHeader title={t('reason')} />
                <p className="text-body">{version.changeNote}</p>
              </Card>
            )}
            <Card>
              <CardHeader title={t('effect')} />
              <ul className="flex flex-col gap-2 text-body">
                <li>{t('effectStarts', { date: formatDate(version.effectiveFrom), place })}</li>
                {closes.map((c) => (
                  <li key={c.id}>
                    {t('effectEnds', {
                      version: c.versionKey,
                      from: formatDate(c.effectiveFrom),
                      end: formatDate(c.newEnd),
                    })}
                  </li>
                ))}
                {retires && <li>{t('effectRetires', { version: retires.versionKey })}</li>}
                {dateChange && base && (
                  <li>
                    {t('effectDates', {
                      from: formatDate(dateChange.baseFrom),
                      to: dateChange.baseTo ? formatDate(dateChange.baseTo) : t('open'),
                    })}
                  </li>
                )}
                <li className="text-text-2">{t('effectNothingElse')}</li>
              </ul>
            </Card>
            {base ? (
              <ChangeList changes={changes} labelOf={(f) => labels[f] ?? f} />
            ) : (
              <p className="text-callout text-text-2">{t('noBase')}</p>
            )}
          </div>
        </TabPanel>
        <TabPanel value="values">
          <div className="flex flex-col gap-4">
            {version.fields.map((f) => (
              <FieldCard
                key={f.field}
                field={f}
                actions={
                  f.kind === 'formula' || f.kind === 'components' ? (
                    <FormulaTestButton
                      packKey={baseKey}
                      field={f.field}
                      value={f.value}
                      variables={variablesOf(f.field)}
                      scope={{ asOf: version.effectiveFrom, state: version.scope.state ?? '' }}
                    />
                  ) : undefined
                }
              />
            ))}
          </div>
        </TabPanel>
      </RecordPage>
      {copying && (
        <CreateDraftDialog
          open={copying}
          onOpenChange={setCopying}
          base={{
            id: version.id,
            effectiveFrom: version.effectiveFrom,
            scope: version.scope,
            status: version.status,
          }}
        />
      )}
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={t('discardTitle')}
        description={t('discardBody')}
        confirmLabel={t('discard')}
        destructive
        onConfirm={() => discard.mutate({ id })}
      />
    </>
  );
}
