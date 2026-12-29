'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
} from '@solarhr/ui';
import { FileText, Lock, PenLine } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { saveBase64 } from '../payroll-outputs/hooks';
import { day, openLink, useNs, useReturnFocus } from '../records/shared';
import { ExportDialog } from './export-dialog';
import { HoldDialog, type HoldChoice } from './hold-dialog';
import {
  onDay,
  StateBadge,
  useVaultFail,
  VaultLinks,
  type FileItem,
  type PersonFile,
} from './shared';

/** Everything held for one person, grouped, with what is missing from it. */
export function PersonFilePage({ personId }: { personId: string }) {
  const t = useNs('vault.file');
  const tg = useNs('vault.groups');
  const th = useNs('vault.hold');
  const te = useNs('vault.employment');
  const { can } = useCan();
  const file = trpc.vault.file.useQuery({ personId }, { retry: false });
  const cases = trpc.vault.holds.cases.useQuery(
    { personId },
    { retry: false, enabled: can('vault.hold.place') },
  );
  const [holding, setHolding] = useState<HoldChoice[] | null>(null);
  const [exporting, setExporting] = useState(false);
  const data = file.data;

  const personChoices = (): HoldChoice[] => [
    {
      value: personId,
      label: th('person', { name: data!.person.name }),
      targetKind: 'person',
      targetId: personId,
    },
    ...(cases.data ?? []).map((one) => ({
      value: one.id,
      label: th(one.kind, { date: onDay(one.openedOn) }),
      targetKind: one.kind,
      targetId: one.id,
    })),
  ];

  return (
    <Page>
      <PageHeader
        title={data?.person.name ?? t('title')}
        subtitle={
          data
            ? data.person.employmentType
              ? te(data.person.employmentType)
              : t('noKind')
            : undefined
        }
        back={{ href: '/staff/vault', label: t('back') }}
        actions={
          data ? (
            <div className="flex flex-wrap gap-2">
              {can('vault.export.request') && (
                <Button onClick={() => setExporting(true)} data-testid="ask-export">
                  {t('askExport')}
                </Button>
              )}
              {can('vault.hold.place') && (
                <Button onClick={() => setHolding(personChoices())} data-testid="place-hold">
                  {t('placeHold')}
                </Button>
              )}
            </div>
          ) : undefined
        }
        tabs={<VaultLinks can={can} inHeader />}
      />
      {file.isError && <LoadError query={file} />}
      {file.isLoading && <Skeleton className="h-64 w-full" rounded="card" />}
      {data && (
        <div className="flex flex-col gap-6">
          <Checklist lines={data.checklist} kind={data.person.employmentType} />
          {data.groups.map((group) =>
            group.items.length === 0 && group.hidden === 0 ? null : (
              <Card as="section" key={group.key} data-testid={`group-${group.key}`}>
                <CardHeader title={tg(group.key)} />
                <ul className="divide-y divide-border">
                  {group.items.map((item) => (
                    <FileRow
                      key={item.documentId}
                      personId={personId}
                      item={item}
                      onHold={
                        can('vault.hold.place')
                          ? () =>
                              setHolding([
                                {
                                  value: item.documentId,
                                  label: item.title,
                                  targetKind: 'document',
                                  targetId: item.documentId,
                                },
                              ])
                          : undefined
                      }
                    />
                  ))}
                </ul>
                {group.hidden > 0 && (
                  <p className="mt-2 flex items-center gap-2 text-callout text-text-2">
                    <Lock aria-hidden="true" className="size-4" />
                    {t('hidden', { count: group.hidden })}
                  </p>
                )}
              </Card>
            ),
          )}
        </div>
      )}
      <HoldDialog
        choices={holding ?? []}
        open={holding !== null}
        onClose={() => setHolding(null)}
      />
      {data && (
        <ExportDialog
          person={{ id: personId, name: data.person.name }}
          open={exporting}
          onClose={() => setExporting(false)}
        />
      )}
    </Page>
  );
}

function Checklist({
  lines,
  kind,
}: {
  lines: PersonFile['checklist'];
  kind: PersonFile['person']['employmentType'];
}) {
  const t = useNs('vault.file');
  return (
    <Card as="section" data-testid="checklist">
      <CardHeader title={t('checklist')} />
      {lines.length === 0 ? (
        <p className="text-callout text-text-2">{kind ? t('noChecklist') : t('noKindYet')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {lines.map((line) => (
            <li key={line.itemId} className="flex items-center justify-between gap-3 py-2">
              <span className="text-body">{line.label}</span>
              <StateBadge state={line.state} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function FileRow({
  personId,
  item,
  onHold,
}: {
  personId: string;
  item: FileItem;
  onHold: (() => void) | undefined;
}) {
  const t = useNs('vault.file');
  const fail = useVaultFail();
  const [asking, setAsking] = useState(false);
  const [signing, setSigning] = useState(false);
  useReturnFocus(asking);
  const [reason, setReason] = useState('');
  const open = trpc.vault.open.useMutation({
    onSuccess: (link) => {
      setAsking(false);
      openLink(link);
    },
    onError: fail,
  });
  const ids = { personId, documentId: item.documentId };
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="text-body">{item.title}</p>
        <p className="flex flex-wrap items-center gap-2 text-callout text-text-2">
          <span>{t('added', { type: item.typeName, date: onDay(item.createdAt) })}</span>
          {item.versions > 1 && <span>{t('versions', { count: item.versions })}</span>}
          {item.expiresOn && !item.expired && (
            <span>{t('expires', { date: day(item.expiresOn) })}</span>
          )}
          {item.expired && <Badge tone="negative">{t('expired')}</Badge>}
          {item.onPaper && <Badge tone="positive">{t('onPaper')}</Badge>}
          {item.signed && !item.onPaper && <Badge tone="positive">{t('signed')}</Badge>}
          {item.status === 'deleted' && <Badge tone="neutral">{t('removed')}</Badge>}
          {item.status === 'purge_due' && <Badge tone="warning">{t('purgeDue')}</Badge>}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button
          size="sm"
          leading={<FileText aria-hidden="true" />}
          loading={open.isPending}
          aria-label={t('openNamed', { title: item.title })}
          onClick={() => (item.needsReason ? setAsking(true) : open.mutate(ids))}
        >
          {t('open')}
        </Button>
        {item.signed && (
          <Button
            size="sm"
            leading={<PenLine aria-hidden="true" />}
            aria-label={t('signaturesNamed', { title: item.title })}
            onClick={() => setSigning(true)}
          >
            {t('signatures')}
          </Button>
        )}
        {onHold && (
          <Button
            size="sm"
            leading={<Lock aria-hidden="true" />}
            aria-label={t('holdNamed', { title: item.title })}
            onClick={onHold}
          >
            {t('hold')}
          </Button>
        )}
      </div>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent
          title={t('reasonTitle')}
          description={t('reasonBody')}
          footer={
            <Button
              variant="primary"
              loading={open.isPending}
              disabled={reason.trim().length < 3}
              onClick={() => open.mutate({ ...ids, reason: reason.trim() })}
            >
              {t('open')}
            </Button>
          }
        >
          <Field label={t('reasonLabel')} required>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} />
          </Field>
        </DialogContent>
      </Dialog>
      {signing && <Signatures {...ids} title={item.title} onClose={() => setSigning(false)} />}
    </li>
  );
}

function Signatures({
  personId,
  documentId,
  title,
  onClose,
}: {
  personId: string;
  documentId: string;
  title: string;
  onClose: () => void;
}) {
  const t = useNs('vault.file');
  const tm = useNs('vault.methods');
  useReturnFocus(true);
  const fail = useVaultFail();
  const list = trpc.vault.signatures.useQuery({ personId, documentId }, { retry: false });
  const evidence = trpc.vault.evidence.useMutation({
    onSuccess: (out) => saveBase64(out.base64, out.fileName, 'application/pdf'),
    onError: fail,
  });
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent title={t('signaturesNamed', { title })}>
        {list.isError && <LoadError query={list} />}
        {list.isLoading && <Skeleton className="h-16 w-full" rounded="card" />}
        {list.data?.length === 0 && <p className="text-callout text-text-2">{t('noRecord')}</p>}
        <ul className="divide-y divide-border">
          {(list.data ?? []).map((one, index) => (
            <li key={index} className="flex items-center justify-between gap-3 py-2">
              <span className="text-body">
                {one.signerName}
                <span className="block text-callout text-text-2">
                  {`${tm(one.method)}, ${onDay(one.signedAt)}`}
                </span>
              </span>
              <Button
                size="sm"
                loading={evidence.isPending}
                aria-label={t('evidenceNamed', { name: one.signerName })}
                onClick={() => evidence.mutate({ personId, documentId, index })}
              >
                {t('evidence')}
              </Button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
