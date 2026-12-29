'use client';

import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  SegmentedControl,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { CONDITIONS, type Condition } from '@solarhr/module-assets/pure';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  day,
  openLink,
  Row,
  sendFile,
  useErrorText,
  useFail,
  useNs,
  useReturnFocus,
} from '../records/shared';
import { AssetsNav } from './nav';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';

/** Who was given what; take things back and chase signatures. */
export function HandoversPage() {
  const t = useNs('assets.handovers');
  const tc = useNs('assets.condition');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const [view, setView] = useUrlParam<'all' | 'waiting'>('view', 'all', ['all', 'waiting']);
  const query = trpc.assets.handover.list.useQuery(
    { waiting: view === 'waiting' },
    { retry: false },
  );
  const options = trpc.assets.options.useQuery(undefined, { retry: false });
  const ask = trpc.assets.handover.askAgain.useMutation();
  const paper = trpc.assets.handover.document.useMutation();
  const takeBack = trpc.assets.handover.returnItem.useMutation();
  const photoRequest = trpc.assets.register.uploadRequest.useMutation();
  const photoComplete = trpc.assets.register.uploadComplete.useMutation();
  const [photo, setPhoto] = useState<File | null>(null);
  const [returning, setReturning] = useState<{
    id: string;
    item: string;
    assetId: string | null;
  } | null>(null);
  useReturnFocus(returning !== null);
  const [condition, setCondition] = useState<Condition>('good');
  const [note, setNote] = useState('');
  const refresh = () => void utils.assets.invalidate();
  const canManage = options.data?.can.manage;

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canManage && (
            <Button asChild variant="primary" leading={<Plus aria-hidden="true" />}>
              <Link href="/staff/assets/handovers/new">{t('new')}</Link>
            </Button>
          )
        }
        tabs={<AssetsNav inHeader />}
      />
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('title')}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'all', label: t('all') },
            { value: 'waiting', label: t('waitingOnly') },
          ]}
        />
      </div>
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {query.isLoading ? (
        <Skeleton className="h-64 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {query.data!.map((handover) => (
            <Card key={handover.id} data-testid="handover">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-headline">{handover.personName}</h2>
                  <p className="text-callout text-text-2">
                    {t('issuedOn', { date: day(handover.issuedOn) })}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={handover.signing === 'signed' ? 'positive' : 'warning'}>
                    {t(handover.signing)}
                  </Badge>
                  {handover.signing === 'unavailable' && canManage && (
                    <Button
                      size="sm"
                      onClick={() =>
                        ask.mutate(
                          { handoverId: handover.id },
                          {
                            onSuccess: () => {
                              toast({ title: t('asked'), tone: 'positive' });
                              refresh();
                            },
                            onError: fail,
                          },
                        )
                      }
                    >
                      {t('askAgain')}
                    </Button>
                  )}
                  {handover.signing !== 'unavailable' && (
                    <Button
                      size="sm"
                      onClick={() =>
                        paper.mutate(
                          { handoverId: handover.id },
                          { onSuccess: openLink, onError: fail },
                        )
                      }
                    >
                      {t('paper')}
                    </Button>
                  )}
                </div>
              </div>
              <ul className="mt-2">
                {handover.items.map((item) => (
                  <Row
                    key={item.id}
                    actions={
                      item.outcome === 'held' ? (
                        canManage && (
                          <Button
                            size="sm"
                            onClick={() => {
                              setCondition('good');
                              setNote('');
                              setPhoto(null);
                              setReturning({
                                id: item.id,
                                item: item.description,
                                assetId: item.assetId,
                              });
                            }}
                          >
                            {t('takeBack')}
                          </Button>
                        )
                      ) : (
                        <Badge tone="neutral">{item.returnedOn ? day(item.returnedOn) : '—'}</Badge>
                      )
                    }
                  >
                    <p className="text-body">{item.description}</p>
                  </Row>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={returning !== null} onOpenChange={(o) => !o && setReturning(null)}>
        <DialogContent
          title={t('returnTitle', { item: returning?.item ?? '' })}
          size="sm"
          footer={
            <Button
              variant="primary"
              loading={takeBack.isPending}
              onClick={() =>
                returning &&
                takeBack.mutate(
                  { holdingId: returning.id, condition, note: note || null },
                  {
                    onSuccess: () => {
                      const assetId = returning.assetId;
                      if (assetId && photo) {
                        sendFile(
                          photo,
                          (meta) =>
                            photoRequest.mutateAsync({
                              assetId,
                              typeKey: 'asset_photo',
                              title: t('photoAtReturn'),
                              ...meta,
                            }),
                          (intentId) => photoComplete.mutateAsync({ assetId, intentId }),
                        ).catch(fail);
                      }
                      setReturning(null);
                      toast({ title: t('returned'), tone: 'positive' });
                      refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {t('confirmReturn')}
            </Button>
          }
        >
          <div className="flex flex-col gap-4">
            <Field label={t('returnCondition')}>
              <Select
                value={condition}
                onValueChange={(v) => setCondition(v as Condition)}
                options={CONDITIONS.map((c) => ({ value: c, label: tc(c) }))}
              />
            </Field>
            <Field label={t('returnNote')}>
              <Input value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            {returning?.assetId && (
              <Field label={t('photo')}>
                <Input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
                />
              </Field>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
