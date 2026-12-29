import { describe, expect, it } from 'vitest';
import {
  columnsOf,
  DEVICE_LOG_FORMATS,
  logFormatSchema,
  normaliseUserId,
  parseDeviceLog,
  readLogDate,
  readLogTime,
  readWrittenAs,
  splitLogLine,
  type LogFormat,
} from './device-log';

/* Invented sample files, written for these tests; none came from a device. */
const format = (key: string): LogFormat =>
  DEVICE_LOG_FORMATS.find((f) => f.key === key)!.definition;

describe('device log formats', () => {
  it('are usable definitions, each saying where its layout comes from and that it is unverified', () => {
    for (const f of DEVICE_LOG_FORMATS) {
      expect(logFormatSchema.parse(f.definition)).toEqual(f.definition);
      expect(f.verified).toBe(false);
      expect(f.source.length).toBeGreaterThan(0);
    }
  });

  it('reads a tab separated attendance log, with its states and padded ids', () => {
    const text = [
      '    5\t2026-11-16 09:02:11\t1\t0\t1\t0',
      '    5\t2026-11-16 18:10:00\t1\t1\t1\t0',
      '  012\t2026-11-16 09:30:05\t15\t9\t1\t0',
      '',
      '\u001a',
    ].join('\r\n');
    const read = parseDeviceLog(format('attlog'), text);
    expect(read.problems).toEqual([]);
    expect(read.lines).toBe(3);
    expect(read.reads.map((r) => [r.line, r.userId, r.date, r.time, r.direction])).toEqual([
      [1, '5', '2026-11-16', '09:02:11', 'in'],
      [2, '5', '2026-11-16', '18:10:00', 'out'],
      // A state the settings do not list says nothing about the direction.
      [3, '12', '2026-11-16', '09:30:05', null],
    ]);
    expect(read.reads[0]!.writtenAs).toBe('2026-11-16 09:02:11');
  });

  it('reads a CSV with its heading line, quotes and separate date and time', () => {
    const text =
      '\uFEFFUser,Date,Time,State\n"7","2026-11-16","9:05","IN"\n7,2026-11-16,18:00:30,out\n';
    const read = parseDeviceLog(format('csv'), text);
    expect(read.problems).toEqual([]);
    expect(read.reads.map((r) => [r.userId, r.time, r.direction])).toEqual([
      ['7', '09:05:00', 'in'],
      ['7', '18:00:30', 'out'],
    ]);
  });

  it('reads a file of another shape once its columns are set', () => {
    const own: LogFormat = {
      version: 1,
      delimiter: 'pipe',
      skipLines: 2,
      userColumn: 2,
      dateColumn: 0,
      timeColumn: 1,
      dateFormat: 'dd-MMM-yyyy',
      directionColumn: null,
      inValues: [],
      outValues: [],
    };
    const read = parseDeviceLog(
      own,
      'Gate report\nDate|Time|Card\n16-Nov-2026|9:05 PM|A-101\n16-Nov-2026|12:00 am|A-101\n',
    );
    expect(read.problems).toEqual([]);
    expect(read.reads.map((r) => [r.line, r.userId, r.date, r.time, r.direction])).toEqual([
      [3, 'A-101', '2026-11-16', '21:05:00', null],
      [4, 'A-101', '2026-11-16', '00:00:00', null],
    ]);
  });

  it('lists the lines it cannot read, by number, and reads the rest', () => {
    const read = parseDeviceLog(
      format('attlog'),
      [
        'garbage',
        '\t2026-11-16 09:00:00\t1\t0',
        '5\t16/11/2026 09:00:00\t1\t0',
        '5\t2026-11-16 25:00:00\t1\t0',
        '5\t2026-11-16 09:00:00\t1\t0',
      ].join('\n'),
    );
    expect(read.problems).toEqual([
      { line: 1, code: 'FEW_COLUMNS' },
      { line: 2, code: 'NO_USER' },
      { line: 3, code: 'BAD_DATE' },
      { line: 4, code: 'BAD_TIME' },
    ]);
    expect(read.reads).toHaveLength(1);
  });

  it('reads dates and times strictly', () => {
    expect(readLogDate('03/04/2026', 'dd/MM/yyyy')).toBe('2026-04-03');
    expect(readLogDate('03/04/2026', 'MM/dd/yyyy')).toBe('2026-03-04');
    expect(readLogDate('16112026', 'ddMMyyyy')).toBe('2026-11-16');
    expect(readLogDate('2026-02-30', 'yyyy-MM-dd')).toBeNull();
    expect(readLogDate('16-Nov-26', 'dd-MMM-yyyy')).toBeNull();
    expect(readLogTime('09:05')).toBe('09:05:00');
    expect(readLogTime('12:30 PM')).toBe('12:30:00');
    expect(readLogTime('13:00 PM')).toBeNull();
    expect(readLogTime('9')).toBeNull();
    expect(normaliseUserId(' 000 ')).toBe('0');
    expect(splitLogLine('  5   2026-11-16  ', 'spaces')).toEqual(['5', '2026-11-16']);
  });

  it('parts a date and time at the space or an ISO T, not at the T in a month’s name', () => {
    const october: LogFormat = { ...format('csv'), dateFormat: 'dd-MMM-yyyy' };
    expect(readWrittenAs(october, '05-OCT-2026 09:00')).toEqual({
      date: '2026-10-05',
      time: '09:00:00',
    });
    expect(readWrittenAs(october, '05-OCT-2026T09:00')).toEqual({
      date: '2026-10-05',
      time: '09:00:00',
    });
    const oneCell: LogFormat = { ...october, skipLines: 0, timeColumn: null, directionColumn: 2 };
    expect(
      parseDeviceLog(oneCell, '7,05-OCT-2026 09:00,in').reads.map((r) => [r.date, r.time]),
    ).toEqual([['2026-10-05', '09:00:00']]);
  });

  it('reads a kept read’s text again under new settings, while the columns are the same', () => {
    const csv = format('csv');
    const written = parseDeviceLog({ ...csv, skipLines: 0 }, '7,05/04/2026,9:05 PM,in');
    expect(written.reads).toEqual([]);
    const dayFirst: LogFormat = { ...csv, dateFormat: 'dd/MM/yyyy' };
    expect(readWrittenAs(dayFirst, '05/04/2026 9:05 PM')).toEqual({
      date: '2026-04-05',
      time: '21:05:00',
    });
    expect(readWrittenAs({ ...csv, dateFormat: 'MM/dd/yyyy' }, '05/04/2026 9:05 PM')).toEqual({
      date: '2026-05-04',
      time: '21:05:00',
    });
    expect(readWrittenAs(csv, '05/04/2026 9:05 PM')).toBeNull();
    expect(columnsOf(dayFirst)).toBe(columnsOf(csv));
    expect(columnsOf({ ...csv, userColumn: 2 })).not.toBe(columnsOf(csv));
  });
});
