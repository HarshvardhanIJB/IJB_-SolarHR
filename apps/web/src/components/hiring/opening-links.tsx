'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  Combobox,
  Field,
  Input,
  Select,
  Switch,
  toast,
} from '@solarhr/ui';
import { Copy, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useHiringErrorText, type RouterOutputs } from './hooks';

type Opening = RouterOutputs['hiring']['openings']['get'];
const KINDS = ['job_board', 'referral', 'agency'] as const;

async function copy(path: string, done: () => void, failed: () => void) {
  try {
    await navigator.clipboard.writeText(`${window.location.origin}${path}`);
    done();
  } catch {
    failed();
  }
}

/** The opening's own link and the named tracking links (job boards, referrers) with copy buttons. */
export function OpeningLinks({ opening, canManage }: { opening: Opening; canManage: boolean }) {
  const t = useTranslations('hiring.links');
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  const positions = trpc.org.positions.list.useQuery(undefined, {
    retry: false,
    enabled: canManage,
  });
  const [kind, setKind] = useState<(typeof KINDS)[number]>('job_board');
  const [label, setLabel] = useState('');
  const [referrer, setReferrer] = useState<string | null>(null);

  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.hiring.openings.createLink.useMutation({
    onSuccess: () => {
      setLabel('');
      setReferrer(null);
      toast({ title: t('created'), tone: 'positive' });
      void utils.hiring.openings.invalidate();
    },
    onError,
  });
  const toggle = trpc.hiring.openings.setLinkActive.useMutation({
    onSuccess: () => void utils.hiring.openings.invalidate(),
    onError,
  });
  const employees = useMemo(
    () =>
      (positions.data ?? [])
        .filter((p) => p.holder)
        .map((p) => ({
          value: p.holder!.personId,
          label: p.holder!.fullName,
          hint: p.title,
        })),
    [positions.data],
  );
  const copied = () => toast({ title: t('copied'), tone: 'positive' });
  const failed = () => toast({ title: t('copyFailed'), tone: 'negative' });
  const live = opening.status === 'published';

  return (
    <div className="flex flex-col gap-4">
      {!opening.publicPath && (
        <Card>
          <p className="text-callout text-text-2">{t('notYet')}</p>
        </Card>
      )}
      {opening.publicPath && (
        <Card>
          <CardHeader title={t('mainTitle')} subtitle={t('mainBody')} />
          <div className="flex items-center gap-2">
            <code className="num min-w-0 flex-1 truncate rounded-control bg-surface-2 px-3 py-2 text-callout">
              {opening.publicPath}
            </code>
            <Button
              leading={<Copy />}
              onClick={() => void copy(opening.publicPath!, copied, failed)}
              aria-label={t('copyMain')}
            >
              {t('copy')}
            </Button>
          </div>
          {!live && <p className="mt-2 text-callout text-text-2">{t('notLive')}</p>}
        </Card>
      )}

      <Card>
        <CardHeader title={t('trackedTitle')} subtitle={t('trackedBody')} />
        {opening.trackingLinks.length === 0 ? (
          <p className="text-callout text-text-2">{t('none')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border" aria-label={t('trackedTitle')}>
            {opening.trackingLinks.map((link) => (
              <li key={link.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{link.label}</span>
                  <span className="num block truncate text-callout text-text-2">
                    {link.path ?? t('notYet')}
                  </span>
                </span>
                <Badge tone="neutral">{link.sourceTypeName}</Badge>
                {canManage && (
                  <Switch
                    checked={link.active}
                    onCheckedChange={(active) => toggle.mutate({ id: link.id, active })}
                    label={t('active')}
                  />
                )}
                <Button
                  leading={<Copy />}
                  disabled={!link.path}
                  onClick={() => link.path && void copy(link.path, copied, failed)}
                  aria-label={t('copyNamed', { name: link.label })}
                >
                  {t('copy')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canManage && opening.status !== 'closed' && (
        <Card>
          <CardHeader title={t('addTitle')} subtitle={t('addBody')} />
          <form
            className="grid gap-4 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate({
                openingId: opening.id,
                sourceTypeKey: kind,
                label: label.trim(),
                ...(kind === 'referral' && referrer ? { referrerPersonId: referrer } : {}),
              });
            }}
          >
            <Field label={t('kind')}>
              <Select
                value={kind}
                onValueChange={(v) => setKind(v as (typeof KINDS)[number])}
                options={KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))}
              />
            </Field>
            <Field label={t('label')} required hint={t('labelHint')}>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
            </Field>
            {kind === 'referral' && (
              <Field label={t('referrer')} className="sm:col-span-2" hint={t('referrerHint')}>
                <Combobox
                  value={referrer}
                  onValueChange={setReferrer}
                  options={employees}
                  placeholder={t('pickEmployee')}
                  searchPlaceholder={t('search')}
                  emptyText={t('noEmployees')}
                  aria-label={t('referrer')}
                />
              </Field>
            )}
            <div className="sm:col-span-2">
              <Button
                type="submit"
                variant="primary"
                leading={<Plus />}
                loading={create.isPending}
                disabled={label.trim().length < 2 || !opening.publicPath}
              >
                {t('add')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}
