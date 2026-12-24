'use client';

import {
  Banner,
  Button,
  Card,
  CollectionPage,
  EmptyState,
  Field,
  FileUploader,
  Input,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { LoadError } from '../load-error';
import { dayText, useBenefitAccess, useBenefitError, useMoney, type MemberRow } from './hooks';
import { EndCover, EsiReviews, type Review } from './esi-reviews';
import { Outstanding } from './outstanding';
import { BenefitsNav } from './section-nav';
import { MemberBadge } from './status';

const EVERY = 'every';

/** Everyone a policy covers, with the insurer's numbers and the e-cards. */
export function MembersPage() {
  const t = useTranslations('benefits.members');
  const relation = useTranslations('benefits.memberClass');
  const money = useMoney();
  const access = useBenefitAccess();
  const errorText = useBenefitError();
  const [policy, setPolicy] = useState(EVERY);
  const [numbering, setNumbering] = useState<MemberRow | null>(null);
  const [uploading, setUploading] = useState(false);
  const [ending, setEnding] = useState<Review | null>(null);
  const policies = trpc.benefits.policies.list.useQuery(undefined, { retry: false });
  const list = trpc.benefits.members.list.useQuery(policy === EVERY ? {} : { policyId: policy }, {
    retry: false,
  });
  const card = trpc.benefits.members.cardUrl.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.manage ? (
            <Button onClick={() => setUploading(true)} data-testid="upload-cards">
              {t('uploadCards')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <BenefitsNav />
            <EsiReviews />
            <Outstanding />
            <div className="max-w-sm">
              <Select
                value={policy}
                onValueChange={setPolicy}
                options={[
                  { value: EVERY, label: t('everyPolicy') },
                  ...(policies.data ?? []).map((p) => ({ value: p.id, label: p.name })),
                ]}
                aria-label={t('policy')}
              />
            </div>
            {list.isError && <LoadError query={list} />}
          </>
        }
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : list.data.length === 0 ? (
            <EmptyState
              illustration="people"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          ) : (
            <ul className="flex flex-col gap-2">
              {list.data.map((m) => (
                <li key={m.id}>
                  <Card className="flex flex-col gap-1" data-testid="member-row">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0">
                        <span className="block text-callout">
                          {m.fullName}{' '}
                          <span className="text-text-2">· {relation(m.memberClass)}</span>
                        </span>
                        <span className="block text-caption text-text-2">
                          {m.personName}
                          {m.employeeCode ? ` · ${m.employeeCode}` : ''} · {m.policyName}
                        </span>
                      </span>
                      <MemberBadge state={m.state} />
                    </div>
                    <p className="text-caption text-text-2">
                      {t('line', {
                        number: m.memberNumber,
                        sum: money(m.sumInsuredPaise),
                        from: dayText(m.coverFrom),
                      })}
                      {m.coverTo || m.state === 'ended'
                        ? ` · ${t('until', { to: dayText(m.lastDay) })}`
                        : ''}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {access.manage && (
                        <Button size="sm" onClick={() => setNumbering(m)}>
                          {t('setNumber')}
                        </Button>
                      )}
                      {m.cardId && (
                        <Button size="sm" onClick={() => card.mutate({ cardId: m.cardId! })}>
                          {t('openCard')}
                        </Button>
                      )}
                      {/* The whole family's cover on the policy, so it is offered on the employee. */}
                      {access.manage && m.memberClass === 'self' && m.state === 'covered' && (
                        <Button
                          size="sm"
                          data-testid="end-cover"
                          onClick={() =>
                            setEnding({
                              personId: m.personId,
                              fullName: m.personName,
                              policies: [{ policyId: m.policyId, name: m.policyName }],
                            })
                          }
                        >
                          {t('endCover')}
                        </Button>
                      )}
                    </div>
                  </Card>
                </li>
              ))}
            </ul>
          )
        }
      />
      {ending && <EndCover review={ending} onClose={() => setEnding(null)} />}
      {numbering && <NumberSheet member={numbering} onClose={() => setNumbering(null)} />}
      {uploading && (
        <CardUpload
          onClose={() => setUploading(false)}
          policies={(policies.data ?? []).filter((p) => p.status !== 'draft')}
        />
      )}
    </>
  );
}

function NumberSheet({ member, onClose }: { member: MemberRow; onClose: () => void }) {
  const t = useTranslations('benefits.members');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const [value, setValue] = useState(member.memberNumber);
  const [error, setError] = useState<string | null>(null);
  const save = trpc.benefits.members.setNumber.useMutation({
    onSuccess: () => {
      toast({ title: tc('saved'), tone: 'positive' });
      void utils.benefits.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('setNumber')}
        description={member.fullName}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() => save.mutate({ memberId: member.id, memberNumber: value })}
            >
              {tc('save')}
            </Button>
          </>
        }
      >
        <Field label={t('number')} required>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-label={t('number')}
          />
        </Field>
        {error && <Banner tone="negative" title={error} />}
      </SheetContent>
    </Sheet>
  );
}

/** One card or many: each file is named with its member's number (MEM-123.pdf). */
function CardUpload({
  onClose,
  policies,
}: {
  onClose: () => void;
  policies: { id: string; name: string }[];
}) {
  const t = useTranslations('benefits.cards');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const request = trpc.benefits.members.cardRequest.useMutation();
  const complete = trpc.benefits.members.cardComplete.useMutation();
  const [policy, setPolicy] = useState(policies[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<{ name: string; error: string | null }[]>([]);

  const send = async (files: File[]) => {
    setBusy(true);
    setResults([]);
    const out: { name: string; error: string | null }[] = [];
    for (const file of files) {
      try {
        const ticket = await request.mutateAsync({
          policyId: policy,
          memberNumber: file.name.replace(/\.[^.]*$/, ''),
          fileName: file.name,
          mediaType: file.type,
          sizeBytes: file.size,
        });
        await putToSignedUrl(ticket.url, ticket.headers, file, () => {});
        await complete.mutateAsync({ intentId: ticket.intentId });
        out.push({ name: file.name, error: null });
      } catch (e) {
        out.push({ name: file.name, error: errorText(e) });
      }
      setResults([...out]);
    }
    setBusy(false);
    void utils.benefits.invalidate();
  };

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={<Button onClick={onClose}>{tc('done')}</Button>}
      >
        <div className="flex flex-col gap-4">
          <Field label={t('policy')} required>
            <Select
              value={policy}
              onValueChange={setPolicy}
              options={policies.map((p) => ({ value: p.id, label: p.name }))}
              aria-label={t('policy')}
            />
          </Field>
          <FileUploader
            multiple
            accept="application/pdf,image/jpeg,image/png"
            title={t('files')}
            hint={t('hint')}
            disabled={busy || !policy}
            onFiles={(files) => void send(files)}
          />
          <ul className="flex flex-col gap-1" aria-live="polite">
            {results.map((r) => (
              <li key={r.name} className="text-callout" data-testid="card-result">
                {r.error ? `${r.name}: ${r.error}` : t('uploaded', { name: r.name })}
              </li>
            ))}
          </ul>
        </div>
      </SheetContent>
    </Sheet>
  );
}
