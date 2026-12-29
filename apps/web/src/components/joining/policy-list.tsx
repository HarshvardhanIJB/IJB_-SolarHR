'use client';

import { Badge, Button, Dialog, DialogContent, Field, Textarea, toast } from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { Dated, DATE_TOKEN } from './dated';
import { SignBox, type Signature } from './sign-box';
import { useJoiningError, useT, type Welcome } from './hooks';

export type PolicyView = Welcome['policies'][number];

/**
 * The policies a person is asked to acknowledge: read the document first (it opens in its own tab),
 * then sign in the dialog. One list for the joiner's welcome page and for an existing employee on the
 * Company page: the services behind it (`joining.me.*`) serve a joiner and an employee alike, and the
 * person is always the signer. `onChanged` runs after anything that changes the list.
 */
export function PolicyList({
  policies,
  onChanged,
}: {
  policies: readonly PolicyView[];
  onChanged: () => void;
}) {
  const t = useT('welcome');
  const errorText = useJoiningError();
  const [signing, setSigning] = useState<PolicyView | null>(null);
  const [disclosure, setDisclosure] = useState<Record<string, string>>({});
  const open = trpc.joining.me.openPolicy.useMutation();
  const prepare = trpc.joining.me.prepareUndertaking.useMutation();
  const sign = trpc.joining.me.signPolicy.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const refresh = onChanged;

  const onSignPolicy = (policy: PolicyView) => (signature: Signature) =>
    sign.mutate(
      { ackId: policy.id, signature },
      {
        onSuccess: () => {
          setSigning(null);
          toast({ title: t('signedToast'), tone: 'positive' });
          refresh();
        },
        onError: fail,
      },
    );

  return (
    <>
      {policies.length === 0 ? (
        <p className="text-callout text-text-2">{t('noPolicies')}</p>
      ) : (
        <ul>
          {policies.map((p) => (
            <li
              key={p.id}
              className="flex flex-col gap-3 border-b border-border py-4 last:border-b-0"
              data-testid="policy-row"
              data-status={p.status}
              data-key={p.policyKey}
            >
              <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{p.policyTitle}</p>
                  <p className="text-callout text-text-2">{p.policyDescription}</p>
                  {p.dueDate && p.status !== 'signed' && (
                    <p className="mt-1 text-callout text-text-2">
                      <Dated text={t('signBy', { date: DATE_TOKEN })} date={p.dueDate} />
                      {p.overdue ? (
                        <Badge tone="negative" className="ml-2">
                          {t('overdue')}
                        </Badge>
                      ) : null}
                    </p>
                  )}
                </div>
                {p.status === 'signed' ? (
                  <Badge tone="positive">
                    <Dated
                      text={t('signedOn', { date: DATE_TOKEN })}
                      date={p.signedAt?.slice(0, 10)}
                    />
                  </Badge>
                ) : null}
              </div>
              {p.status !== 'signed' && (
                <div className="flex flex-col gap-3">
                  {p.kind === 'undertaking' && p.status === 'requested' && !p.preparing && (
                    <div className="flex flex-col gap-3">
                      {p.hasDisclosure && (
                        <Field label={t('disclosure')} hint={t('disclosureHint')}>
                          <Textarea
                            rows={3}
                            value={disclosure[p.id] ?? ''}
                            onChange={(e) =>
                              setDisclosure((d) => ({ ...d, [p.id]: e.target.value }))
                            }
                            data-testid="disclosure"
                          />
                        </Field>
                      )}
                      <Button
                        className="self-start"
                        loading={prepare.isPending}
                        data-testid="prepare-copy"
                        onClick={() =>
                          prepare.mutate(
                            {
                              ackId: p.id,
                              ...(disclosure[p.id]?.trim()
                                ? { disclosure: disclosure[p.id]!.trim() }
                                : {}),
                            },
                            { onSuccess: refresh, onError: fail },
                          )
                        }
                      >
                        {t('prepareCopy')}
                      </Button>
                    </div>
                  )}
                  {p.preparing && (
                    <p
                      className="text-callout text-text-2"
                      aria-live="polite"
                      data-testid="preparing"
                    >
                      {t('preparing')}
                    </p>
                  )}
                  {(p.kind === 'document' || p.status === 'ready') && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        leading={<ExternalLink aria-hidden="true" />}
                        loading={open.isPending}
                        data-testid="open-policy"
                        onClick={() =>
                          open.mutate(
                            { ackId: p.id },
                            {
                              onSuccess: (r) => {
                                if (r.state === 'ready') window.open(r.url, '_blank', 'noopener');
                                refresh();
                              },
                              onError: fail,
                            },
                          )
                        }
                      >
                        {t('open')}
                      </Button>
                      <Button
                        // The next thing to do carries the weight: reading first, then signing.
                        variant={p.opened ? 'primary' : 'secondary'}
                        disabled={!p.opened}
                        data-testid="sign-policy"
                        onClick={() => setSigning(p)}
                      >
                        {t('sign')}
                      </Button>
                      {!p.opened && (
                        <span className="self-center text-callout text-text-2">
                          {t('openFirst')}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog open={signing !== null} onOpenChange={(o) => !o && setSigning(null)}>
        <DialogContent
          title={t('signTitle', { title: signing?.policyTitle ?? '' })}
          description={t('signBody')}
          size="md"
        >
          {signing ? (
            <SignBox testId="sign-box" busy={sign.isPending} onSign={onSignPolicy(signing)} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
