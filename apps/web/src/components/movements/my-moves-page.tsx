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
  toast,
} from '@solarhr/ui';
import { trpc } from '../../trpc/client';
import { SignBox } from '../joining/sign-box';
import { day, openLink, useFail, useNs } from '../records/shared';
import { LoadError } from '../load-error';
import { BeforeAfter } from './shared';

/** The signed-in person's moves, with the letter to read and sign. */
export function MyMovesPage() {
  const t = useNs('movements.mine');
  const tk = useNs('movements.kind');
  const tl = useNs('movements.letter');
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.movements.mine.useQuery(undefined, {
    retry: false,
    // A letter is made by the worker a moment after the move takes effect.
    refetchInterval: (q) => (q.state.data?.some((m) => m.letter === 'queued') ? 2_000 : false),
  });
  const open = trpc.movements.letter.useMutation();
  const sign = trpc.movements.sign.useMutation();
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
      {/* A refresh that failed leaves the moves on screen with the error above them. */}
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} />
        </div>
      )}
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
          {query.data.map((move) => (
            <Card key={move.id} data-testid="my-move">
              <CardHeader
                title={tk(move.kind)}
                subtitle={t('effective', { date: day(move.effectiveOn) })}
                action={
                  move.status === 'applied' && (
                    <Badge tone={move.letter === 'acknowledged' ? 'positive' : 'accent'}>
                      {tl(move.letter)}
                    </Badge>
                  )
                }
              />
              <BeforeAfter before={move.before} after={move.after} />
              {(move.letter === 'ready' || move.letter === 'acknowledged') && (
                <Button
                  className="mt-4"
                  onClick={() =>
                    open.mutate({ movementId: move.id }, { onSuccess: openLink, onError: fail })
                  }
                >
                  {t('open')}
                </Button>
              )}
              {move.letter === 'ready' && (
                <div className="mt-4">
                  <h3 className="mb-3 text-headline">{t('signTitle')}</h3>
                  <SignBox
                    testId="sign-letter"
                    busy={sign.isPending}
                    onSign={(signature) =>
                      sign.mutate(
                        { movementId: move.id, signature },
                        {
                          onSuccess: () => {
                            toast({ title: t('signed'), tone: 'positive' });
                            void utils.movements.invalidate();
                            void utils.home.invalidate();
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
