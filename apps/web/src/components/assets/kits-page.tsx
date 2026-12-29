'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  EmptyState,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { ASSET_FAMILIES, type AssetFamily } from '@solarhr/module-assets/pure';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { Row, useFail, useNs, useReturnFocus } from '../records/shared';
import { AssetsNav } from './nav';
import { LoadError } from '../load-error';

const ANY = 'any';

interface Draft {
  id?: string;
  name: string;
  designationId: string;
  gradeId: string;
  active: boolean;
  items: { typeId: string; quantity: number; accessLevel: string }[];
}

interface TypeDraft {
  code: string;
  name: string;
  family: AssetFamily;
  requiresSerial: boolean;
  sizes: string;
  replacementDays: string;
  systemName: string;
}

/** Standard kits per designation or grade, and the asset types they are made of. */
export function KitsPage() {
  const t = useNs('assets.kits');
  const tf = useNs('assets.family');
  const fail = useFail();
  const utils = trpc.useUtils();
  const kits = trpc.assets.kits.list.useQuery(undefined, { retry: false });
  const types = trpc.assets.types.list.useQuery(undefined, { retry: false });
  const options = trpc.assets.options.useQuery(undefined, { retry: false });
  const saveKit = trpc.assets.kits.save.useMutation();
  const saveType = trpc.assets.types.save.useMutation();
  const [kit, setKit] = useState<Draft | null>(null);
  const [type, setType] = useState<TypeDraft | null>(null);
  useReturnFocus(kit !== null);
  useReturnFocus(type !== null);
  const canEdit = options.data?.can.catalog;
  const done = () => {
    setKit(null);
    setType(null);
    toast({ title: t('saved'), tone: 'positive' });
    void utils.assets.invalidate();
  };

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          canEdit && (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() =>
                setKit({ name: '', designationId: '', gradeId: '', active: true, items: [] })
              }
            >
              {t('add')}
            </Button>
          )
        }
        tabs={<AssetsNav inHeader />}
      />
      {/* A refresh that failed leaves the kits on screen with the error above them. */}
      {kits.isError && !kits.isLoadingError && <LoadError query={kits} />}
      {kits.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : kits.isLoadingError ? (
        <LoadError query={kits} />
      ) : (kits.data ?? []).length === 0 ? (
        <Card>
          <EmptyState
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        </Card>
      ) : (
        <Card>
          <ul>
            {kits.data!.map((k) => (
              <Row
                key={k.id}
                testId="kit"
                actions={
                  canEdit && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setKit({
                          id: k.id,
                          name: k.name,
                          designationId: k.designationId ?? '',
                          gradeId: k.gradeId ?? '',
                          active: k.active,
                          items: k.items.map((i) => ({
                            typeId: i.typeId,
                            quantity: i.quantity,
                            accessLevel: i.accessLevel ?? '',
                          })),
                        })
                      }
                    >
                      {t('edit')}
                    </Button>
                  )
                }
              >
                <p className="flex flex-wrap items-center gap-2 text-headline">
                  {k.name}
                  {k.designation && <Badge tone="accent">{k.designation}</Badge>}
                  {k.grade && <Badge tone="accent">{k.grade}</Badge>}
                  {!k.active && <Badge tone="neutral">{t('retired')}</Badge>}
                </p>
                <p className="text-callout text-text-2">
                  {k.items.map((i) => `${i.typeName} × ${i.quantity}`).join(', ')}
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <Card className="mt-6">
        <CardHeader
          title={t('types')}
          action={
            canEdit && (
              <Button
                size="sm"
                onClick={() =>
                  setType({
                    code: '',
                    name: '',
                    family: 'equipment',
                    requiresSerial: false,
                    sizes: '',
                    replacementDays: '',
                    systemName: '',
                  })
                }
              >
                {t('addType')}
              </Button>
            )
          }
        />
        {types.isError && <LoadError query={types} />}
        <ul>
          {(types.data ?? []).map((x) => (
            <Row key={x.id}>
              <p className="text-body">{x.name}</p>
              <p className="text-callout text-text-2">{tf(x.family)}</p>
            </Row>
          ))}
        </ul>
      </Card>

      <Sheet open={kit !== null} onOpenChange={(o) => !o && setKit(null)}>
        <SheetContent
          title={kit?.id ? t('editTitle') : t('addTitle')}
          footer={
            <Button
              variant="primary"
              loading={saveKit.isPending}
              disabled={!kit?.name.trim() || !kit.items.length}
              onClick={() =>
                kit &&
                saveKit.mutate(
                  {
                    ...(kit.id ? { id: kit.id } : {}),
                    name: kit.name,
                    designationId: kit.designationId || null,
                    gradeId: kit.gradeId || null,
                    active: kit.active,
                    items: kit.items.map((i) => ({
                      typeId: i.typeId,
                      quantity: i.quantity,
                      accessLevel: i.accessLevel || null,
                    })),
                  },
                  { onSuccess: done, onError: fail },
                )
              }
            >
              {t('save')}
            </Button>
          }
        >
          {kit && (
            <div className="flex flex-col gap-4">
              <Field label={t('name')} required>
                <Input
                  value={kit.name}
                  onChange={(e) => setKit({ ...kit, name: e.target.value })}
                />
              </Field>
              {(
                [
                  ['designationId', t('designation'), options.data?.designations ?? []],
                  ['gradeId', t('grade'), options.data?.grades ?? []],
                ] as const
              ).map(([key, label, list]) => (
                <Field key={key} label={label}>
                  <Select
                    value={kit[key] || ANY}
                    onValueChange={(v) => setKit({ ...kit, [key]: v === ANY ? '' : v })}
                    options={[
                      { value: ANY, label: t('any') },
                      ...list.map((x) => ({ value: x.id, label: x.name })),
                    ]}
                  />
                </Field>
              ))}
              <h3 className="text-headline">{t('items')}</h3>
              {kit.items.map((item, index) => {
                const family = types.data?.find((x) => x.id === item.typeId)?.family;
                const change = (next: Partial<Draft['items'][number]>) =>
                  setKit({
                    ...kit,
                    items: kit.items.map((x, i) => (i === index ? { ...x, ...next } : x)),
                  });
                return (
                  <div key={index} className="grid grid-cols-[minmax(0,1fr)_6rem_auto] gap-2">
                    <Field label={t('type')}>
                      <Select
                        value={item.typeId}
                        onValueChange={(v) => change({ typeId: v })}
                        options={(types.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
                      />
                    </Field>
                    {family === 'access' ? (
                      <Field label={t('level')}>
                        <Input
                          value={item.accessLevel}
                          onChange={(e) => change({ accessLevel: e.target.value })}
                        />
                      </Field>
                    ) : (
                      <Field label={t('quantity')}>
                        <Input
                          type="number"
                          min={1}
                          value={item.quantity}
                          onChange={(e) => change({ quantity: Number(e.target.value) || 1 })}
                        />
                      </Field>
                    )}
                    <div className="flex items-end">
                      <IconButton
                        label={t('remove')}
                        icon={<Trash2 aria-hidden="true" />}
                        onClick={() =>
                          setKit({ ...kit, items: kit.items.filter((_, i) => i !== index) })
                        }
                      />
                    </div>
                  </div>
                );
              })}
              <div>
                <Button
                  disabled={!types.data?.length}
                  onClick={() =>
                    setKit({
                      ...kit,
                      items: [
                        ...kit.items,
                        { typeId: types.data![0]!.id, quantity: 1, accessLevel: '' },
                      ],
                    })
                  }
                >
                  {t('addItem')}
                </Button>
              </div>
              <Checkbox
                checked={kit.active}
                onCheckedChange={(v) => setKit({ ...kit, active: v === true })}
                label={t('active')}
              />
            </div>
          )}
        </SheetContent>
      </Sheet>

      <Sheet open={type !== null} onOpenChange={(o) => !o && setType(null)}>
        <SheetContent
          title={t('typeTitle')}
          footer={
            <Button
              variant="primary"
              loading={saveType.isPending}
              disabled={!type?.code.trim() || !type.name.trim()}
              onClick={() =>
                type &&
                saveType.mutate(
                  {
                    code: type.code.trim().toUpperCase(),
                    name: type.name,
                    family: type.family,
                    requiresSerial: type.requiresSerial,
                    sizes: type.sizes
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                    replacementDays: type.replacementDays ? Number(type.replacementDays) : null,
                    systemName: type.systemName || null,
                  },
                  { onSuccess: done, onError: fail },
                )
              }
            >
              {t('save')}
            </Button>
          }
        >
          {type && (
            <div className="flex flex-col gap-4">
              <Field label={t('code')} required>
                <Input
                  value={type.code}
                  onChange={(e) => setType({ ...type, code: e.target.value })}
                />
              </Field>
              <Field label={t('name')} required>
                <Input
                  value={type.name}
                  onChange={(e) => setType({ ...type, name: e.target.value })}
                />
              </Field>
              <Field label={t('family')}>
                <Select
                  value={type.family}
                  onValueChange={(v) => setType({ ...type, family: v as AssetFamily })}
                  options={ASSET_FAMILIES.map((f) => ({ value: f, label: tf(f) }))}
                />
              </Field>
              {type.family === 'equipment' && (
                <Checkbox
                  checked={type.requiresSerial}
                  onCheckedChange={(v) => setType({ ...type, requiresSerial: v === true })}
                  label={t('serialRequired')}
                />
              )}
              {type.family === 'consumable' && (
                <>
                  <Field label={t('sizes')}>
                    <Input
                      value={type.sizes}
                      onChange={(e) => setType({ ...type, sizes: e.target.value })}
                    />
                  </Field>
                  <Field label={t('replacement')}>
                    <Input
                      type="number"
                      min={1}
                      value={type.replacementDays}
                      onChange={(e) => setType({ ...type, replacementDays: e.target.value })}
                    />
                  </Field>
                </>
              )}
              {type.family === 'access' && (
                <Field label={t('system')} required>
                  <Input
                    value={type.systemName}
                    onChange={(e) => setType({ ...type, systemName: e.target.value })}
                  />
                </Field>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>
    </Page>
  );
}
