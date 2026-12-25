import { describe, expect, it } from 'vitest';
import { findReport, registerReport, unregisterReport, type ReportDefinition } from './registry';

const definition = (title: string): ReportDefinition => ({
  id: 'test.twice',
  title,
  note: '',
  group: 'people',
  anyOf: ['reports.report.read'],
  filters: [],
  columns: [{ key: 'a', header: 'A', type: 'text' }],
  rows: async () => [],
});

describe('the report registry', () => {
  it('refuses a second report under an id that is taken', () => {
    const first = definition('First');
    registerReport(first);
    try {
      // The same one again (a module imported twice) is no clash.
      registerReport(first);
      expect(() => registerReport(definition('Second'))).toThrow(/already registered/);
      expect(findReport('test.twice')?.title).toBe('First');
    } finally {
      unregisterReport('test.twice');
    }
  });
});
