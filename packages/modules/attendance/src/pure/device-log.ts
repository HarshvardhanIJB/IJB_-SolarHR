import { z } from 'zod';

/*
 * Reading a biometric device's log file (WP-63a). A log format is data: how a line splits into
 * columns, which column holds the device's user id, the date, the time and (if any) whether the
 * read was an arrival or a departure. The formats below are starting points; every one can be
 * changed on the device, column by column, so a file that fits none of them is still readable.
 *
 * UNVERIFIED: no vendor's own specification of these log files was read, and none has been tried
 * with a real device. The attendance log layout (user id, date and time, verify mode, state,
 * tab separated) and the meaning of the state numbers rest on third-party descriptions of
 * ZKTeco-compatible terminals. Check the first dry run against the device itself.
 */

export const LOG_DELIMITERS = ['tab', 'comma', 'semicolon', 'pipe', 'spaces'] as const;
export type LogDelimiter = (typeof LOG_DELIMITERS)[number];

export const LOG_DATE_FORMATS = [
  'yyyy-MM-dd',
  'yyyy/MM/dd',
  'dd-MM-yyyy',
  'dd/MM/yyyy',
  'MM/dd/yyyy',
  'dd-MMM-yyyy',
  'ddMMyyyy',
  'yyyyMMdd',
] as const;
export type LogDateFormat = (typeof LOG_DATE_FORMATS)[number];

const column = z.number().int().min(0).max(39);
const stateValues = z.array(z.string().max(20)).max(20);

export const logFormatSchema = z.object({
  version: z.literal(1),
  delimiter: z.enum(LOG_DELIMITERS),
  /** Lines at the top that are not reads (headings). */
  skipLines: z.number().int().min(0).max(20),
  userColumn: column,
  dateColumn: column,
  /** Null: the date column holds the time too. */
  timeColumn: column.nullable(),
  dateFormat: z.enum(LOG_DATE_FORMATS),
  /** Null: the file does not say which way a read was. */
  directionColumn: column.nullable(),
  inValues: stateValues,
  outValues: stateValues,
});
export type LogFormat = z.infer<typeof logFormatSchema>;

export interface LogFormatEntry {
  key: string;
  name: string;
  /** Where the layout comes from, in words. */
  source: string;
  /** True only when it was checked against the vendor's own specification or a real device. */
  verified: boolean;
  definition: LogFormat;
}

export const DEVICE_LOG_FORMATS: readonly LogFormatEntry[] = [
  {
    key: 'attlog',
    name: 'Attendance log (tab separated, attlog.dat)',
    source: 'Third-party descriptions of ZKTeco-compatible terminals; no vendor specification.',
    verified: false,
    definition: {
      version: 1,
      delimiter: 'tab',
      skipLines: 0,
      userColumn: 0,
      dateColumn: 1,
      timeColumn: null,
      dateFormat: 'yyyy-MM-dd',
      directionColumn: 3,
      inValues: ['0', '3', '4'],
      outValues: ['1', '2', '5'],
    },
  },
  {
    key: 'csv',
    name: 'CSV (user id, date, time, in or out)',
    source: 'The product’s own column order; not any vendor’s specification.',
    verified: false,
    definition: {
      version: 1,
      delimiter: 'comma',
      skipLines: 1,
      userColumn: 0,
      dateColumn: 1,
      timeColumn: 2,
      dateFormat: 'yyyy-MM-dd',
      directionColumn: 3,
      inValues: ['in', 'i'],
      outValues: ['out', 'o'],
    },
  },
];

export const LOG_LIMITS = { bytes: 5_000_000, lines: 100_000 } as const;

/**
 * The most punches one import makes: what one request writes (and tries out first) comfortably.
 * The rest of a longer log waits and is run next. The screen's words take the number from here.
 */
export const IMPORT_PUNCH_LIMIT = 2_000;

/** Splits one line into cells, honouring quotes for the punctuation delimiters. */
export function splitLogLine(line: string, delimiter: LogDelimiter): string[] {
  if (delimiter === 'spaces') return line.trim().split(/\s+/);
  const mark = { tab: '\t', comma: ',', semicolon: ';', pipe: '|' }[delimiter];
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === mark) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const ORDER: Record<LogDateFormat, [RegExp, 'ymd' | 'dmy' | 'mdy']> = {
  'yyyy-MM-dd': [/^(\d{4})-(\d{1,2})-(\d{1,2})$/, 'ymd'],
  'yyyy/MM/dd': [/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, 'ymd'],
  'dd-MM-yyyy': [/^(\d{1,2})-(\d{1,2})-(\d{4})$/, 'dmy'],
  'dd/MM/yyyy': [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, 'dmy'],
  'MM/dd/yyyy': [/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, 'mdy'],
  'dd-MMM-yyyy': [/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/, 'dmy'],
  ddMMyyyy: [/^(\d{2})(\d{2})(\d{4})$/, 'dmy'],
  yyyyMMdd: [/^(\d{4})(\d{2})(\d{2})$/, 'ymd'],
};

/** A date written in the format, as YYYY-MM-DD; null when it is not such a date. */
export function readLogDate(text: string, format: LogDateFormat): string | null {
  const [pattern, order] = ORDER[format];
  const m = pattern.exec(text);
  if (!m) return null;
  const [a, b, c] = [m[1]!, m[2]!, m[3]!];
  const [y, month, d] = order === 'ymd' ? [a, b, c] : order === 'dmy' ? [c, b, a] : [c, a, b];
  const mm = /^\d+$/.test(month) ? Number(month) : MONTHS.indexOf(month.toLowerCase()) + 1;
  const day = Number(d);
  const year = Number(y);
  if (year < 2000 || year > 2099) return null;
  const date = new Date(Date.UTC(year, mm - 1, day));
  if (date.getUTCMonth() !== mm - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** "9:05", "09:05:33" or "9:05:33 PM" as HH:MM:SS; null otherwise. */
export function readLogTime(text: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AaPp])?\.?(?:[Mm]\.?)?$/.exec(
    text.trim(),
  );
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3] ?? '0');
  const half = m[4]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  if (hour > 23 || minute > 59 || second > 59) return null;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(hour)}:${two(minute)}:${two(second)}`;
}

export interface LogRead {
  /** 1-based line of the file. */
  line: number;
  userId: string;
  /** The device's own wall clock. */
  date: string;
  time: string;
  direction: 'in' | 'out' | null;
  /** The in-or-out cell as written; null when the file has none. */
  state: string | null;
  /** Date and time exactly as written. */
  writtenAs: string;
}

/** Which way a state cell says a read went, by the format's lists of values. */
export function directionOf(format: LogFormat, state: string | null): 'in' | 'out' | null {
  const value = (state ?? '').toLowerCase();
  const has = (values: string[]) => values.some((v) => v.toLowerCase() === value);
  return has(format.inValues) ? 'in' : has(format.outValues) ? 'out' : null;
}

/**
 * Which columns a format reads. A kept read can be read again under new date or state settings only
 * while these are what they were: otherwise its parts came from other places in the line.
 */
export const columnsOf = (f: LogFormat): string =>
  [f.delimiter, f.userColumn, f.dateColumn, f.timeColumn ?? '', f.directionColumn ?? ''].join(':');

/**
 * A date and time written in one cell: parted at the space, or at the T of an ISO stamp. The T must
 * be followed by a digit, so the one in "05-OCT-2026" is not taken for it.
 */
const DATE_THEN_TIME = /^(\S+?)(?:\s+|T(?=\d))(.+)$/;

/** The date and time of a kept read's written text under the format as it is now; null if unreadable. */
export function readWrittenAs(
  format: LogFormat,
  writtenAs: string,
): { date: string; time: string } | null {
  const cut = DATE_THEN_TIME.exec(writtenAs);
  const date = cut && readLogDate(cut[1]!, format.dateFormat);
  const time = cut && readLogTime(cut[2]!);
  return date && time ? { date, time } : null;
}

export type LogProblemCode = 'FEW_COLUMNS' | 'NO_USER' | 'BAD_DATE' | 'BAD_TIME';
export interface LogProblem {
  line: number;
  code: LogProblemCode;
}

/** Device user ids are compared as written, without leading zeros or spaces. */
export const normaliseUserId = (value: string): string => value.trim().replace(/^0+(?=.)/, '');

export function parseDeviceLog(
  format: LogFormat,
  text: string,
): { reads: LogRead[]; problems: LogProblem[]; lines: number } {
  const reads: LogRead[] = [];
  const problems: LogProblem[] = [];
  const all = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let lines = 0;
  for (let index = format.skipLines; index < all.length; index++) {
    const raw = all[index]!;
    // Some terminals end the file with a control character or blank lines.
    // eslint-disable-next-line no-control-regex
    if (raw.replace(/[\u0000-\u0008\u000b-\u001f\s]/g, '') === '') continue;
    lines += 1;
    const line = index + 1;
    const cells = splitLogLine(raw, format.delimiter);
    const userText = cells[format.userColumn];
    const dateCell = cells[format.dateColumn];
    const timeCell = format.timeColumn === null ? undefined : cells[format.timeColumn];
    if (
      userText === undefined ||
      dateCell === undefined ||
      (format.timeColumn !== null && timeCell === undefined)
    ) {
      problems.push({ line, code: 'FEW_COLUMNS' });
      continue;
    }
    const userId = normaliseUserId(userText);
    if (!/^[\w.-]{1,32}$/.test(userId)) {
      problems.push({ line, code: 'NO_USER' });
      continue;
    }
    let dateText = dateCell;
    let timeText = timeCell ?? '';
    if (format.timeColumn === null) {
      const cut = DATE_THEN_TIME.exec(dateCell);
      dateText = cut?.[1] ?? dateCell;
      timeText = cut?.[2] ?? '';
    }
    const date = readLogDate(dateText, format.dateFormat);
    if (!date) {
      problems.push({ line, code: 'BAD_DATE' });
      continue;
    }
    const time = readLogTime(timeText);
    if (!time) {
      problems.push({ line, code: 'BAD_TIME' });
      continue;
    }
    const state =
      format.directionColumn === null ? null : (cells[format.directionColumn] ?? '').slice(0, 20);
    reads.push({
      line,
      userId,
      date,
      time,
      direction: directionOf(format, state),
      state,
      writtenAs: (format.timeColumn === null ? dateCell : `${dateCell} ${timeText}`).slice(0, 60),
    });
  }
  return { reads, problems, lines };
}
