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
  PageSkeleton,
  Switch,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccess, useErrorText, type NamedItem } from './hooks';

/** Company values and kinds of award (data HR edits), and the two survey settings. */
export function SetupPage() {
  const t = useTranslations('engagement.setup');
  const access = useAccess();
  return (
    <Page width="reading">
      <PageHeader title={t('title')} />
      <div className="flex flex-col gap-6">
        <NamedList kind="value" />
        <NamedList kind="award" />
        {access?.canSetSurveys && <SurveySettings />}
      </div>
    </Page>
  );
}

function NamedList({ kind }: { kind: 'value' | 'award' }) {
  const t = useTranslations('engagement.setup');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const values = trpc.engagement.kudos.values.useQuery(undefined, {
    enabled: kind === 'value',
    retry: false,
  });
  const types = trpc.engagement.kudos.awardTypes.useQuery(undefined, {
    enabled: kind === 'award',
    retry: false,
  });
  const query = kind === 'value' ? values : types;
  const [editing, setEditing] = useState<NamedItem | 'new' | null>(null);
  return (
    <Card>
      <CardHeader
        title={kind === 'value' ? t('values') : t('awardTypes')}
        {...(kind === 'value' ? { subtitle: t('valuesHint') } : {})}
        action={
          <Button size="sm" variant="secondary" onClick={() => setEditing('new')}>
            {t('add')}
          </Button>
        }
      />
      {query.isError && (
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      )}
      <ul className="flex flex-col divide-y divide-border">
        {(query.data ?? []).map((item) => (
          <li key={item.id} className="flex items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium">{item.name}</p>
              <p className="text-callout text-text-2">{item.description}</p>
            </div>
            {!item.active && <Badge>{t('off')}</Badge>}
            <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
              {t('edit')}
            </Button>
          </li>
        ))}
      </ul>
      {editing && (
        <NamedDialog
          kind={kind}
          item={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function NamedDialog({
  kind,
  item,
  onClose,
}: {
  kind: 'value' | 'award';
  item: NamedItem | null;
  onClose: () => void;
}) {
  const t = useTranslations('engagement.setup');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [active, setActive] = useState(item?.active ?? true);
  const done = {
    onSuccess: () => {
      toast({ title: tc('saved'), tone: 'positive' as const });
      void utils.engagement.kudos.invalidate();
      onClose();
    },
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' as const }),
  };
  const saveValue = trpc.engagement.kudos.saveValue.useMutation(done);
  const saveType = trpc.engagement.kudos.saveAwardType.useMutation(done);
  const save = kind === 'value' ? saveValue : saveType;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={kind === 'value' ? t('values') : t('awardTypes')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!name.trim()}
              onClick={() =>
                save.mutate({ ...(item ? { id: item.id } : {}), name, description, active })
              }
            >
              {tc('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')} required>
            <Input
              autoComplete="off"
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Field label={t('description')}>
            <Input
              value={description}
              maxLength={200}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
          <Switch label={t('active')} checked={active} onCheckedChange={setActive} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function SurveySettings() {
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.settings.get.useQuery(undefined, { retry: false });
  if (!query.data) {
    return query.isLoadingError ? (
      <LoadError query={query} title={tc('loadFailed')}>
        {errorText(query.error)}
      </LoadError>
    ) : (
      <PageSkeleton kind="record" label={tc('loading')} />
    );
  }
  return (
    <SettingsForm
      minGroupSize={query.data.minGroupSize}
      reminderEveryDays={query.data.reminderEveryDays}
    />
  );
}

function SettingsForm(initial: { minGroupSize: number; reminderEveryDays: number }) {
  const t = useTranslations('engagement.setup');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [min, setMin] = useState(String(initial.minGroupSize));
  const [days, setDays] = useState(String(initial.reminderEveryDays));
  const save = trpc.engagement.settings.save.useMutation({
    onSuccess: () => {
      toast({ title: tc('saved'), tone: 'positive' });
      void utils.engagement.settings.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card>
      <CardHeader title={t('surveys')} />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ minGroupSize: Number(min), reminderEveryDays: Number(days) });
        }}
      >
        <Field label={t('minGroup')} hint={t('minGroupHint')} required>
          <Input
            type="number"
            inputMode="numeric"
            min={3}
            max={100}
            value={min}
            onChange={(e) => setMin(e.target.value)}
          />
        </Field>
        <Field label={t('reminderDays')} required>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            max={30}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </Field>
        <div>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {tc('save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
