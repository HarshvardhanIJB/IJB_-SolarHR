'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DatePicker,
  EmptyState,
  Field,
  FormSection,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Save, Send, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { failedToLoad } from '../../lib/load-error-kind';
import { FieldEditor, type FieldSpec, type Value } from './editors';
import { LoadError } from '../load-error';
import { useRulesError, type FieldIssue } from './hooks';
import { IssueText } from './issues';
import { NoAccess } from './no-access';
import { VersionStatusBadge } from './status';

type Prov = { title: string; url: string };

/**
 * Edit a draft: dates, every field with an editor for its kind (table editors for slabs and
 * lookups, a formula editor with diagnostics and a test panel), a note, and a summary of what the
 * change will do. Problems come back against the field they belong to. Submit sends it to approval.
 */
export function EditVersionPage({ id }: { id: string }) {
  const today = useOrgToday();
  const t = useTranslations('rules.edit');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const utils = trpc.useUtils();
  const detail = trpc.rules.versions.get.useQuery({ id }, { retry: false });
  const summary = trpc.rules.versions.summary.useQuery({ id }, { retry: false });
  const pack = trpc.rules.packs.get.useQuery(
    { key: (detail.data?.packKey ?? '').replace(/:regime$/, '') || 'x', asOf: today },
    { enabled: !!detail.data, retry: false },
  );
  const [values, setValues] = useState<Record<string, Value>>({});
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [prov, setProv] = useState<Record<string, Prov>>({});
  const [issues, setIssues] = useState<FieldIssue[]>([]);
  const [dirty, setDirty] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    const d = detail.data;
    if (!d || loaded.current === d.id + d.fields.length) return;
    loaded.current = d.id + d.fields.length;
    setValues(Object.fromEntries(d.fields.map((f) => [f.field, f.value])));
    setFrom(d.effectiveFrom);
    setTo(d.effectiveTo);
    setNote(d.changeNote);
  }, [detail.data]);

  const save = trpc.rules.versions.save.useMutation();
  const submit = trpc.rules.versions.submit.useMutation();
  const discard = trpc.rules.versions.discard.useMutation({
    onSuccess: () => {
      toast({ title: t('discarded') });
      router.push('/staff/settings/rules/changes');
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const specs = useMemo(() => {
    const fields = pack.data?.pack.fields ?? [];
    if (detail.data?.packKey.endsWith(':regime'))
      return [
        { name: 'regime', kind: 'text', options: ['old_act', 'new_code'], label: t('regimeField') },
      ] as FieldSpec[];
    return fields;
  }, [pack.data, detail.data?.packKey, t]);

  if (detail.isLoading || pack.isLoading)
    return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(detail))
    return (
      <Page>
        <LoadError query={detail} />
      </Page>
    );
  if (detail.isLoadingError || !detail.data || detail.error?.data?.code === 'FORBIDDEN') {
    return detail.error?.data?.code === 'FORBIDDEN' ? (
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
  const d = detail.data;
  const baseKey = d.packKey.replace(/:regime$/, '');
  const editable = d.status === 'draft' && d.submission !== 'pending';
  const place = d.scope.state ? `${ts(d.scope.state as never)} (${d.scope.state})` : t('allIndia');
  const scope = { asOf: from ?? d.effectiveFrom, state: d.scope.state ?? '' };

  const patch = () => {
    const changed = Object.fromEntries(
      d.fields
        .filter((f) => JSON.stringify(values[f.field]) !== JSON.stringify(f.value))
        .map((f) => [f.field, values[f.field] as Value]),
    );
    return {
      ...(Object.keys(changed).length > 0 ? { values: changed } : {}),
      ...(from && from !== d.effectiveFrom ? { effectiveFrom: from } : {}),
      effectiveTo: to,
      changeNote: note,
      ...(Object.keys(prov).length > 0
        ? {
            provenance: Object.fromEntries(
              Object.entries(prov)
                .filter(([, p]) => p.title.trim())
                .map(([field, p]) => [
                  field,
                  {
                    sources: [
                      {
                        title: p.title.trim(),
                        ...(p.url.trim() ? { url: p.url.trim() } : {}),
                        kind: 'secondary' as const,
                      },
                    ],
                  },
                ]),
            ),
          }
        : {}),
    } as Parameters<typeof save.mutateAsync>[0]['patch'];
  };

  const focusFirst = (list: FieldIssue[]) => {
    const first = list[0];
    if (!first) return;
    requestAnimationFrame(() =>
      document.getElementById(`edit-${first.field}`)?.scrollIntoView({ block: 'center' }),
    );
  };

  /** Saves; returns true when stored. */
  const persist = async (): Promise<boolean> => {
    try {
      const result = await save.mutateAsync({ id, patch: patch() });
      if (!result.ok) {
        setIssues(result.issues);
        focusFirst(result.issues);
        toast({ title: t('hasProblems', { count: result.issues.length }), tone: 'negative' });
        return false;
      }
      setIssues([]);
      setDirty(false);
      loaded.current = null;
      await Promise.all([utils.rules.versions.invalidate(), utils.rules.packs.invalidate()]);
      return true;
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
      return false;
    }
  };

  const onSave = async () => {
    if (await persist()) toast({ title: t('saved'), tone: 'positive' });
  };
  const onSubmit = async () => {
    if (!(await persist())) return;
    try {
      const result = await submit.mutateAsync({ id });
      if (!result.ok) {
        setIssues(result.issues);
        focusFirst(result.issues);
        toast({ title: t('hasProblems', { count: result.issues.length }), tone: 'negative' });
        return;
      }
      toast({ title: t('submitted'), tone: 'positive' });
      await utils.rules.versions.invalidate();
      router.push(`/staff/settings/rules/versions/${id}`);
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    }
  };
  const edit = (field: string, value: Value) => {
    setValues((v) => ({ ...v, [field]: value }));
    setDirty(true);
    setIssues((list) => list.filter((i) => i.field !== field));
  };
  const s = summary.data;
  const versionIssues = issues.filter((i) => i.field === '_version');

  return (
    <Page>
      <PageHeader
        title={t('title', { pack: pack.data?.pack.label ?? baseKey })}
        subtitle={`${place} · ${t('from', { date: formatDate(d.effectiveFrom) })}`}
        back={{ href: `/staff/settings/rules/versions/${id}`, label: t('backToVersion') }}
        meta={<VersionStatusBadge version={d} />}
        actions={
          editable ? (
            <>
              <Button leading={<Save />} loading={save.isPending} onClick={() => void onSave()}>
                {t('save')}
              </Button>
              <Button
                variant="primary"
                leading={<Send />}
                loading={submit.isPending}
                onClick={() => void onSubmit()}
              >
                {t('submit')}
              </Button>
            </>
          ) : undefined
        }
      />
      {/* A refresh that failed keeps the version on screen, with the error above it. */}
      {detail.isError && (
        <div className="mb-6">
          <LoadError query={detail} />
        </div>
      )}
      {!editable ? (
        <Banner
          tone="warning"
          title={t('notEditableTitle')}
          action={
            <Button asChild size="sm">
              <Link href={`/staff/settings/rules/versions/${id}`}>{t('openVersion')}</Link>
            </Button>
          }
        >
          {t('notEditableBody')}
        </Banner>
      ) : (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
          <form
            className="flex min-w-0 flex-col"
            onSubmit={(e) => e.preventDefault()}
            aria-label={t('formLabel')}
          >
            {d.submission === 'sent_back' && (
              <Banner tone="warning" title={t('sentBackTitle')} className="mb-6">
                {t('sentBackBody')}
              </Banner>
            )}
            <FormSection title={t('sections.when')} description={t('sections.whenBody')}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('effectiveFrom')} required>
                  <DatePicker
                    value={from}
                    onValueChange={(v) => {
                      setFrom(v);
                      setDirty(true);
                    }}
                    placeholder={t('pickDate')}
                  />
                </Field>
                <Field
                  label={t('effectiveTo')}
                  optionalLabel={t('optional')}
                  hint={t('effectiveToHint')}
                >
                  <DatePicker
                    value={to}
                    onValueChange={(v) => {
                      setTo(v);
                      setDirty(true);
                    }}
                    placeholder={t('openEndedPlaceholder')}
                  />
                </Field>
              </div>
              <p className="text-callout text-text-2">{t('appliesTo', { place })}</p>
              {versionIssues.length > 0 && (
                <ul
                  role="alert"
                  className="flex flex-col gap-1.5 rounded-control bg-negative-soft px-3 py-2 text-callout text-negative-ink"
                >
                  {versionIssues.map((issue, i) => (
                    <li key={i}>
                      <IssueText issue={issue} />
                    </li>
                  ))}
                </ul>
              )}
            </FormSection>
            <FormSection title={t('sections.values')} description={t('sections.valuesBody')}>
              {specs.map((spec) => {
                const state = d.fields.find((f) => f.field === spec.name);
                const value = values[spec.name];
                if (!state || !value) return null;
                const changed = JSON.stringify(value) !== JSON.stringify(state.value);
                return (
                  <Card
                    key={spec.name}
                    as="section"
                    aria-labelledby={`label-${spec.name}`}
                    className="flex flex-col gap-3"
                    id={`edit-${spec.name}`}
                  >
                    <div>
                      <h3 id={`label-${spec.name}`} className="text-headline">
                        {spec.label ?? spec.name}
                      </h3>
                      <p className="text-caption text-text-2">
                        <span className="font-mono">{spec.name}</span>
                        {changed ? ` · ${t('changedMark')}` : ''}
                      </p>
                    </div>
                    <FieldEditor
                      packKey={d.packKey}
                      spec={spec}
                      value={value}
                      onChange={(v) => edit(spec.name, v)}
                      issues={issues}
                      scope={scope}
                    />
                    {changed && (
                      <details className="rounded-control border border-border px-3 py-2">
                        <summary className="cursor-pointer text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft">
                          {t('source')}
                        </summary>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <Field label={t('sourceTitle')} hint={t('sourceHint')}>
                            <Input
                              value={prov[spec.name]?.title ?? ''}
                              onChange={(e) => {
                                setProv((p) => ({
                                  ...p,
                                  [spec.name]: {
                                    title: e.target.value,
                                    url: p[spec.name]?.url ?? '',
                                  },
                                }));
                                setDirty(true);
                              }}
                            />
                          </Field>
                          <Field label={t('sourceUrl')} optionalLabel={t('optional')}>
                            <Input
                              inputMode="url"
                              value={prov[spec.name]?.url ?? ''}
                              onChange={(e) => {
                                setProv((p) => ({
                                  ...p,
                                  [spec.name]: {
                                    title: p[spec.name]?.title ?? '',
                                    url: e.target.value,
                                  },
                                }));
                                setDirty(true);
                              }}
                            />
                          </Field>
                        </div>
                      </details>
                    )}
                  </Card>
                );
              })}
            </FormSection>
            <FormSection title={t('sections.why')} description={t('sections.whyBody')}>
              <Field label={t('note')} optionalLabel={t('optional')}>
                <Textarea
                  rows={3}
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                    setDirty(true);
                  }}
                />
              </Field>
              <div>
                <Button
                  variant="destructive"
                  leading={<Trash2 />}
                  onClick={() => setDiscarding(true)}
                >
                  {t('discard')}
                </Button>
              </div>
            </FormSection>
          </form>
          <aside
            className="flex flex-col gap-4 lg:sticky lg:top-20 lg:self-start"
            aria-label={t('summary.title')}
          >
            <Card>
              <CardHeader
                title={t('summary.title')}
                subtitle={dirty ? t('summary.unsaved') : undefined}
              />
              {s ? (
                <ul className="flex flex-col gap-2 text-callout">
                  <li>{t('summary.fields', { count: s.changes.length })}</li>
                  {s.changes.map((c) => (
                    <li key={c.field} className="text-text-2">
                      <span className="font-mono text-caption">{c.field}</span>
                    </li>
                  ))}
                  {s.closes.map((c) => (
                    <li key={c.id}>
                      {t('summary.ends', { version: c.versionKey, end: formatDate(c.newEnd) })}
                    </li>
                  ))}
                  {s.retires && <li>{t('summary.retires', { version: s.retires.versionKey })}</li>}
                  {s.issues.length > 0 && (
                    <li className="text-negative-ink">
                      {t('summary.problems', { count: s.issues.length })}
                    </li>
                  )}
                </ul>
              ) : summary.isLoadingError ? (
                <LoadError query={summary} />
              ) : (
                <p className="text-callout text-text-2">{t('summary.loading')}</p>
              )}
              <p className="mt-3 text-callout text-text-2">{t('summary.approval')}</p>
              <Button asChild className="mt-3" size="sm">
                <Link href={`/staff/settings/rules/versions/${id}`}>{t('summary.review')}</Link>
              </Button>
            </Card>
          </aside>
        </div>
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
    </Page>
  );
}
