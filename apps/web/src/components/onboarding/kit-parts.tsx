'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useCallback, useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { useOnboardingError, useT } from './hooks';
import {
  PagePreview,
  QuestionFields,
  SlotRow,
  useAnswers,
  useWhilePreparing,
  type KitOutputs,
  type PartView,
} from './kit-shared';

/*
 * The forms of others that ask for the signed-in person: their part as a manager, as finance,
 * safety or IT, or as a witness. Only that part is shown, filled and signed here.
 */

type Summary = KitOutputs['parts']['mine'][number];

export function KitPartsPage() {
  const t = useT('kit.parts');
  const query = trpc.joiningKit.parts.mine.useQuery(undefined, { retry: false });
  const [open, setOpen] = useState<Summary | null>(null);
  const rows = query.data ?? [];
  const sorted = [...rows].sort((a, b) => Number(b.waiting) - Number(a.waiting));
  const same = (a: Summary, b: Summary | null) =>
    b !== null && a.caseId === b.caseId && a.code === b.code && a.party === b.party;
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {failedToLoad(query) ? (
        <LoadError query={query} />
      ) : !query.data ? (
        <Skeleton className="h-64 w-full" rounded="card" />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_1.4fr]">
          <ul className="flex flex-col gap-2" data-testid="kit-parts">
            {sorted.map((row) => (
              <li key={`${row.caseId}-${row.code}-${row.party}`}>
                <Card padding="md" className="flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-callout font-medium">{row.joinerName}</p>
                      <p className="text-caption text-text-2">
                        {row.code} · {row.title}
                      </p>
                      <p className="text-caption text-text-2">
                        {t('joining', { date: formatDate(row.joiningDate) })} ·{' '}
                        {t(`party.${row.party}`)}
                      </p>
                    </div>
                    <Badge tone={row.waiting ? 'warning' : 'positive'}>
                      {row.waiting ? t('waiting') : t('done')}
                    </Badge>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-pressed={same(row, open)}
                    onClick={() => setOpen(row)}
                    data-testid={`part-${row.code}-${row.party}`}
                  >
                    {t('open')}
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
          {open && <Part key={`${open.caseId}-${open.code}-${open.party}`} summary={open} />}
        </div>
      )}
    </Page>
  );
}

function Part({ summary }: { summary: Summary }) {
  const errorText = useOnboardingError();
  const utils = trpc.useUtils();
  const load = trpc.joiningKit.parts.get.useMutation();
  const { mutateAsync } = load;
  const [view, setView] = useState<PartView | null>(null);
  const { caseId, code } = summary;
  // The queue never lists the joiner's own box.
  const party = summary.party as Exclude<Summary['party'], 'joiner'>;
  const refetch = useCallback(() => {
    void mutateAsync({ caseId, code, party })
      .then(setView)
      .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }));
    void utils.joiningKit.parts.mine.invalidate();
  }, [mutateAsync, caseId, code, party, errorText, utils]);
  useEffect(() => {
    void mutateAsync({ caseId, code, party }).then(setView);
  }, [mutateAsync, caseId, code, party]);
  if (!view) return <Skeleton className="h-96 w-full" rounded="card" />;
  return <PartBody view={view} refetch={refetch} />;
}

function PartBody({ view, refetch }: { view: PartView; refetch: () => void }) {
  const t = useT('kit.parts');
  const errorText = useOnboardingError();
  const answers = useAnswers(view.questions);
  const save = trpc.joiningKit.parts.save.useMutation();
  const prepare = trpc.joiningKit.parts.prepare.useMutation();
  const sign = trpc.joiningKit.parts.sign.useMutation();
  const file = trpc.joiningKit.parts.file.useMutation();
  useWhilePreparing(view.slots, refetch);
  const key = { caseId: view.caseId, code: view.code, party: view.party as 'manager' };
  return (
    <Card className="flex flex-col gap-4" data-testid="kit-part">
      <CardHeader title={view.title} subtitle={`${view.joinerName} · ${view.code}`} />
      {view.questions.length > 0 && (
        <>
          <QuestionFields questions={view.questions} answers={answers} />
          <Button
            variant="secondary"
            className="self-end"
            loading={save.isPending}
            disabled={!answers.dirty}
            data-testid="part-save"
            onClick={() =>
              void save
                .mutateAsync({ ...key, values: answers.changes })
                .then(() => {
                  answers.clear();
                  refetch();
                  toast({ title: t('saved'), tone: 'positive' });
                })
                .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
            }
          >
            {t('save')}
          </Button>
        </>
      )}
      <PagePreview html={view.html} title={view.title} />
      {view.slots.map((slot) => (
        <SlotRow
          key={slot.id}
          slot={slot}
          canSign
          prepare={async () => {
            await prepare.mutateAsync({ ...key, slot: slot.id });
            refetch();
          }}
          sign={async (renderId, signature) => {
            await sign.mutateAsync({ caseId: view.caseId, renderId, signature });
            toast({ title: t('signedToast'), tone: 'positive' });
            refetch();
          }}
          openPage={async (renderId) => {
            const result = await file.mutateAsync({ caseId: view.caseId, renderId });
            return result.state === 'ready' ? result.url : null;
          }}
        />
      ))}
    </Card>
  );
}
