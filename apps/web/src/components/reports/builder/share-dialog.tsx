'use client';

import { Banner, Button, Checkbox, Sheet, SheetContent, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';

export interface SharesValue {
  roleIds: string[];
  userIds: string[];
}

/** Choose the roles and people a report or dashboard is shared with: a drawer, the list behind. */
export function ShareDialog({
  open,
  onOpenChange,
  title,
  hint,
  value,
  sharedWith,
  saving,
  extra,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  hint: string;
  value: SharesValue;
  /** The names of those in `value`. */
  sharedWith: { id: string; name: string }[];
  saving: boolean;
  extra?: ReactNode;
  onSave: (value: SharesValue) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {open && (
        <ShareBody
          title={title}
          hint={hint}
          value={value}
          sharedWith={sharedWith}
          saving={saving}
          extra={extra}
          onSave={onSave}
        />
      )}
    </Sheet>
  );
}

function ShareBody({
  title,
  hint,
  value,
  sharedWith,
  saving,
  extra,
  onSave,
}: {
  title: string;
  hint: string;
  value: SharesValue;
  sharedWith: { id: string; name: string }[];
  saving: boolean;
  extra?: ReactNode;
  onSave: (value: SharesValue) => void;
}) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const choices = trpc.reports.saved.choices.useQuery(undefined, { retry: false });
  const [chosen, setChosen] = useState<SharesValue>(value);
  // Shared with earlier and not in this person's list today: kept unless they untick the name.
  const [dropped, setDropped] = useState<string[]>([]);
  const toggle = (part: keyof SharesValue, id: string, on: boolean) =>
    setChosen((now) => ({
      ...now,
      [part]: on ? [...now[part], id] : now[part].filter((x) => x !== id),
    }));
  const listed = (part: keyof SharesValue, id: string) =>
    (part === 'roleIds' ? choices.data?.roles : choices.data?.people)?.some((x) => x.id === id) ??
    false;
  const others = choices.data
    ? [
        ...value.roleIds.filter((id) => !listed('roleIds', id)),
        ...value.userIds.filter((id) => !listed('userIds', id)),
      ]
    : [];
  const offered = (): SharesValue => {
    const kept = (part: keyof SharesValue) =>
      chosen[part].filter(
        (id) => listed(part, id) || (value[part].includes(id) && !dropped.includes(id)),
      );
    return { roleIds: kept('roleIds'), userIds: kept('userIds') };
  };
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
    <SheetContent
      title={title}
      description={hint}
      size="sm"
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
            {others.map((id) => (
              <Checkbox
                key={id}
                label={t('keepOther', {
                  name: sharedWith.find((x) => x.id === id)?.name ?? id,
                })}
                checked={!dropped.includes(id)}
                onCheckedChange={(on) =>
                  setDropped((now) => (on === true ? now.filter((x) => x !== id) : [...now, id]))
                }
              />
            ))}
            {extra}
            <Banner tone="info" title={t('shareNote')} />
          </>
        )}
      </div>
    </SheetContent>
  );
}
