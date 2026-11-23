'use client';

import { formatDate } from '@solarhr/ui';

/** What a translated sentence holds where a date goes, so the date can be set in its own element. */
export const DATE_TOKEN = '\u0001';

/**
 * A sentence with a date in it, the date in its own `<time>` element: translate with
 * `{ date: DATE_TOKEN }` and pass the sentence and the date here. The date has its own box, so a
 * screenshot can hide the date and nothing else, and a reader's software knows it is a date.
 */
export function Dated({ text, date }: { text: string; date: string | null | undefined }) {
  const [before, ...rest] = text.split(DATE_TOKEN);
  if (!date || rest.length === 0) return <>{text}</>;
  return (
    <>
      {before}
      <time dateTime={date} className="num">
        {formatDate(date)}
      </time>
      {rest.join(DATE_TOKEN)}
    </>
  );
}
