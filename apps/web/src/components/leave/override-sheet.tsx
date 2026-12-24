'use client';

import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  Field,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, useFocusReturn, toDays } from './hooks';
import { NO_RULE_VALUES, Refusals, RuleFields, ruleInput } from './rule-fields';

/**
 * HR files leave for a person although a rule refuses it: the rules set aside are shown, a reason is
 * required, and a second person approves.
 */
export function OverrideSheet({ today, onClose }: { today: string; onClose: () => void }) {
  const t = useTranslations('leave.override');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const returnFocus = useFocusReturn();
  const options = trpc.leave.overrides.options.useQuery(undefined, { retry: false });
  const [personId, setPersonId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [reason, setReason] = useState('');
  const [why, setWhy] = useState('');
  const [extra, setExtra] = useState(NO_RULE_VALUES);
  const [failure, setFailure] = useState<string | null>(null);
  const ready = personId !== '' && typeId !== '' && from !== '' && to !== '' && to >= from;
  const input = {
    personId,
    leaveTypeId: typeId,
    fromDate: from,
    toDate: to,
    startPortion: 'full' as const,
    endPortion: 'full' as const,
    ...ruleInput(extra),
  };
  const preview = trpc.leave.overrides.preview.useQuery(input, {
    enabled: ready,
    retry: false,
    staleTime: 0,
  });
  const submit = trpc.leave.overrides.submit.useMutation();
  const data = preview.data;
  const canSend =
    ready && data?.overridable === true && reason.trim().length >= 3 && why.trim().length >= 10;
  const close = () => {
    onClose();
    returnFocus();
  };
  const send = async () => {
    setFailure(null);
    try {
      await submit.mutateAsync({ ...input, reason, overrideReason: why });
      await Promise.all([utils.leave.invalidate(), utils.approvals.invalidate()]);
      toast({ tone: 'positive', title: t('sent') });
      close();
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        title={t('title')}
        description={t('subtitle')}
        width="lg"
        footer={
          <div className="flex w-full justify-end gap-2">
            <Button onClick={close}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!canSend}
              loading={submit.isPending}
              onClick={send}
              data-testid="send-override"
            >
              {t('send')}
            </Button>
          </div>
        }
      >
        <form
          className="flex flex-col gap-5"
          aria-label={t('title')}
          onSubmit={(e) => {
            e.preventDefault();
            if (canSend) void send();
          }}
        >
          {failure && <Banner tone="negative" title={failure} />}
          {options.isError && <LoadError query={options} title={errorText(options.error)} />}
          <Field label={t('person')}>
            <Combobox
              aria-label={t('person')}
              value={personId || null}
              onValueChange={(v) => setPersonId(v ?? '')}
              options={(options.data?.people ?? []).map((p) => ({ value: p.id, label: p.name }))}
            />
          </Field>
          <Field label={t('type')}>
            <Select
              aria-label={t('type')}
              value={typeId}
              onValueChange={setTypeId}
              options={(options.data?.types ?? []).map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('from')}>
              <DatePicker
                value={from || null}
                today={today}
                onValueChange={(d) => {
                  setFrom(d ?? '');
                  if (to === '' || to < (d ?? '')) setTo(d ?? '');
                }}
              />
            </Field>
            <Field label={t('to')}>
              <DatePicker
                value={to || null}
                today={today}
                {...(from ? { min: from } : {})}
                onValueChange={(d) => setTo(d ?? '')}
              />
            </Field>
          </div>
          {data && (
            <>
              <RuleFields asks={data.asks} values={extra} today={today} onChange={setExtra} />
              <section aria-live="polite" className="rounded-card border border-border p-4">
                <p className="text-body font-medium">
                  {t('total', { days: toDays(data.totalMilli) })}
                </p>
                {data.problems.length === 0 ? (
                  <p className="mt-2 text-callout text-text-2">{t('nothing')}</p>
                ) : (
                  <Refusals problems={data.problems} />
                )}
              </section>
            </>
          )}
          {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
          <Field label={t('reason')} required>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={500}
            />
          </Field>
          <Field label={t('why')} required hint={t('whyHint')}>
            <Textarea
              value={why}
              onChange={(e) => setWhy(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </form>
      </SheetContent>
    </Sheet>
  );
}
