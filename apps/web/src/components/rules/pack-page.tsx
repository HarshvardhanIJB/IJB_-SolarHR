'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  EmptyState,
  Field,
  formatDate,
  Page,
  PageSkeleton,
  RecordPage,
  Skeleton,
  TabPanel,
  Tag,
  toast,
} from '@solarhr/ui';
import { Download, FileSpreadsheet, Pencil, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { ChangeList } from './change-diff';
import { CreateDraftDialog } from './create-draft-dialog';
import { FieldCard } from './field-card';
import {
  downloadText,
  scopeQuery,
  useRulesError,
  type ReadScope,
  type VersionSummary,
} from './hooks';
import { NoAccess } from './no-access';
import { ScopeBar } from './scope-bar';
import { VersionStatusBadge } from './status';
import { FormulaTestButton, type VariableDecl } from './formula-test-panel';

const stateName = (scope: VersionSummary['scope'], ts: (k: never) => string, all: string) =>
  scope.state ? `${ts(scope.state as never)} (${scope.state})` : all;

function versionTitle(
  v: VersionSummary,
  ts: (k: never) => string,
  all: string,
  t: (k: string, p?: Record<string, string>) => string,
) {
  const place = [stateName(v.scope, ts, all), v.scope.entity, v.scope.grade]
    .filter(Boolean)
    .join(' · ');
  const regime = v.regime ? ` · ${t(`regime.${v.regime}`)}` : '';
  return `${place}${regime}`;
}

/** One rule pack: the values in force for a date and place, the version timeline, change log and regime by state. */
export function PackPage({
  packKey,
  initial,
  selected,
}: {
  packKey: string;
  initial: ReadScope;
  selected?: string | undefined;
}) {
  const t = useTranslations('rules.pack');
  const ts = useTranslations('rules.states');
  const tc = useTranslations('rules.common');
  const errorText = useRulesError();
  const router = useRouter();
  const { can } = useCan();
  const [scope, setScope] = useState<ReadScope>(initial);
  const [choice, setChoice] = useState<string | undefined>(selected);
  const [creating, setCreating] = useState(false);
  const view = trpc.rules.packs.get.useQuery(
    { key: packKey, asOf: scope.asOf, ...(scope.state ? { state: scope.state } : {}) },
    { retry: false },
  );
  const versionId = choice ?? view.data?.resolved.version?.id;
  const detail = trpc.rules.versions.get.useQuery(
    { id: versionId as string },
    { enabled: !!versionId, retry: false },
  );
  const exportPack = trpc.rules.file.export.useMutation({
    onSuccess: (file) => {
      downloadText(file.fileName, file.json);
      toast({ title: t('exported', { versions: file.versions }), tone: 'positive' });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const change = (next: ReadScope) => {
    setScope(next);
    setChoice(undefined);
    router.replace(scopeQuery(next), { scroll: false });
  };

  const sameScope = useMemo(
    () =>
      (view.data?.versions ?? []).filter(
        (v) =>
          v.packKey === packKey &&
          v.scope.state === (detail.data?.scope.state ?? (scope.state || undefined)) &&
          v.regime === (detail.data?.regime ?? null) &&
          v.status !== 'draft',
      ),
    [view.data, packKey, detail.data, scope.state],
  );

  if (view.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(view))
    return (
      <Page>
        <LoadError query={view} />
      </Page>
    );
  if (view.isLoadingError || !view.data) {
    return view.error?.data?.code === 'FORBIDDEN' ? (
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
  const { pack, resolved, versions } = view.data;
  const shown = detail.data;
  const tableFields = pack.fields.filter(
    (f) => f.kind === 'slabs' || f.kind === 'lookup' || f.kind === 'calendar',
  );
  const place = scope.state ? `${ts(scope.state as never)} (${scope.state})` : t('allIndia');
  const canManage = can('rules.version.manage');
  const canVerify = can('rules.value.verify');
  const base = shown ?? resolved.version;

  return (
    <>
      <RecordPage
        notice={view.isError ? <LoadError query={view} /> : undefined}
        header={{
          title: pack.label,
          subtitle: pack.description ?? pack.key,
          back: { href: `/staff/settings/rules${scopeQuery(scope)}`, label: t('back') },
          meta: (
            <>
              <Tag>{pack.key}</Tag>
              {pack.regimeAware && <Badge tone="accent">{t('regimeAware')}</Badge>}
              {shown && <VersionStatusBadge version={shown} />}
            </>
          ),
          actions: (
            <>
              {canManage && base && (
                <Button variant="primary" leading={<Pencil />} onClick={() => setCreating(true)}>
                  {t('change')}
                </Button>
              )}
              {canManage && base && tableFields.length > 0 && (
                <Button asChild leading={<FileSpreadsheet />}>
                  <Link
                    href={`/staff/settings/rules/${pack.key}/upload${scopeQuery(scope, { v: base.id })}`}
                  >
                    {t('upload')}
                  </Link>
                </Button>
              )}
              {canVerify && shown && shown.status === 'approved' && shown.unverifiedCount > 0 && (
                <Button asChild leading={<ShieldCheck />}>
                  <Link href={`/staff/settings/rules/versions/${shown.id}/signoff`}>
                    {t('signoff')}
                  </Link>
                </Button>
              )}
              <Button
                aria-label={t('exportPack')}
                leading={<Download />}
                loading={exportPack.isPending}
                onClick={() => exportPack.mutate({ packKeys: [pack.key] })}
              >
                {t('exportPack')}
              </Button>
            </>
          ),
        }}
        tabs={[
          { value: 'values', label: t('tabs.values') },
          { value: 'versions', label: t('tabs.versions') },
          { value: 'changes', label: t('tabs.changes') },
          ...(pack.regimeAware ? [{ value: 'regime', label: t('tabs.regime') }] : []),
        ]}
        aside={
          <Card>
            <CardHeader title={t('timeline')} subtitle={t('timelineBody')} />
            {sameScope.length === 0 ? (
              <p className="text-callout text-text-2">{t('timelineEmpty')}</p>
            ) : (
              <ol className="flex flex-col gap-1" aria-label={t('timeline')}>
                {[...sameScope].reverse().map((v) => (
                  <li key={v.id}>
                    <button
                      type="button"
                      aria-current={v.id === versionId ? 'true' : undefined}
                      onClick={() => setChoice(v.id)}
                      className={
                        'flex w-full flex-col items-start gap-0.5 px-3 py-2 text-left outline-none focus-visible:ring-3 focus-visible:ring-accent-soft ' +
                        (v.id === versionId
                          ? 'border-l-2 border-accent'
                          : 'border-l-2 border-transparent hover:border-border-strong')
                      }
                    >
                      <span className="num text-body font-medium">
                        {formatDate(v.effectiveFrom)} →{' '}
                        {v.effectiveTo ? formatDate(v.effectiveTo) : t('open')}
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-callout text-text-2">
                        <VersionStatusBadge version={v} />
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        }
      >
        <TabPanel value="values">
          <div className="flex flex-col gap-4">
            <ScopeBar scope={scope} onChange={change} />
            {resolved.version === null && !choice && (
              <Banner
                tone="warning"
                title={t('noRuleTitle', { place, date: formatDate(scope.asOf) })}
              >
                {resolved.reason === 'no_regime' ? t('noRegimeBody') : t('noRuleBody')}
              </Banner>
            )}
            {detail.isLoading && versionId && <Skeleton className="h-48" rounded="card" />}
            {detail.isError && <LoadError query={detail} />}
            {shown && (
              <>
                <Card>
                  <dl className="grid gap-x-6 gap-y-2 text-callout sm:grid-cols-2">
                    <Meta label={t('appliesTo')}>
                      {versionTitle(shown, ts as never, t('allIndia'), t as never)}
                    </Meta>
                    <Meta label={t('effective')}>
                      <span className="num">
                        {formatDate(shown.effectiveFrom)} →{' '}
                        {shown.effectiveTo ? formatDate(shown.effectiveTo) : t('open')}
                      </span>
                    </Meta>
                    <Meta label={t('changeNote')}>{shown.changeNote || '—'}</Meta>
                    <Meta label={t('approvedBy')}>
                      {shown.approvedByName
                        ? `${shown.approvedByName}${shown.approvedAt ? `, ${formatDate(shown.approvedAt)}` : ''}`
                        : shown.origin === 'seed'
                          ? t('seeded')
                          : '—'}
                    </Meta>
                  </dl>
                  <p className="mt-3 text-callout text-text-2">
                    {t('verifiedCount', {
                      verified: shown.fields.length - shown.unverifiedCount,
                      total: shown.fields.length,
                    })}
                  </p>
                </Card>
                {shown.fields.map((f) => (
                  <FieldCard
                    key={f.field}
                    field={f}
                    actions={
                      f.kind === 'formula' || f.kind === 'components' ? (
                        <FormulaTestButton
                          packKey={pack.key}
                          field={f.field}
                          value={f.value}
                          scope={scope}
                          variables={variablesOf(pack, f.field)}
                        />
                      ) : undefined
                    }
                  />
                ))}
                <p>
                  <Link
                    className="text-callout text-accent-ink hover:underline"
                    href={`/staff/settings/rules/versions/${shown.id}`}
                  >
                    {t('openVersion')}
                  </Link>
                </p>
              </>
            )}
          </div>
        </TabPanel>
        <TabPanel value="versions">
          <VersionsTable
            versions={versions}
            onOpen={(id) => router.push(`/staff/settings/rules/versions/${id}`)}
            title={(v) => versionTitle(v, ts as never, t('allIndia'), t as never)}
          />
        </TabPanel>
        <TabPanel value="changes">
          <ChangeLogTab
            packKey={pack.key}
            labels={Object.fromEntries(pack.fields.map((f) => [f.name, f.label ?? f.name]))}
          />
        </TabPanel>
        {pack.regimeAware && (
          <TabPanel value="regime">
            <RegimeTab
              packKey={pack.key}
              asOf={scope.asOf}
              onAsOf={(d) => change({ ...scope, asOf: d })}
            />
          </TabPanel>
        )}
      </RecordPage>
      {creating && base && (
        <CreateDraftDialog open={creating} onOpenChange={setCreating} base={base} />
      )}
      <span className="sr-only" aria-live="polite">
        {tc('loaded')}
      </span>
    </>
  );
}

/** Declared variables of a formula or components field. */
function variablesOf(
  pack: { fields: { name: string; kind: string }[] },
  name: string,
): VariableDecl[] {
  const spec = pack.fields.find((x) => x.name === name) as
    { variables?: VariableDecl[] } | undefined;
  return spec?.variables ?? [];
}

function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <dt className="text-caption text-text-2">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function VersionsTable({
  versions,
  onOpen,
  title,
}: {
  versions: VersionSummary[];
  onOpen: (id: string) => void;
  title: (v: VersionSummary) => string;
}) {
  const t = useTranslations('rules.pack');
  if (versions.length === 0)
    return <p className="text-callout text-text-2">{t('timelineEmpty')}</p>;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
        <table className="w-full min-w-[560px] border-collapse text-callout">
          <caption className="sr-only">{t('tabs.versions')}</caption>
          <thead className="bg-surface-2 text-left text-caption text-text-2">
            <tr>
              <th scope="col" className="px-4 py-2 font-medium">
                {t('cols.appliesTo')}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t('cols.from')}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t('cols.to')}
              </th>
              <th scope="col" className="px-4 py-2 font-medium">
                {t('cols.status')}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {versions.map((v) => (
              <tr key={v.id}>
                <td className="px-4 py-2">
                  <Link
                    className="text-accent-ink hover:underline"
                    href={`/staff/settings/rules/versions/${v.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpen(v.id);
                    }}
                  >
                    {title(v)}
                  </Link>
                </td>
                <td className="num px-4 py-2">{formatDate(v.effectiveFrom)}</td>
                <td className="num px-4 py-2">
                  {v.effectiveTo ? formatDate(v.effectiveTo) : t('open')}
                </td>
                <td className="px-4 py-2">
                  <VersionStatusBadge version={v} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ChangeLogTab({ packKey, labels }: { packKey: string; labels: Record<string, string> }) {
  const t = useTranslations('rules.changelog');
  const ts = useTranslations('rules.states');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const log = trpc.rules.changelog.pack.useQuery(
    { packKey, ...(from ? { from } : {}), ...(to ? { to } : {}) },
    { retry: false },
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3" role="group" aria-label={t('window')}>
        <Field label={t('from')} className="w-44">
          <DatePicker value={from} onValueChange={setFrom} placeholder={t('anyDate')} />
        </Field>
        <Field label={t('to')} className="w-44">
          <DatePicker value={to} onValueChange={setTo} placeholder={t('anyDate')} />
        </Field>
        {(from || to) && (
          <Button
            variant="ghost"
            onClick={() => {
              setFrom(null);
              setTo(null);
            }}
          >
            {t('clear')}
          </Button>
        )}
      </div>
      {log.isLoading && <Skeleton className="h-40" rounded="card" />}
      {log.isError && <LoadError query={log} />}
      {log.data && log.data.length === 0 && (
        <p className="text-callout text-text-2">{t('empty')}</p>
      )}
      <ol className="flex flex-col gap-4" aria-label={t('title')}>
        {(log.data ?? []).map((e) => (
          <li key={e.version.id}>
            <Card as="section" aria-labelledby={`log-${e.version.id}`}>
              <h3 id={`log-${e.version.id}`} className="text-headline">
                {t('entryTitle', {
                  place: e.version.scope.state
                    ? `${ts(e.version.scope.state as never)} (${e.version.scope.state})`
                    : t('allIndia'),
                  date: formatDate(e.version.effectiveFrom),
                })}
              </h3>
              <p className="mt-1 text-callout text-text-2">
                {e.initial
                  ? t('initial')
                  : t('changedBy', { name: e.changedByName ?? t('system') })}
                {' · '}
                <span className="num">{formatDate(e.changedAt)}</span>
                {e.approvedByName ? ` · ${t('approvedBy', { name: e.approvedByName })}` : ''}
                {e.approvalRequestId
                  ? ` · ${t('ref', { ref: e.approvalRequestId.slice(0, 8) })}`
                  : ''}
              </p>
              {e.version.changeNote && <p className="mt-2 text-callout">{e.version.changeNote}</p>}
              {!e.initial && (
                <div className="mt-4">
                  <ChangeList changes={e.changes} labelOf={(f) => labels[f] ?? f} />
                </div>
              )}
            </Card>
          </li>
        ))}
      </ol>
    </div>
  );
}

function RegimeTab({
  packKey,
  asOf,
  onAsOf,
}: {
  packKey: string;
  asOf: string;
  onAsOf: (d: string) => void;
}) {
  const t = useTranslations('rules.regime');
  const ts = useTranslations('rules.states');
  const regimes = trpc.rules.packs.regimes.useQuery({ key: packKey, asOf }, { retry: false });
  return (
    <div className="flex flex-col gap-4">
      <Field label={t('asOf')} className="w-44">
        <DatePicker
          clearable={false}
          value={asOf}
          onValueChange={(d) => d && onAsOf(d)}
          placeholder={t('asOf')}
        />
      </Field>
      <p className="text-callout text-text-2">{t('body')}</p>
      {regimes.isLoading && <Skeleton className="h-40" rounded="card" />}
      {regimes.isError && <LoadError query={regimes} />}
      <div className="grid grid-cols-[minmax(0,1fr)]">
        <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
          <table className="w-full border-collapse text-callout">
            <caption className="sr-only">{t('title')}</caption>
            <thead className="bg-surface-2 text-left text-caption text-text-2">
              <tr>
                <th scope="col" className="px-4 py-2 font-medium">
                  {t('state')}
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  {t('applies')}
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  {t('selector')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {(regimes.data ?? []).map((r) => (
                <tr key={r.state ?? 'all'}>
                  <td className="px-4 py-2">
                    {r.state ? `${ts(r.state as never)} (${r.state})` : t('allIndia')}
                  </td>
                  <td className="px-4 py-2">
                    {r.regime ? (
                      <Badge tone={r.regime === 'new_code' ? 'accent' : 'neutral'}>
                        {t(`names.${r.regime}`)}
                      </Badge>
                    ) : (
                      <span className="text-text-2">{t('none')}</span>
                    )}
                  </td>
                  <td className="px-4 py-2">
                    {r.versionId ? (
                      <Link
                        className="text-accent-ink hover:underline"
                        href={`/staff/settings/rules/versions/${r.versionId}`}
                      >
                        {t('openSelector')}
                      </Link>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
