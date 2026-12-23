'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  Field,
  PageSkeleton,
  RecordPage,
  Sheet,
  SheetContent,
  Textarea,
  TabPanel,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import type { Kind } from '@solarhr/module-incentives/client';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useIncentiveAccess, useIncentiveError, useStepText } from './hooks';
import { SchemeFormFields, formToSpec, specToForm, type FormState } from './scheme-form';

/** One scheme: every version in plain words, and a way to propose the next one from a date. */
export function SchemeRecord({ schemeId }: { schemeId: string }) {
  const t = useTranslations('incentives.scheme');
  const kindText = useTranslations('incentives.kind');
  const statusText = useTranslations('incentives.versionStatus');
  const stepText = useStepText();
  const access = useIncentiveAccess();
  const scheme = trpc.incentives.schemes.get.useQuery({ schemeId }, { retry: false });
  const [proposing, setProposing] = useState(false);
  if (scheme.isLoadingError)
    return (
      <div className="p-6">
        <LoadError query={scheme} />
      </div>
    );
  if (!scheme.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const s = scheme.data;
  return (
    <>
      <RecordPage
        notice={scheme.isError ? <LoadError query={scheme} /> : undefined}
        header={{
          title: s.name,
          subtitle: `${kindText(s.kind as never)} · ${s.code}`,
          back: { href: '/staff/incentives/schemes', label: t('back') },
          actions:
            access.schemeManage && s.next ? (
              <Button
                variant="primary"
                leading={<Plus />}
                onClick={() => setProposing(true)}
                data-testid="propose-version"
              >
                {t('propose')}
              </Button>
            ) : undefined,
        }}
        tabs={[{ value: 'versions', label: t('versions'), count: s.versions.length }]}
      >
        <TabPanel value="versions">
          <div className="flex flex-col gap-4">
            {s.versions.length === 0 && (
              <Banner tone="info" title={t('noVersionTitle')}>
                {t('noVersionText')}
              </Banner>
            )}
            {s.versions.map((v) => (
              <Card key={v.id} padding="md" data-testid="scheme-version" data-status={v.status}>
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h2 className="text-headline">
                    {v.effectiveTo
                      ? t('range', { from: dayText(v.effectiveFrom), to: dayText(v.effectiveTo) })
                      : t('from', { from: dayText(v.effectiveFrom) })}
                  </h2>
                  <Badge
                    tone={
                      v.status === 'approved'
                        ? 'positive'
                        : v.status === 'draft'
                          ? 'accent'
                          : 'neutral'
                    }
                    icon={false}
                  >
                    {statusText(v.status as never)}
                  </Badge>
                </div>
                {v.changeNote && <p className="mb-2 text-callout text-text-2">{v.changeNote}</p>}
                <ul className="flex flex-col gap-1 text-callout" data-testid="version-words">
                  {v.words.map((w, i) => (
                    <li key={i}>{stepText(w)}</li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </TabPanel>
      </RecordPage>
      {s.next && (
        <ProposeSheet
          open={proposing}
          onClose={() => setProposing(false)}
          schemeId={schemeId}
          kind={s.kind as Kind}
          start={specToForm(s.next)}
        />
      )}
    </>
  );
}

function ProposeSheet({
  open,
  onClose,
  schemeId,
  kind,
  start,
}: {
  open: boolean;
  onClose: () => void;
  schemeId: string;
  kind: Kind;
  start: FormState;
}) {
  const t = useTranslations('incentives.propose');
  const tc = useTranslations('incentives.common');
  const errorText = useIncentiveError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [form, setForm] = useState<FormState>(start);
  const [from, setFrom] = useState<string | null>(today);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const propose = trpc.incentives.schemes.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('proposed'), tone: 'positive' });
      void utils.incentives.invalidate();
      void utils.approvals.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    const spec = formToSpec(kind, form);
    if (!spec || !from || note.trim().length < 3) {
      setError(tc('incomplete'));
      return;
    }
    propose.mutate({ schemeId, effectiveFrom: from, changeNote: note.trim(), spec });
  };
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={propose.isPending}
              onClick={submit}
              data-testid="propose-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label={t('from')} required>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              today={today}
              clearable={false}
              aria-label={t('from')}
            />
          </Field>
          <Field label={t('note')} hint={t('noteHint')} required>
            <Textarea
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-label={t('note')}
              data-testid="propose-note"
            />
          </Field>
          <SchemeFormFields kind={kind} value={form} onChange={setForm} />
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
