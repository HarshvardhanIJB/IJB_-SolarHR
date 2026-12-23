'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  CollectionPage,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { PRIORITY_LIST, useErrorText, type CategoryView } from './hooks';
import { ErrorBanner, ListState } from './parts';

const OWNER_GROUPS = ['hr_executive', 'hr_admin', 'payroll', 'admin'] as const;

interface TargetDraft {
  first: string;
  resolution: string;
}

function CategorySheet({
  open,
  onOpenChange,
  category,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category: CategoryView | null;
}) {
  const t = useTranslations('helpdesk.settings');
  const tp = useTranslations('helpdesk.priority');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [owner, setOwner] = useState<string>('hr_executive');
  const [sensitive, setSensitive] = useState(false);
  const [active, setActive] = useState(true);
  const [targets, setTargets] = useState<Record<string, TargetDraft>>({});
  const save = trpc.helpdesk.categories.save.useMutation({
    onSuccess: () => {
      void utils.helpdesk.categories.list.invalidate();
      toast({ title: t('saved'), tone: 'positive' });
      onOpenChange(false);
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!open) return;
    setKey(category?.key ?? '');
    setName(category?.name ?? '');
    setOwner(category?.ownerRoleKey ?? 'hr_executive');
    setSensitive(category?.sensitive ?? false);
    setActive(category?.active ?? true);
    setTargets(
      Object.fromEntries(
        PRIORITY_LIST.map((p) => {
          const found = category?.targets.find((x) => x.priority === p);
          return [
            p,
            {
              first: String(found?.firstResponseHours ?? ''),
              resolution: String(found?.resolutionHours ?? ''),
            },
          ];
        }),
      ),
    );
    reset();
  }, [open, category, reset]);
  const rows = PRIORITY_LIST.flatMap((p) => {
    const d = targets[p];
    const first = Number(d?.first);
    const resolution = Number(d?.resolution);
    return Number.isInteger(first) &&
      Number.isInteger(resolution) &&
      first > 0 &&
      resolution >= first
      ? [{ priority: p, firstResponseHours: first, resolutionHours: resolution }]
      : [];
  });
  const valid = key.trim().length >= 2 && name.trim().length >= 2;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={category ? t('editTitle') : t('newTitle')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="category-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="category-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          id="category-form"
          data-testid="category-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              save.mutate({
                ...(category ? { id: category.id } : {}),
                key: key.trim(),
                name: name.trim(),
                ownerRoleKey: owner,
                sensitive,
                active,
                targets: rows,
              });
          }}
        >
          <Field label={t('key')} required>
            <Input
              value={key}
              maxLength={60}
              disabled={category !== null}
              onChange={(e) => setKey(e.target.value)}
            />
          </Field>
          <Field label={t('name')} required>
            <Input
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              data-testid="category-name"
            />
          </Field>
          <Field label={t('owner')} hint={t('ownerHint')}>
            <Select
              aria-label={t('owner')}
              value={owner}
              onValueChange={setOwner}
              options={OWNER_GROUPS.map((g) => ({ value: g, label: t(`groups.${g}` as never) }))}
            />
          </Field>
          <Checkbox
            checked={sensitive}
            onCheckedChange={(v) => setSensitive(v === true)}
            label={t('sensitive')}
            description={t('sensitiveHint')}
          />
          <Checkbox
            checked={active}
            onCheckedChange={(v) => setActive(v === true)}
            label={t('active')}
          />
          <fieldset className="flex flex-col gap-3">
            <legend className="text-callout font-medium text-text">{t('targets')}</legend>
            <p className="text-callout text-text-2">{t('targetsHint')}</p>
            {PRIORITY_LIST.map((p) => (
              <div key={p} className="grid grid-cols-[5rem_1fr_1fr] items-end gap-2">
                <span className="pb-2 text-callout text-text">{tp(p)}</span>
                <Field label={t('firstReply')}>
                  <Input
                    inputMode="numeric"
                    value={targets[p]?.first ?? ''}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        [p]: { first: e.target.value, resolution: prev[p]?.resolution ?? '' },
                      }))
                    }
                  />
                </Field>
                <Field label={t('resolution')}>
                  <Input
                    inputMode="numeric"
                    value={targets[p]?.resolution ?? ''}
                    onChange={(e) =>
                      setTargets((prev) => ({
                        ...prev,
                        [p]: { first: prev[p]?.first ?? '', resolution: e.target.value },
                      }))
                    }
                  />
                </Field>
              </div>
            ))}
          </fieldset>
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="category-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Help categories: the owner group, whether the category is sensitive and the first-reply and
 * resolution targets in hours for each priority. Settings, changed here.
 *
 * TESTIDS: categories-page, categories-new, category-row
 */
export function CategoriesPage() {
  const t = useTranslations('helpdesk.settings');
  const errorText = useErrorText();
  const list = trpc.helpdesk.categories.list.useQuery({ all: true }, { retry: false });
  const [editing, setEditing] = useState<CategoryView | null>(null);
  const [creating, setCreating] = useState(false);
  return (
    <div data-testid="categories-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setCreating(true)}
              data-testid="categories-new"
            >
              {t('new')}
            </Button>
          ),
        }}
        above={
          <Banner tone="info" title={t('sensitiveBannerTitle')}>
            {t('sensitiveBanner')}
          </Banner>
        }
        table={
          <ListState
            query={list}
            errorTitle={errorText(list.error)}
            empty={{ title: t('emptyTitle'), description: t('emptyText') }}
          >
            {(rows) => (
              <ul className="flex flex-col gap-3">
                {rows.map((c) => (
                  <li key={c.id}>
                    <Card
                      className="flex flex-wrap items-center justify-between gap-2"
                      data-testid="category-row"
                    >
                      <span className="flex flex-col">
                        <span className="text-body font-medium text-text">{c.name}</span>
                        <span className="text-callout text-text-2">
                          {t('ownedBy', { group: t(`groups.${c.ownerRoleKey}` as never) })}
                        </span>
                      </span>
                      <span className="flex flex-wrap items-center gap-2">
                        {c.sensitive && <Badge tone="warning">{t('sensitiveBadge')}</Badge>}
                        {!c.active && <Badge tone="neutral">{t('inactive')}</Badge>}
                        <Button size="sm" onClick={() => setEditing(c)}>
                          {t('edit')}
                        </Button>
                      </span>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </ListState>
        }
      />
      <CategorySheet open={creating} onOpenChange={setCreating} category={null} />
      <CategorySheet
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        category={editing}
      />
    </div>
  );
}
