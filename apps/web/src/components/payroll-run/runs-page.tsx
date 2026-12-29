'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  MonthPicker,
  Page,
  PageHeader,
  Select,
  SkeletonTable,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  STATUS_TONE,
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  useRunAccess,
  useRunTitle,
  type RunListItem,
} from './hooks';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { PayrollSectionNav } from './section-nav';

/** The pay runs: each month's pay for each pay group, newest first, with where each one stands. */
export function RunsPage() {
  const t = useTranslations('payrollRun.runs');
  const errorText = useErrorText();
  const access = useRunAccess();
  const [cancelled, setCancelled] = useState(false);
  const runs = trpc.payrollRun.runs.list.useQuery(
    { includeCancelled: cancelled },
    { retry: false },
  );
  const groups = trpc.payrollRun.groups.list.useQuery(undefined, {
    retry: false,
    enabled: access.groupRead,
  });
  // WP-39: the bonus run's "Not yet paid" link opens a supplementary run for a pay group and month,
  // and names the former employee to add once it is made.
  const params = useSearchParams();
  const preset: Preset | null =
    params.get('new') === 'supplementary'
      ? {
          kind: 'supplementary',
          groupId: params.get('group') ?? '',
          month: /^\d{4}-(0[1-9]|1[0-2])$/.test(params.get('month') ?? '')
            ? (params.get('month') ?? '')
            : '',
          // Only a person's id is taken from the link (anything else is dropped).
          add: UUID.test(params.get('add') ?? '') ? params.get('add') : null,
        }
      : null;
  const [opening, setOpening] = useState(preset !== null);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.prepare ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setOpening(true)}
              data-testid="open-run"
            >
              {t('open')}
            </Button>
          ) : undefined
        }
        tabs={<PayrollSectionNav inHeader />}
      />
      <StillUnpaid />
      {runs.isLoading && (
        <div className="rounded-card border border-border bg-surface">
          <SkeletonTable />
        </div>
      )}
      {runs.isError && <LoadError query={runs} title={errorText(runs.error)} />}
      {runs.data && (
        <>
          <div className="mb-3">
            <Checkbox
              checked={cancelled}
              onCheckedChange={(v) => setCancelled(v === true)}
              label={t('includeCancelled')}
            />
          </div>
          {runs.data.length === 0 ? (
            groups.data && groups.data.length === 0 ? (
              <EmptyState
                illustration="documents"
                title={t('noGroupTitle')}
                description={t('noGroupText')}
                action={
                  <Button asChild variant="primary">
                    <Link href="/staff/payroll/groups">{t('makeGroup')}</Link>
                  </Button>
                }
              />
            ) : (
              <EmptyState
                illustration="documents"
                title={t('emptyTitle')}
                description={t('emptyText')}
              />
            )
          ) : (
            <RunList runs={runs.data} />
          )}
        </>
      )}
      {/* The dialog, even from a link, is only for someone who may open a run. */}
      {opening && access.prepare && (
        <NewRunDialog preset={preset} onClose={() => setOpening(false)} />
      )}
    </Page>
  );
}

/** Months a locked run left someone out of and nothing has paid since: shown only when there is one. */
function StillUnpaid() {
  const t = useTranslations('payrollRun.runs.stillUnpaid');
  const errorText = useErrorText();
  const month = useMonthLabel();
  const unpaid = trpc.payrollRun.runs.stillUnpaid.useQuery(undefined, { retry: false });
  // Each name, with what one-offs have paid them for that month.
  const list = (people: { name: string; oneOffs: string[] }[]) =>
    people
      .map((p) =>
        p.oneOffs.length > 0
          ? t('paidOneOff', { name: p.name, items: p.oneOffs.join(', ') })
          : p.name,
      )
      .join(', ');
  const months = unpaid.data ?? [];
  if (months.length === 0 && !unpaid.isError) return null;
  return (
    <div className="mb-4 flex flex-col gap-3">
      {/* A refresh that failed leaves the card on screen with the error above it. */}
      {unpaid.isError && <LoadError query={unpaid} title={errorText(unpaid.error)} />}
      {months.length > 0 && (
        <section aria-labelledby="still-unpaid-heading">
          <Card padding="md" data-testid="still-unpaid">
            <h2 id="still-unpaid-heading" className="text-headline">
              {t('title')}
            </h2>
            <p className="text-callout text-text-2">{t('text')}</p>
            <ul className="mt-3 divide-y divide-border">
              {months.map((m) => (
                <li key={m.runId} className="flex flex-col gap-1 py-2 text-callout">
                  <div className="flex flex-wrap items-center gap-x-3">
                    <span className="font-medium">
                      {t('month', { month: month(m.periodFrom, true), group: m.groupName })}
                    </span>
                    <Link
                      href={`/staff/payroll/runs/${m.runId}?tab=people`}
                      className="ml-auto text-accent-ink hover:underline"
                    >
                      {t('openRun')}
                    </Link>
                  </div>
                  {m.people.length > 0 && (
                    <p data-testid="still-unpaid-to-pay">{t('toPay', { names: list(m.people) })}</p>
                  )}
                  {m.absent.length > 0 && (
                    <p className="text-text-2" data-testid="still-unpaid-absent">
                      {t('absent', { names: list(m.absent) })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-caption text-text-2">{t('older')}</p>
          </Card>
        </section>
      )}
    </div>
  );
}

/** One table of the runs, in the server's order (newest first); a list of rows on a phone. */
function RunList({ runs }: { runs: RunListItem[] }) {
  const t = useTranslations('payrollRun.runs');
  const ts = useTranslations('payrollRun.status');
  const router = useRouter();
  const month = useMonthLabel();
  const title = useRunTitle();
  const money = useMoney();
  const day = useDayLabel();
  const phone = useIsPhone();
  const hrefOf = (run: RunListItem) => `/staff/payroll/runs/${run.id}`;
  if (phone)
    return (
      <ul
        aria-label={t('listLabel')}
        className="divide-y divide-border rounded-card border border-border bg-surface"
      >
        {runs.map((run) => (
          <li
            key={run.id}
            data-testid="run-row"
            data-status={run.status}
            data-kind={run.kind}
            className="first:rounded-t-card last:rounded-b-card active:bg-hover"
          >
            <Link
              href={hrefOf(run)}
              className="flex flex-col gap-1 rounded-control px-4 py-3 focus-visible:-outline-offset-2"
            >
              <span className="text-body font-medium">{title(run)}</span>
              <span className="text-callout text-text-2">
                {t(`kind.${run.kind}`)} · {t('payDate', { date: day(run.payDate) })} ·{' '}
                {t('people', { count: run.people })}
              </span>
              <span className="flex items-center justify-between gap-3">
                <Badge tone={STATUS_TONE[run.status]}>{ts(run.status)}</Badge>
                {run.totals && (
                  <span className="num text-body font-medium">
                    <span className="sr-only">{t('net')} </span>
                    {money(run.totals.payNet)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    );
  return (
    <Table label={t('listLabel')} pinFirstColumn maxHeight="calc(100dvh - 72px)">
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t('cols.month')}</TableHeaderCell>
          <TableHeaderCell>{t('cols.group')}</TableHeaderCell>
          <TableHeaderCell>{t('cols.type')}</TableHeaderCell>
          <TableHeaderCell>{t('cols.state')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('cols.payDate')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('cols.people')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('net')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {runs.map((run) => (
          <TableRow
            key={run.id}
            data-testid="run-row"
            data-status={run.status}
            data-kind={run.kind}
            className="cursor-pointer"
            // The link in the first cell is the way in; a click elsewhere in the row follows it too.
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('a')) return;
              if (e.metaKey || e.ctrlKey || e.shiftKey)
                window.open(hrefOf(run), '_blank', 'noopener');
              else router.push(hrefOf(run));
            }}
          >
            <TableCell header>
              <Link
                href={hrefOf(run)}
                className="rounded-xs font-medium hover:underline focus-visible:outline-offset-2"
              >
                {month(run.periodFrom, true)}
                {run.label && <span className="font-normal text-text-2"> · {run.label}</span>}
                <span className="sr-only"> · {run.groupName}</span>
              </Link>
            </TableCell>
            <TableCell>
              <span className="block max-w-[360px] whitespace-normal" title={run.groupName}>
                {run.groupName}
              </span>
            </TableCell>
            <TableCell className="text-text-2">{t(`kind.${run.kind}`)}</TableCell>
            <TableCell>
              <Badge tone={STATUS_TONE[run.status]}>{ts(run.status)}</Badge>
            </TableCell>
            <TableCell align="right">{day(run.payDate)}</TableCell>
            <TableCell align="right">{run.people}</TableCell>
            <TableCell align="right" className="font-medium">
              {run.totals ? money(run.totals.payNet) : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const KINDS = ['regular', 'supplementary', 'off_cycle'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Preset {
  kind: (typeof KINDS)[number];
  groupId: string;
  month: string;
  /** A former employee to tick on the new run's people tab. */
  add: string | null;
}

function NewRunDialog({ onClose, preset }: { onClose: () => void; preset: Preset | null }) {
  const t = useTranslations('payrollRun.runs.new');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const groups = trpc.payrollRun.groups.list.useQuery(undefined, { retry: false });
  const clock = trpc.payrollRun.clock.useQuery(undefined, { retry: false });
  const tk = useTranslations('payrollRun.runs.kind');
  const [groupId, setGroupId] = useState(preset?.groupId ?? '');
  const [kind, setKind] = useState<(typeof KINDS)[number]>(preset?.kind ?? 'regular');
  const today = clock.data?.today ?? '';
  const orgToday = useOrgToday();
  const [month, setMonth] = useState(preset?.month ?? '');
  const [payDate, setPayDate] = useState('');
  const [label, setLabel] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const usable = (groups.data ?? []).filter((g) => g.active);
  // A group named by the link that is unknown or inactive selects nothing (never the first group
  // quietly); the dialog says so and the person chooses.
  const group = usable.find((g) => g.id === groupId) ?? (groupId ? undefined : usable[0]);
  const linkGroupMissing = !!groups.data && !!groupId && !group;
  const monthValue = month || (today ? today.slice(0, 7) : '');
  const payDateValue = payDate || today;
  const create = trpc.payrollRun.runs.create.useMutation({
    onSuccess: (run) => {
      toast({ title: t('opened'), tone: 'positive' });
      void utils.payrollRun.invalidate();
      router.push(
        preset?.add && run.kind === 'supplementary'
          ? `/staff/payroll/runs/${encodeURIComponent(run.id)}?tab=people&add=${encodeURIComponent(preset.add)}`
          : `/staff/payroll/runs/${run.id}`,
      );
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const submit = () => {
    if (!group) return;
    create.mutate({
      payGroupId: group.id,
      kind,
      ...(kind !== 'off_cycle' ? { month: monthValue } : {}),
      ...(kind !== 'regular' && payDateValue ? { payDate: payDateValue } : {}),
      ...(kind !== 'regular' ? { label: label.trim() } : {}),
      ...(kind === 'off_cycle' ? { personIds: chosen } : {}),
    });
  };
  const ready =
    !!group &&
    (kind === 'off_cycle'
      ? !!payDateValue && label.trim().length > 1 && chosen.length > 0
      : !!monthValue && (kind === 'regular' || label.trim().length > 1));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('text')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={create.isPending}
              onClick={submit}
              data-testid="open-run-confirm"
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {linkGroupMissing && (
            <div data-testid="link-group-missing">
              <Banner tone="warning" title={t('linkGroupMissing')} />
            </div>
          )}
          <Field label={t('group')}>
            <Select
              value={group?.id ?? ''}
              onValueChange={setGroupId}
              options={usable.map((g) => ({ value: g.id, label: g.name }))}
              aria-label={t('group')}
            />
          </Field>
          <Field label={t('kind')}>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as (typeof KINDS)[number])}
              options={KINDS.map((k) => ({ value: k, label: tk(k) }))}
              aria-label={t('kind')}
            />
          </Field>
          {kind !== 'off_cycle' && (
            <Field label={t('month')} hint={t('monthHint')}>
              <MonthPicker
                clearable={false}
                value={monthValue || null}
                onValueChange={(m) => setMonth(m ?? '')}
                today={today || orgToday}
              />
            </Field>
          )}
          {kind !== 'regular' && (
            <>
              <Field label={t('label')} hint={t('labelHint')}>
                <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
              </Field>
              <Field label={t('payDate')}>
                <DatePicker
                  clearable={false}
                  value={payDateValue || null}
                  onValueChange={(d) => setPayDate(d ?? '')}
                  today={today || orgToday}
                />
              </Field>
            </>
          )}
          {kind === 'off_cycle' && group && (
            <PeoplePicker
              payGroupId={group.id}
              date={payDateValue}
              chosen={chosen}
              onChange={setChosen}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The people of a pay group on a date, to choose who an off-cycle run pays. */
function PeoplePicker({
  chosen,
  onChange,
  payGroupId,
  date,
}: {
  payGroupId: string;
  date: string;
  chosen: string[];
  onChange: (ids: string[]) => void;
}) {
  const t = useTranslations('payrollRun.runs.new');
  const members = trpc.payrollRun.groups.members.useQuery(
    { payGroupId, ...(date ? { asOf: date } : {}) },
    { retry: false },
  );
  const list = useMemo(() => members.data ?? [], [members.data]);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-callout font-medium">{t('people')}</legend>
      <p className="text-callout text-text-2">{t('peopleHint')}</p>
      {members.isError && <LoadError query={members} />}
      <ul className="max-h-48 overflow-y-auto rounded-control border border-border p-2">
        {list.map((m) => (
          <li key={m.personId}>
            <Checkbox
              checked={chosen.includes(m.personId)}
              onCheckedChange={(v) =>
                onChange(
                  v === true ? [...chosen, m.personId] : chosen.filter((id) => id !== m.personId),
                )
              }
              label={m.personName}
            />
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
