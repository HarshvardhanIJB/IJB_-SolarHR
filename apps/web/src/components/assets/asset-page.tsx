'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DescriptionList,
  Page,
  PageHeader,
  PageSkeleton,
  Timeline,
  toast,
  Field,
  Input,
  MoneyInput,
} from '@solarhr/ui';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import {
  day,
  FilePick,
  money,
  openLink,
  sendFile,
  useErrorText,
  useFail,
  useNs,
} from '../records/shared';
import { NoOtherApprover } from '../records/no-other-approver';
import { AssetForm } from './asset-form';
import { statusTone } from './register-page';
import { LoadError } from '../load-error';

/** One piece of equipment: facts, history, photos and papers, and what can be done with it. */
export function AssetPage({ assetId }: { assetId: string }) {
  const t = useNs('assets.record');
  const ts = useNs('assets.status');
  const te = useNs('assets.event');
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const fail = useFail();
  const query = trpc.assets.register.get.useQuery({ assetId }, { retry: false });
  const documents = trpc.assets.register.documents.useQuery({ assetId }, { retry: false });
  const repair = trpc.assets.register.repair.useMutation();
  const writeOff = trpc.assets.register.writeOff.useMutation();
  const request = trpc.assets.register.uploadRequest.useMutation();
  const complete = trpc.assets.register.uploadComplete.useMutation();
  const download = trpc.assets.register.download.useMutation();
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState<'retired' | 'lost' | null>(null);
  // Writing off a held thing also decides what is recovered; null keeps the policy's figure.
  const [recovery, setRecovery] = useState<bigint | null>(null);
  const [why, setWhy] = useState('');
  const preview = trpc.assets.register.writeOffPreview.useQuery(
    { assetId },
    { enabled: asking === 'lost' && query.data?.status === 'issued', retry: false },
  );
  const refresh = () => void utils.assets.invalidate();

  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('history')} />;
  const asset = query.data;

  const upload =
    (typeKey: 'asset_photo' | 'asset_purchase', title: string) => async (file: File) => {
      await sendFile(
        file,
        (meta) => request.mutateAsync({ assetId, typeKey, title, ...meta }),
        (intentId) => complete.mutateAsync({ assetId, intentId }),
      );
      refresh();
    };

  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/assets', label: t('back') }}
        title={`${asset.name}`}
        subtitle={asset.tag}
        meta={<Badge tone={statusTone[asset.status]}>{ts(asset.status)}</Badge>}
        actions={
          asset.can.manage && (
            <>
              <Button onClick={() => setEditing(true)}>{t('edit')}</Button>
              {(asset.status === 'in_stock' || asset.status === 'under_repair') && (
                <Button
                  loading={repair.isPending}
                  onClick={() =>
                    repair.mutate(
                      { assetId, underRepair: asset.status === 'in_stock' },
                      { onSuccess: refresh, onError: fail },
                    )
                  }
                >
                  {asset.status === 'in_stock' ? t('repair') : t('repaired')}
                </Button>
              )}
              {!asset.writeOff && asset.status !== 'retired' && asset.status !== 'lost' && (
                <>
                  {asset.status !== 'issued' && (
                    <Button onClick={() => setAsking('retired')}>{t('retire')}</Button>
                  )}
                  <Button variant="destructive" onClick={() => setAsking('lost')}>
                    {t('lost')}
                  </Button>
                </>
              )}
            </>
          )
        }
      />
      {/* A refresh that failed leaves the asset on screen with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {asset.writeOff && (
        <Banner
          tone="warning"
          title={t('waiting', { status: ts(asset.writeOff.toStatus) })}
          className="mb-6"
        >
          {t('reasonGiven', { reason: asset.writeOff.reason })}
        </Banner>
      )}
      {asset.writeOff?.approvalRequestId && (
        <NoOtherApprover requestId={asset.writeOff.approvalRequestId} takeBack />
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card>
            <DescriptionList
              columns={2}
              items={[
                { label: t('type'), value: asset.typeName },
                { label: t('serial'), value: asset.serialNo ?? '—' },
                {
                  label: t('holder'),
                  value: asset.holderId ? (
                    asset.holderOpens ? (
                      <Link
                        href={`/staff/people/${asset.holderId}`}
                        className="rounded-control text-accent-ink hover:underline"
                      >
                        {asset.holderName}
                      </Link>
                    ) : (
                      asset.holderName
                    )
                  ) : (
                    '—'
                  ),
                },
                { label: t('department'), value: asset.department ?? '—' },
                { label: t('location'), value: asset.location ?? '—' },
                {
                  label: t('purchased'),
                  value: asset.purchaseDate ? day(asset.purchaseDate) : '—',
                },
                {
                  label: t('value'),
                  value: asset.purchaseValuePaise ? money(asset.purchaseValuePaise) : '—',
                },
                { label: t('warranty'), value: asset.warrantyEnd ? day(asset.warrantyEnd) : '—' },
                { label: t('note'), value: asset.note ?? '—' },
              ]}
            />
          </Card>
          <Card>
            <CardHeader title={t('documents')} />
            {documents.isLoadingError && <LoadError query={documents} />}
            {!documents.isLoadingError && (documents.data ?? []).length === 0 && (
              <p className="mb-4 text-callout text-text-2">{t('noDocuments')}</p>
            )}
            <ul className="mb-4 flex flex-col gap-2">
              {(documents.data ?? []).map((doc) => (
                <li key={doc.id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-body">
                    {doc.typeName}: {doc.title}
                  </span>
                  <Button
                    size="sm"
                    onClick={() =>
                      download.mutate(
                        { assetId, documentId: doc.id },
                        { onSuccess: openLink, onError: fail },
                      )
                    }
                  >
                    {t('open')}
                  </Button>
                </li>
              ))}
            </ul>
            {asset.can.manage && (
              <div className="grid gap-3 sm:grid-cols-2">
                <FilePick
                  camera
                  accept="image/jpeg,image/png,image/webp"
                  title={t('addPhoto')}
                  onFile={upload('asset_photo', asset.tag)}
                />
                <FilePick title={t('addPaper')} onFile={upload('asset_purchase', asset.tag)} />
              </div>
            )}
          </Card>
        </div>
        <Card>
          <CardHeader title={t('history')} />
          <Timeline
            items={asset.history.map((h) => ({
              id: h.id,
              title: te(h.kind),
              time: day(h.onDate),
              dateTime: h.onDate,
              ...(h.actorName ? { actor: h.actorName } : {}),
              ...(h.personName ? { body: h.personName } : {}),
              tone: h.kind === 'lost' || h.kind === 'not_returned' ? 'negative' : 'accent',
            }))}
          />
        </Card>
      </div>
      {editing && (
        <AssetForm
          open={editing}
          onOpenChange={setEditing}
          assetId={assetId}
          initial={{
            typeId: asset.typeId,
            tag: asset.tag,
            serialNo: asset.serialNo ?? '',
            name: asset.name,
            purchaseDate: asset.purchaseDate ?? '',
            purchaseValue: asset.purchaseValuePaise ? BigInt(asset.purchaseValuePaise) : null,
            warrantyEnd: asset.warrantyEnd ?? '',
            locationId: asset.locationId ?? '',
            legalEntityId: asset.legalEntityId ?? '',
            departmentId: asset.departmentId ?? '',
            note: asset.note ?? '',
          }}
        />
      )}
      <ReasonDialog
        open={asking !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking === 'lost' ? t('lostTitle') : t('retireTitle')}
        description={t('writeOffBody')}
        label={t('reason')}
        confirm={asking === 'lost' ? t('lost') : t('retire')}
        loading={writeOff.isPending}
        {...(asking === 'lost' && preview.data
          ? {
              extra: (
                <>
                  <Field label={t('recover')}>
                    <MoneyInput
                      value={recovery ?? BigInt(preview.data.recoveryPaise)}
                      onValueChange={setRecovery}
                    />
                  </Field>
                  {recovery !== null && (
                    <Field label={t('recoverReason')}>
                      <Input value={why} onChange={(e) => setWhy(e.target.value)} />
                    </Field>
                  )}
                </>
              ),
            }
          : {})}
        onConfirm={(reason) =>
          asking &&
          writeOff.mutate(
            {
              assetId,
              toStatus: asking,
              reason,
              ...(recovery === null
                ? {}
                : { recoveryPaise: String(recovery), recoveryReason: why }),
            },
            {
              onSuccess: () => {
                setAsking(null);
                toast({ title: t('sent'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </Page>
  );
}
