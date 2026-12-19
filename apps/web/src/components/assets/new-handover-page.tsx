'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { CONDITIONS, type Condition } from '@solarhr/module-assets/pure';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  DateField,
  PersonPicker,
  day,
  sendFile,
  useErrorText,
  useFail,
  useNs,
} from '../records/shared';
import { LoadError } from '../load-error';

interface Line {
  key: number;
  typeId: string;
  assetId: string;
  quantity: number;
  size: string;
  accessLevel: string;
  condition: Condition;
  photo?: File | null;
}

const NONE = 'none';
let nextKey = 1;

/** Pick the person, start from their standard kit, issue in one action. */
export function NewHandoverPage({ personId: initial }: { personId?: string }) {
  const t = useNs('assets.handover');
  const tc = useNs('assets.condition');
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const [personId, setPersonId] = useState(initial ?? '');
  const [search, setSearch] = useState('');
  const [kitId, setKitId] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [hadSince, setHadSince] = useState('');
  const people = trpc.assets.handover.people.useQuery(
    { q: search },
    { enabled: !personId, retry: false },
  );
  const prepared = trpc.assets.handover.prepare.useQuery(
    { personId, ...(kitId ? { kitId } : {}) },
    { enabled: Boolean(personId), retry: false },
  );
  const types = trpc.assets.types.list.useQuery(undefined, { retry: false });
  const issue = trpc.assets.handover.issue.useMutation();
  const photoRequest = trpc.assets.register.uploadRequest.useMutation();
  const photoComplete = trpc.assets.register.uploadComplete.useMutation();

  // The kit fills the list once for each person and kit chosen; edits are kept until then.
  const stamp = prepared.data ? `${prepared.data.person.personId}:${kitId ?? 'suggested'}` : null;
  useEffect(() => {
    if (!prepared.data) return;
    setLines(
      prepared.data.items.map((item) => ({
        key: nextKey++,
        typeId: item.typeId,
        assetId: item.assetId ?? '',
        quantity: item.quantity,
        size: '',
        accessLevel: item.accessLevel ?? '',
        condition: 'good',
      })),
    );
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps

  const typeOf = (id: string) => types.data?.find((x) => x.id === id);
  const patch = (key: number, next: Partial<Line>) =>
    setLines((list) => list.map((l) => (l.key === key ? { ...l, ...next } : l)));
  const complete = (line: Line) => {
    const type = typeOf(line.typeId);
    if (!type) return false;
    if (type.family === 'equipment') return Boolean(line.assetId);
    if (type.family === 'access') return Boolean(line.accessLevel.trim());
    return type.sizes.length === 0 || Boolean(line.size);
  };
  // Someone who has left: what they already had is recorded, with its date and a reason.
  const leftOn = prepared.data?.leftOn ?? null;
  const ready =
    lines.length > 0 &&
    lines.every(complete) &&
    (!leftOn || (hadSince !== '' && hadSince <= leftOn && note.trim().length >= 5));

  const send = () =>
    issue.mutate(
      {
        personId,
        ...(leftOn ? { issuedOn: hadSince } : {}),
        note: note || null,
        kitId: kitId ?? prepared.data?.kits.find((k) => k.suggested)?.id ?? null,
        items: lines.map((l) => ({
          typeId: l.typeId,
          assetId: l.assetId || null,
          quantity: l.quantity,
          size: l.size || null,
          accessLevel: l.accessLevel || null,
          condition: l.condition,
        })),
      },
      {
        onSuccess: async (result) => {
          // Condition photos are filed on the equipment itself, after it is issued.
          for (const line of lines) {
            const assetId = line.assetId;
            if (!assetId || !line.photo) continue;
            await sendFile(
              line.photo,
              (meta) =>
                photoRequest.mutateAsync({
                  assetId,
                  typeKey: 'asset_photo',
                  title: t('photoAtIssue'),
                  ...meta,
                }),
              (intentId) => photoComplete.mutateAsync({ assetId, intentId }),
            ).catch(fail);
          }
          toast({
            title:
              result.acknowledgement === 'requested'
                ? t('issued')
                : result.acknowledgement === 'not_asked'
                  ? t('recorded')
                  : t('issuedNoLogin'),
            tone: 'positive',
          });
          void utils.assets.invalidate();
          router.push(leftOn ? `/staff/assets/clearance/${personId}` : '/staff/assets/handovers');
        },
        onError: fail,
      },
    );

  return (
    <Page width="reading">
      <PageHeader
        back={
          leftOn
            ? { href: `/staff/assets/clearance/${personId}`, label: t('backToClearance') }
            : { href: '/staff/assets/handovers', label: t('back') }
        }
        title={leftOn ? t('missingTitle') : t('title')}
        subtitle={leftOn ? t('missingSubtitle') : t('subtitle')}
      />
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader
            title={t('person')}
            action={
              personId && (
                <Button size="sm" onClick={() => setPersonId('')}>
                  {t('change')}
                </Button>
              )
            }
          />
          {!personId ? (
            <>
              {people.isError && <LoadError query={people} title={errorText(people.error)} />}
              <PersonPicker
                label={t('searchPerson')}
                empty={t('noPeople')}
                people={people.data}
                query={search}
                onQuery={setSearch}
                onPick={(id) => {
                  setKitId(null);
                  setPersonId(id);
                }}
              />
            </>
          ) : prepared.data ? (
            <p className="text-body" data-testid="handover-person">
              {prepared.data.person.name}
              <span className="block text-callout text-text-2">{prepared.data.person.title}</span>
            </p>
          ) : prepared.isLoadingError ? (
            <LoadError query={prepared} title={errorText(prepared.error)} />
          ) : (
            <Skeleton className="h-12 w-full" />
          )}
        </Card>
        {prepared.data && (
          <Card>
            <CardHeader title={t('items')} />
            <div className="flex flex-col gap-4">
              {leftOn ? (
                <>
                  <Banner
                    tone="info"
                    title={t('leftTitle', { name: prepared.data.person.name, date: day(leftOn) })}
                  >
                    {t('leftBody')}
                  </Banner>
                  <Field label={t('hadSince')}>
                    <DateField
                      value={hadSince}
                      onChange={setHadSince}
                      max={leftOn}
                      testId="had-since"
                    />
                  </Field>
                </>
              ) : (
                <Field label={t('kit')}>
                  <Select
                    value={kitId ?? prepared.data.kits.find((k) => k.suggested)?.id ?? NONE}
                    onValueChange={(v) => setKitId(v === NONE ? null : v)}
                    options={[
                      { value: NONE, label: t('noKit') },
                      ...prepared.data.kits.map((k) => ({
                        value: k.id,
                        label: k.suggested ? t('suggested', { name: k.name }) : k.name,
                      })),
                    ]}
                  />
                </Field>
              )}
              <ul className="flex flex-col gap-4">
                {lines.map((line) => {
                  const type = typeOf(line.typeId);
                  return (
                    <li
                      key={line.key}
                      className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2"
                      data-testid="handover-line"
                    >
                      <Field label={t('type')}>
                        <Select
                          value={line.typeId}
                          onValueChange={(v) =>
                            patch(line.key, { typeId: v, assetId: '', size: '', accessLevel: '' })
                          }
                          options={(types.data ?? [])
                            .filter((x) => x.active)
                            .map((x) => ({ value: x.id, label: x.name }))}
                        />
                      </Field>
                      {type?.family === 'equipment' && (
                        <Field label={t('asset')}>
                          <Select
                            value={line.assetId}
                            placeholder={
                              prepared.data.stock.some((a) => a.typeId === line.typeId)
                                ? t('pickAsset')
                                : t('noStock')
                            }
                            onValueChange={(v) => patch(line.key, { assetId: v })}
                            options={prepared.data.stock
                              .filter(
                                (a) =>
                                  a.typeId === line.typeId &&
                                  !lines.some((l) => l.key !== line.key && l.assetId === a.id),
                              )
                              .map((a) => ({ value: a.id, label: `${a.tag} · ${a.name}` }))}
                          />
                        </Field>
                      )}
                      {type?.family === 'consumable' && (
                        <>
                          <Field label={t('quantity')}>
                            <Input
                              type="number"
                              min={1}
                              max={50}
                              value={line.quantity}
                              onChange={(e) =>
                                patch(line.key, { quantity: Number(e.target.value) || 1 })
                              }
                            />
                          </Field>
                          {type.sizes.length > 0 && (
                            <Field label={t('size')}>
                              <Select
                                value={line.size}
                                onValueChange={(v) => patch(line.key, { size: v })}
                                options={type.sizes.map((s) => ({ value: s, label: s }))}
                              />
                            </Field>
                          )}
                        </>
                      )}
                      {type?.family === 'access' ? (
                        <Field label={t('level')}>
                          <Input
                            value={line.accessLevel}
                            onChange={(e) => patch(line.key, { accessLevel: e.target.value })}
                          />
                        </Field>
                      ) : (
                        <Field label={t('condition')}>
                          <Select
                            value={line.condition}
                            onValueChange={(v) => patch(line.key, { condition: v as Condition })}
                            options={CONDITIONS.map((c) => ({ value: c, label: tc(c) }))}
                          />
                        </Field>
                      )}
                      {type?.family === 'equipment' && (
                        <Field label={t('photo')}>
                          <Input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            onChange={(e) =>
                              patch(line.key, { photo: e.target.files?.[0] ?? null })
                            }
                          />
                        </Field>
                      )}
                      <div className="flex items-end justify-end sm:col-span-2">
                        <IconButton
                          label={t('remove', { item: type?.name ?? '' })}
                          icon={<Trash2 aria-hidden="true" />}
                          onClick={() => setLines((l) => l.filter((x) => x.key !== line.key))}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
              {lines.length === 0 && <p className="text-callout text-text-2">{t('empty')}</p>}
              <div>
                <Button
                  leading={<Plus aria-hidden="true" />}
                  disabled={!types.data?.length}
                  onClick={() =>
                    setLines((l) => [
                      ...l,
                      {
                        key: nextKey++,
                        typeId: types.data![0]!.id,
                        assetId: '',
                        quantity: 1,
                        size: '',
                        accessLevel: '',
                        condition: 'good',
                      },
                    ])
                  }
                >
                  {t('addItem')}
                </Button>
              </div>
              <Field label={leftOn ? t('missingReason') : t('note')}>
                <Input value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button
                variant="primary"
                size="lg"
                disabled={!ready}
                loading={issue.isPending}
                onClick={send}
                data-testid="issue"
              >
                {leftOn ? t('record') : t('issue')}
              </Button>
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
