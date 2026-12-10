import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import en from '../i18n/en.json';
import { dateLocale, formatDate } from '../lib/format';
import { DatePicker, DateRangePicker } from './date-picker';

/** The words of the trigger button, as a screen in the app (locale `en`) shows them. */
function text(node: ReactNode): string {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={{ ui: en }} timeZone="Asia/Kolkata">
      {node}
    </NextIntlClientProvider>,
  );
  return html.replace(/<[^>]+>/g, '');
}

describe('dates are written day first', () => {
  it.each([
    ['2026-10-05', '5 Oct 2026'],
    ['2026-10-28', '28 Oct 2026'],
  ])('DatePicker shows %s as %s', (value, shown) => {
    expect(text(<DatePicker value={value} onValueChange={() => {}} />)).toBe(shown);
  });

  it.each([
    ['2026-10-05', '2026-10-28', '5 Oct – 28 Oct 2026'],
    ['2026-12-28', '2027-01-05', '28 Dec 2026 – 5 Jan 2027'],
  ])('DateRangePicker shows %s to %s as %s', (from, to, shown) => {
    expect(text(<DateRangePicker value={{ from, to }} onValueChange={() => {}} />)).toBe(shown);
  });

  it('formatDate reads the app locale as Indian English in every style', () => {
    expect(formatDate('2026-10-05', 'en', 'short')).toBe('5 Oct');
    expect(formatDate('2026-10-28', 'en')).toBe(formatDate('2026-10-28'));
    // The calendar's day names and headings.
    expect(formatDate('2026-10-28', 'en', 'long')).toBe('Wednesday, 28 October 2026');
  });

  it('leaves another locale as it is', () => {
    expect(dateLocale('hi-IN')).toBe('hi-IN');
  });

  it.each(['America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Kiritimati'])(
    'a calendar date is the same day in %s',
    (zone) => {
      const before = process.env.TZ;
      process.env.TZ = zone;
      try {
        expect(formatDate('2026-10-05', 'en')).toBe('5 Oct 2026');
        expect(formatDate('2026-10-05', 'en', 'long')).toBe('Monday, 5 October 2026');
        expect(text(<DatePicker value="2026-10-05" onValueChange={() => {}} />)).toBe('5 Oct 2026');
      } finally {
        if (before === undefined) delete process.env.TZ;
        else process.env.TZ = before;
      }
    },
  );
});
