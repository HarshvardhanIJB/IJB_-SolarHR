import { monthText } from '../loans/hooks';

/** Pay months (`YYYY-MM`) in words, runs of neighbouring months joined: "Apr 2026 – Jul 2026". */
export function monthsText(months: readonly string[]): string {
  const index = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  const sorted = [...months].sort();
  const parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && index(sorted[j + 1]!) === index(sorted[j]!) + 1) j += 1;
    parts.push(
      j === i ? monthText(sorted[i]!) : `${monthText(sorted[i]!)} – ${monthText(sorted[j]!)}`,
    );
    i = j + 1;
  }
  return parts.join(', ');
}
