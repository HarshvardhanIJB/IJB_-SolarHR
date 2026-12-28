'use client';

import {
  Button,
  Card,
  Field,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  useIsPhone,
  ConfirmDialog,
} from '@solarhr/ui';
import { formatHours, parseHours } from '@solarhr/module-timesheets/pure';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type KeyboardEvent } from 'react';
import { countedMinutes, DayCheck, DayKind, hoursOrDash } from './day-summary';
import { dayTotal, lineKey, type Cell, type Draft, type Line } from './draft';
import { useDayLabel, type WeekDay, type WeekView } from './hooks';
import { useAsk } from '../use-ask';

/*
 * The week: a grid of days by project on a wide screen, one day at a time on a phone. Up and down
 * arrows (and Enter) move between the lines of a day; Tab moves across.
 */

export interface GridProps {
  week: WeekView;
  draft: Draft;
  onChange?: ((draft: Draft) => void) | undefined;
}

const empty: Cell = { text: '', note: '' };

export function WeekGrid({ week, draft, onChange }: GridProps) {
  const phone = useIsPhone();
  const t = useTranslations('timesheets.week');
  const day = useDayLabel();
  const [selected, setSelected] = useState<{ key: string; date: string } | null>(null);
  const firstOpen =
    [...week.days].reverse().find((d) => d.editable)?.date ??
    (week.days.find((d) => d.date === week.today) ?? week.days[0]!).date;
  const [shown, setShown] = useState<string | null>(null);
  const removing = useAsk<{ key: string; project: string }>();
  const active = shown && week.days.some((d) => d.date === shown) ? shown : firstOpen;

  const projectName = (line: Line) => {
    const project = week.projects.find((p) => p.code === line.projectCode);
    const task = project?.tasks.find((x) => x.id === line.taskId);
    const name = project?.name ?? line.projectCode;
    return task ? `${name}: ${task.name}` : name;
  };
  const canType = (line: Line, d: WeekDay) =>
    Boolean(onChange) &&
    d.editable &&
    (Boolean(line.cells[d.date]?.text) ||
      (week.projects.find((p) => p.code === line.projectCode)?.dates.includes(d.date) ?? false));
  const setCell = (key: string, date: string, patch: Partial<Cell>) =>
    onChange?.({
      ...draft,
      lines: draft.lines.map((l) =>
        l.key === key
          ? { ...l, cells: { ...l.cells, [date]: { ...empty, ...l.cells[date], ...patch } } }
          : l,
      ),
    });
  const setBreak = (date: string, text: string) =>
    onChange?.({ ...draft, breaks: { ...draft.breaks, [date]: text } });
  const remove = (key: string) =>
    onChange?.({ ...draft, lines: draft.lines.filter((l) => l.key !== key) });
  // A line with nothing typed on it goes at once; one with hours or notes is asked about first.
  const askRemove = (line: Line) => {
    if (Object.values(line.cells).some((c) => c.text.trim() || c.note.trim()))
      removing.ask({ key: line.key, project: projectName(line) });
    else remove(line.key);
  };
  const confirmRemove = (
    <ConfirmDialog
      open={removing.asked !== null}
      onOpenChange={removing.onOpenChange}
      title={t('removeTitle', { project: removing.asked?.project ?? '' })}
      description={t('removeText')}
      confirmLabel={t('remove')}
      destructive
      onConfirm={() => remove(removing.asked!.key)}
    />
  );

  const move = (event: KeyboardEvent<HTMLInputElement>, row: number, date: string) => {
    const step = event.key === 'ArrowUp' ? -1 : ['ArrowDown', 'Enter'].includes(event.key) ? 1 : 0;
    if (step === 0) return;
    event.preventDefault();
    document.querySelector<HTMLInputElement>(`[data-cell="${row + step}|${date}"]`)?.focus();
  };

  const hoursInput = (line: Line, row: number, d: WeekDay) => {
    const cell = line.cells[d.date] ?? empty;
    const label = t('hoursFor', { project: projectName(line), day: day.long(d.date) });
    if (!canType(line, d)) {
      const minutes = parseHours(cell.text) ?? 0;
      return (
        <span className="text-callout tabular-nums" title={cell.note || undefined}>
          {minutes > 0 ? formatHours(minutes) : '—'}
        </span>
      );
    }
    return (
      <Input
        aria-label={label}
        data-cell={`${row}|${d.date}`}
        inputMode="decimal"
        value={cell.text}
        invalid={parseHours(cell.text) === null}
        boxClassName="w-full min-w-14"
        onChange={(e) => setCell(line.key, d.date, { text: e.target.value })}
        onFocus={() => setSelected({ key: line.key, date: d.date })}
        onKeyDown={(e) => move(e, row, d.date)}
      />
    );
  };

  const addLine = onChange ? (
    <AddLine
      week={week}
      draft={draft}
      onAdd={(line) => onChange({ ...draft, lines: [...draft.lines, line] })}
    />
  ) : null;

  if (phone) {
    const d = week.days.find((x) => x.date === active)!;
    return (
      <div className="flex flex-col gap-3" data-testid="week-grid">
        <SegmentedControl
          aria-label={t('day')}
          fullWidth
          size="sm"
          value={active}
          onValueChange={setShown}
          options={week.days.map((x) => ({
            value: x.date,
            label: day.weekday(x.date),
            ariaLabel: day.long(x.date),
          }))}
        />
        <Card padding="md" className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-headline">{day.long(d.date)}</h2>
            <DayKind day={d} />
          </div>
          {draft.lines.map((line, row) => (
            <div key={line.key} className="flex flex-col gap-2 border-t border-border pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-callout">{projectName(line)}</span>
                {onChange && week.days.some((x) => x.editable) ? (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    label={t('removeLine', { project: projectName(line) })}
                    icon={<Trash2 />}
                    onClick={() => askRemove(line)}
                  />
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <div className="w-24 shrink-0">{hoursInput(line, row, d)}</div>
                {canType(line, d) ? (
                  <Input
                    aria-label={t('noteFor', { project: projectName(line), day: day.long(d.date) })}
                    placeholder={t('note')}
                    autoComplete="off"
                    value={line.cells[d.date]?.note ?? ''}
                    maxLength={300}
                    boxClassName="min-w-0 flex-1"
                    onChange={(e) => setCell(line.key, d.date, { note: e.target.value })}
                  />
                ) : (
                  <span className="text-caption text-text-2">{line.cells[d.date]?.note}</span>
                )}
              </div>
            </div>
          ))}
          {onChange && d.editable ? (
            <Field label={t('break')}>
              <Input
                inputMode="numeric"
                value={draft.breaks[d.date] ?? ''}
                onChange={(e) => setBreak(d.date, e.target.value)}
              />
            </Field>
          ) : draft.breaks[d.date] ? (
            <p className="text-callout">
              {t('break')}: {draft.breaks[d.date]}
            </p>
          ) : null}
          <dl className="grid grid-cols-3 gap-2 border-t border-border pt-3 text-callout">
            <Total
              label={t('logged')}
              value={formatHours(countedMinutes(d, dayTotal(draft, d.date)))}
            />
            <Total label={t('attendance')} value={hoursOrDash(d.workedMinutes)} />
            <Total label={t('available')} value={formatHours(d.availableMinutes)} />
          </dl>
          <DayCheck day={d} />
        </Card>
        {addLine}
        {confirmRemove}
      </div>
    );
  }

  const note = selected && onChange ? draft.lines.find((l) => l.key === selected.key) : undefined;
  const noteDay = selected ? week.days.find((d) => d.date === selected.date) : undefined;
  return (
    <div className="flex flex-col gap-3" data-testid="week-grid">
      <Card
        padding="none"
        className="overflow-x-auto focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        tabIndex={0}
        role="region"
        aria-label={t('sheetLabel')}
      >
        <table className="w-full min-w-[46rem] border-collapse text-callout">
          <caption className="sr-only">{t('sheetLabel')}</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="p-3 text-left text-caption text-text-2">
                {t('project')}
              </th>
              {week.days.map((d) => (
                <th key={d.date} scope="col" className="w-24 p-2 text-left align-top">
                  <span className="block">{day.short(d.date)}</span>
                  <DayKind day={d} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {draft.lines.map((line, row) => (
              <tr key={line.key} className="border-b border-border" data-testid="line">
                <th scope="row" className="p-3 text-left font-normal">
                  <span className="flex items-center gap-1">
                    <span>{projectName(line)}</span>
                    {onChange && week.days.some((x) => x.editable) ? (
                      <IconButton
                        variant="ghost"
                        size="sm"
                        label={t('removeLine', { project: projectName(line) })}
                        icon={<Trash2 />}
                        onClick={() => askRemove(line)}
                      />
                    ) : null}
                  </span>
                </th>
                {week.days.map((d) => (
                  <td key={d.date} className="p-2">
                    {hoursInput(line, row, d)}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-b border-border">
              <th scope="row" className="p-3 text-left font-normal text-text-2">
                {t('break')}
              </th>
              {week.days.map((d) => (
                <td key={d.date} className="p-2">
                  {onChange && d.editable ? (
                    <Input
                      aria-label={t('breakFor', { day: day.long(d.date) })}
                      inputMode="numeric"
                      boxClassName="w-full min-w-14"
                      value={draft.breaks[d.date] ?? ''}
                      onChange={(e) => setBreak(d.date, e.target.value)}
                    />
                  ) : (
                    <span className="tabular-nums">{draft.breaks[d.date] || '—'}</span>
                  )}
                </td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <th scope="row" className="p-3 text-left">
                {t('logged')}
              </th>
              {week.days.map((d) => (
                <td key={d.date} className="p-2 tabular-nums" data-testid={`logged-${d.date}`}>
                  {formatHours(countedMinutes(d, dayTotal(draft, d.date)))}
                </td>
              ))}
            </tr>
            <tr className="border-b border-border">
              <th scope="row" className="p-3 text-left font-normal text-text-2">
                {t('attendance')}
              </th>
              {week.days.map((d) => (
                <td key={d.date} className="p-2 align-top tabular-nums">
                  <span className="block">{hoursOrDash(d.workedMinutes)}</span>
                  <DayCheck day={d} />
                </td>
              ))}
            </tr>
            <tr>
              <th scope="row" className="p-3 text-left font-normal text-text-2">
                {t('available')}
              </th>
              {week.days.map((d) => (
                <td key={d.date} className="p-2 tabular-nums">
                  {formatHours(d.availableMinutes)}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </Card>
      {onChange && week.days.some((d) => d.editable) ? (
        note && noteDay && canType(note, noteDay) ? (
          <Field label={t('noteFor', { project: projectName(note), day: day.long(noteDay.date) })}>
            <Input
              value={note.cells[noteDay.date]?.note ?? ''}
              maxLength={300}
              onChange={(e) => setCell(note.key, noteDay.date, { note: e.target.value })}
            />
          </Field>
        ) : (
          <p className="text-caption text-text-2">{t('noteHint')}</p>
        )
      ) : null}
      {addLine}
      {confirmRemove}
    </div>
  );
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-caption text-text-2">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function AddLine({
  week,
  draft,
  onAdd,
}: {
  week: WeekView;
  draft: Draft;
  onAdd: (line: Line) => void;
}) {
  const t = useTranslations('timesheets.week');
  const [projectCode, setProject] = useState('');
  const [taskId, setTask] = useState('');
  if (!week.days.some((d) => d.editable)) return null;
  const open = week.projects.filter((p) => p.dates.length > 0);
  if (open.length === 0) return <p className="text-callout text-text-2">{t('noProjects')}</p>;
  const project = open.find((p) => p.code === projectCode) ?? open[0]!;
  const tasks = project.tasks.filter((x) => x.active);
  const chosen = tasks.some((x) => x.id === taskId) ? taskId : null;
  const key = lineKey(project.code, chosen);
  const taken = draft.lines.some((l) => l.key === key);
  return (
    <Card padding="md" className="flex flex-wrap items-end gap-3">
      <Field label={t('addLine')} className="min-w-52 flex-1">
        <Select
          value={project.code}
          onValueChange={(v) => {
            setProject(v);
            setTask('');
          }}
          options={open.map((p) => ({ value: p.code, label: p.name, meta: p.code }))}
        />
      </Field>
      {tasks.length > 0 ? (
        <Field label={t('task')} className="min-w-44 flex-1">
          <Select
            value={chosen ?? 'none'}
            onValueChange={(v) => setTask(v === 'none' ? '' : v)}
            options={[
              { value: 'none', label: t('noTask') },
              ...tasks.map((x) => ({ value: x.id, label: x.name })),
            ]}
          />
        </Field>
      ) : null}
      <Button
        leading={<Plus />}
        disabled={taken}
        onClick={() => onAdd({ key, projectCode: project.code, taskId: chosen, cells: {} })}
      >
        {t('add')}
      </Button>
    </Card>
  );
}
