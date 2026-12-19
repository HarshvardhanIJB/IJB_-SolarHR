import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import { MonthPicker } from './month-picker';

function text(node: ReactNode): string {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: en }} timeZone="Asia/Kolkata">
      {node}
    </NextIntlClientProvider>,
  );
  return html.replace(/<[^>]+>/g, '');
}

/** Runs `check` with the process in each zone: east of UTC, west of it, and on the far side. */
function inZones(check: () => void) {
  const before = process.env.TZ;
  try {
    for (const zone of [
      'America/Los_Angeles',
      'Pacific/Honolulu',
      'Asia/Kolkata',
      'Pacific/Kiritimati',
    ]) {
      process.env.TZ = zone;
      check();
    }
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe('MonthPicker', () => {
  it('writes the month in words, not the browser format', () => {
    expect(text(<MonthPicker value="2026-10" onValueChange={() => {}} />)).toBe('Oct 2026');
    expect(text(<MonthPicker value="2026-09" onValueChange={() => {}} />)).toBe('Sept 2026');
  });
  it('asks for a month when none is chosen', () => {
    expect(text(<MonthPicker value={null} onValueChange={() => {}} />)).toBe('Pick a month');
  });
  it('shows the same month in every zone', () => {
    inZones(() => {
      expect(text(<MonthPicker value="2026-01" onValueChange={() => {}} />)).toBe('Jan 2026');
      expect(text(<MonthPicker value="2026-12" onValueChange={() => {}} />)).toBe('Dec 2026');
    });
  });
});
