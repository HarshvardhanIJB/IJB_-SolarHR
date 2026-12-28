'use client';

import { Banner, Button, Checkbox, Dialog, DialogContent, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';

export interface SharesValue {
  roleIds: string[];
  userIds: string[];
}

/** Choose the roles and people a report or dashboard is shared with. */
export function ShareDialog({
  open,
  onOpenChange,
  title,
  hint,
  value,
  saving,
  extra,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hint: string;
  value: SharesValue;
  saving: boolean;
  extra?: ReactNode;
  onSave: (value: SharesValue) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <ShareBody
          title={title}
          hint={hint}
          value={value}
          saving={saving}
          extra={extra}
          onSave={onSave}
        />
      )}
    </Dialog>
  );
}

function ShareBody({
  title,
  hint,
  value,
  saving,
  extra,
  onSave,
}: {
  title: string;
  hint: string;
  value: SharesValue;
  saving: boolean;
  extra?: ReactNode;
  onSave: (value: SharesValue) => void;
}) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const choices = trpc.reports.saved.choices.useQuery(undefined, { retry: false });
  const [chosen, setChosen] = useState<SharesValue>(value);
  const toggle = (part: keyof SharesValue, id: string, on: boolean) =>
    setChosen((now) => ({
      ...now,
      [part]: on ? [...now[part], id] : now[part].filter((x) => x !== id),
    }));
  // Someone who has since lost the right to reports is not offered, and not kept.
  const offered = (): SharesValue => ({
    roleIds: chosen.roleIds.filter((id) => choices.data?.roles.some((r) => r.id === id)),
    userIds: chosen.userIds.filter((id) => choices.data?.people.some((p) => p.id === id)),
  });
  const group = (part: keyof SharesValue, label: string, list: { id: string; name: string }[]) => (
    <fieldset>
      <legend className="mb-2 text-headline">{label}</legend>
      <div className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {list.length === 0 && <p className="text-callout text-text-2">{t('nobody')}</p>}
        {list.map((item) => (
          <Checkbox
            key={item.id}
            label={item.name}
            checked={chosen[part].includes(item.id)}
            onCheckedChange={(on) => toggle(part, item.id, on === true)}
          />
        ))}
      </div>
    </fieldset>
  );
  return (
    <DialogContent
      title={title}
      description={hint}
      footer={
        <Button
          variant="primary"
          loading={saving}
          disabled={!choices.data}
          onClick={() => onSave(offered())}
          data-testid="share-save"
        >
          {t('shareSave')}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {choices.isLoading && <Skeleton className="h-32" rounded="card" />}
        {choices.isError && <LoadError query={choices} title={errorText(choices.error)} />}
        {choices.data && (
          <>
            {group('roleIds', t('roles'), choices.data.roles)}
            {group('userIds', t('people'), choices.data.people)}
            {extra}
            <Banner tone="info" title={t('shareNote')} />
          </>
        )}
      </div>
    </DialogContent>
  );
}
