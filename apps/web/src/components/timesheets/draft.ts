import { formatHours, joinNotes, parseHours } from '@solarhr/module-timesheets/pure';
import type { WeekView } from './hooks';

/*
 * What the person is typing: one line per project and task, a text per day, and a break per day.
 * Pure, so the screen only renders it.
 */

export interface Cell {
  text: string;
  note: string;
}

export interface Line {
  key: string;
  projectCode: string;
  taskId: string | null;
  cells: Record<string, Cell>;
}

export interface Draft {
  lines: Line[];
  breaks: Record<string, string>;
}

export const lineKey = (projectCode: string, taskId: string | null) =>
  `${projectCode}|${taskId ?? ''}`;

export function toDraft(week: WeekView): Draft {
  const lines = new Map<string, Line>();
  for (const e of week.entries) {
    const key = lineKey(e.projectCode, e.taskId);
    const line = lines.get(key) ?? {
      key,
      projectCode: e.projectCode,
      taskId: e.taskId,
      cells: {},
    };
    // Sent hours and hours never sent can share a cell: it shows the whole.
    const had = line.cells[e.date];
    line.cells[e.date] = {
      text: formatHours(e.minutes + minutesOf(had)),
      note: joinNotes(had?.note || null, e.note) ?? '',
    };
    lines.set(key, line);
  }
  return {
    lines: [...lines.values()],
    breaks: Object.fromEntries(week.breaks.map((b) => [b.date, String(b.minutes)])),
  };
}

export function minutesOf(cell: Cell | undefined): number {
  return cell ? (parseHours(cell.text) ?? 0) : 0;
}

export function dayTotal(draft: Draft, date: string): number {
  return draft.lines.reduce((sum, line) => sum + minutesOf(line.cells[date]), 0);
}

/** The lines to send, or null when a cell cannot be read as hours or a break as minutes. */
export function toInput(draft: Draft) {
  const entries = [];
  for (const line of draft.lines) {
    for (const [date, cell] of Object.entries(line.cells)) {
      const minutes = parseHours(cell.text);
      if (minutes === null || minutes > 1440) return null;
      if (minutes === 0) continue;
      entries.push({
        date,
        projectCode: line.projectCode,
        taskId: line.taskId,
        minutes,
        note: cell.note.trim() || null,
      });
    }
  }
  const breaks = [];
  for (const [date, text] of Object.entries(draft.breaks)) {
    if (text.trim() === '') continue;
    const minutes = Number(text);
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 720) return null;
    if (minutes > 0) breaks.push({ date, minutes });
  }
  return { entries, breaks };
}
