'use client';

import {
  Button,
  Card,
  CardHeader,
  Checkbox,
  Field,
  Input,
  Page,
  PageHeader,
  RadioGroup,
  SegmentedControl,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import {
  MOVEMENT_KINDS,
  type MovementKind,
  type TeamHandling,
} from '@solarhr/module-movements/client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { DateField, day, PersonPicker, useErrorText, useFail, useNs } from '../records/shared';
import { LoadError } from '../load-error';

const SAME = 'same';

type Key = 'designationId' | 'gradeId' | 'departmentId' | 'locationId' | 'reportsToPositionId';

/** Propose a transfer, promotion or redesignation: what changes, from when, and the team. */
export function NewMovePage({ personId: initial }: { personId?: string }) {
  const t = useNs('movements.form');
  const tk = useNs('movements.kind');
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const [personId, setPersonId] = useState(initial ?? '');
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<MovementKind>('promotion');
  const [effectiveOn, setEffectiveOn] = useState('');
  const [seat, setSeat] = useState(SAME);
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<Partial<Record<Key, string>>>({});
  const [team, setTeam] = useState<TeamHandling | ''>('');
  const [teamPerson, setTeamPerson] = useState('');
  const [pay, setPay] = useState(false);
  const [reason, setReason] = useState('');

  const people = trpc.movements.people.useQuery(
    { q: search },
    { enabled: !personId, retry: false },
  );
  const options = trpc.movements.options.useQuery(
    { personId, ...(effectiveOn ? { effectiveOn } : {}) },
    { enabled: Boolean(personId), retry: false, placeholderData: (previous) => previous },
  );
  const propose = trpc.movements.propose.useMutation();
  const data = options.data;
  // The date offered is the organisation's today, from the server.
  const date = effectiveOn || data?.today || '';

  const send = () =>
    propose.mutate(
      {
        personId,
        kind,
        effectiveOn: date,
        toPositionId: seat === SAME ? null : seat,
        changes: {
          ...(title.trim() ? { title: title.trim() } : {}),
          ...picked,
        },
        teamHandling: team || null,
        teamToPersonId: team === 'reassign' ? teamPerson || null : null,
        payRevision: pay,
        reason,
      },
      {
        onSuccess: (result) => {
          toast({ title: t('sent'), tone: 'positive' });
          void utils.movements.invalidate();
          router.push(`/staff/people/moves/${result.id}`);
        },
        onError: fail,
      },
    );

  const choose = (key: Key, label: string, list: { id: string; name: string }[]) => (
    <Field label={label}>
      <Select
        value={picked[key] ?? SAME}
        onValueChange={(v) =>
          setPicked((p) => {
            const next = { ...p };
            if (v === SAME) delete next[key];
            else next[key] = v;
            return next;
          })
        }
        options={[
          { value: SAME, label: t('unchanged') },
          ...list
            .filter((x) => x.id !== data?.current[key])
            .map((x) => ({ value: x.id, label: x.name })),
        ]}
      />
    </Field>
  );

  return (
    <Page width="reading">
      <PageHeader
        back={{ href: '/staff/people/moves', label: t('back') }}
        title={t('title')}
        subtitle={t('subtitle')}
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
                  setPersonId(id);
                  setPicked({});
                  setSeat(SAME);
                }}
              />
            </>
          ) : data ? (
            <p className="text-body" data-testid="move-person">
              {data.person.name}
              <span className="block text-callout text-text-2">
                {data.before.title} · {data.before.grade} · {data.before.department}
              </span>
            </p>
          ) : options.isLoadingError ? (
            <LoadError query={options} title={errorText(options.error)} />
          ) : (
            <Skeleton className="h-12 w-full" />
          )}
        </Card>
        {data && personId && (
          <Card>
            <div className="flex flex-col gap-4">
              <SegmentedControl
                aria-label={t('kind')}
                value={kind}
                onValueChange={setKind}
                options={MOVEMENT_KINDS.map((k) => ({ value: k, label: tk(k) }))}
                fullWidth
              />
              <Field
                label={t('effective')}
                required
                {...(data.earliestDate
                  ? { hint: t('earliest', { date: day(data.earliestDate) }) }
                  : {})}
              >
                <DateField
                  value={date}
                  onChange={setEffectiveOn}
                  testId="effective-on"
                  {...(data.earliestDate ? { min: data.earliestDate } : {})}
                />
              </Field>
              {kind !== 'redesignation' && (
                <Field label={t('seat')}>
                  <Select
                    value={seat}
                    onValueChange={(v) => {
                      setSeat(v);
                      setTeam('');
                    }}
                    options={[
                      { value: SAME, label: t('sameSeat') },
                      ...data.vacantSeats.map((s) => ({
                        value: s.positionId,
                        label: t('vacantSeat', { title: s.title, code: s.code }),
                      })),
                    ]}
                  />
                </Field>
              )}
              <Field label={t('newTitle')}>
                <Input
                  value={title}
                  placeholder={data.current.title}
                  onChange={(e) => setTitle(e.target.value)}
                  data-testid="new-title"
                />
              </Field>
              {choose('designationId', t('designation'), data.designations)}
              {kind !== 'redesignation' && (
                <>
                  {choose('gradeId', t('grade'), data.grades)}
                  {choose('departmentId', t('department'), data.departments)}
                  {choose('locationId', t('location'), data.locations)}
                  {choose(
                    'reportsToPositionId',
                    t('manager'),
                    data.managerSeats.map((s) => ({
                      id: s.positionId,
                      name: s.holder ? `${s.holder} (${s.title})` : `${s.title} (${s.code})`,
                    })),
                  )}
                </>
              )}
              {data.team.length > 0 && (
                <div className="flex flex-col gap-3" data-testid="team-handling">
                  <p className="text-headline">{t('team', { count: data.team.length })}</p>
                  <RadioGroup
                    aria-label={t('teamQuestion')}
                    value={team}
                    onValueChange={(v) => setTeam(v as TeamHandling)}
                    options={[
                      { value: 'stay', label: t('stay') },
                      ...(seat === SAME ? [] : [{ value: 'follow', label: t('follow') }]),
                      { value: 'reassign', label: t('reassign') },
                    ]}
                  />
                  {team === 'reassign' && (
                    <Field label={t('teamPerson')}>
                      <Select
                        value={teamPerson}
                        onValueChange={setTeamPerson}
                        options={data.teamPeople.map((p) => ({
                          value: p.personId,
                          label: `${p.name} (${p.title})`,
                        }))}
                      />
                    </Field>
                  )}
                </div>
              )}
              <Checkbox
                checked={pay}
                onCheckedChange={(v) => setPay(v === true)}
                label={t('pay')}
                description={t('payHint')}
              />
              <Field label={t('reason')} required>
                <Textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  data-testid="move-reason"
                />
              </Field>
              <Button
                variant="primary"
                size="lg"
                disabled={!date || reason.trim().length < 5}
                loading={propose.isPending}
                onClick={send}
                data-testid="send-move"
              >
                {t('send')}
              </Button>
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
