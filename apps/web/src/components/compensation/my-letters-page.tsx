'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { SignBox } from '../joining/sign-box';
import { openLink } from '../records/shared';
import { useCompError } from './hooks';
import { LoadError } from '../load-error';

/** The signed-in person's own pay revision letters, to read and sign. Never anyone else's. */
export function MyLettersPage() {
  const t = useTranslations('compensation.letters');
  const errorText = useCompError();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const utils = trpc.useUtils();
  const query = trpc.compensation.revisions.myLetters.useQuery(undefined, { retry: false });
  const open = trpc.compensation.revisions.letterLink.useMutation();
  const sign = trpc.compensation.revisions.signLetter.useMutation();
  if (query.isLoadingError)
    return (
      <Page width="reading">
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <LoadError query={query} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('title')} />;

  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {query.isError && <LoadError query={query} />}
      {query.data.length === 0 ? (
        <Card>
          <EmptyState
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {query.data.map((letter) => (
            <Card key={letter.revisionId} data-testid="my-letter">
              <CardHeader
                title={t('cardTitle')}
                subtitle={t('effective', { date: formatDate(letter.effectiveFrom) })}
                action={
                  <Badge tone={letter.signed ? 'positive' : 'accent'}>
                    {t(`status.${letter.signed ? 'acknowledged' : 'ready'}`)}
                  </Badge>
                }
              />
              {letter.available && (
                <Button
                  className="mt-4"
                  onClick={() =>
                    open.mutate(
                      { revisionId: letter.revisionId },
                      { onSuccess: openLink, onError: fail },
                    )
                  }
                >
                  {t('open')}
                </Button>
              )}
              {!letter.signed && letter.available && (
                <div className="mt-4">
                  <h3 className="mb-3 text-headline">{t('signTitle')}</h3>
                  <SignBox
                    testId="sign-pay-letter"
                    busy={sign.isPending}
                    onSign={(signature) =>
                      sign.mutate(
                        {
                          revisionId: letter.revisionId,
                          method: signature.method,
                          typedName: signature.typedName ?? null,
                          drawnPng: signature.drawnPng ?? null,
                        },
                        {
                          onSuccess: () => {
                            toast({ title: t('signed'), tone: 'positive' });
                            void utils.compensation.revisions.invalidate();
                          },
                          onError: fail,
                        },
                      )
                    }
                  />
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </Page>
  );
}
