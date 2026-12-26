/*
 * Figures typed into the free text of an offer letter (pure). Pay, dates, probation and notice are
 * meant to reach the letter through merge fields, so everything typed that is a number, an amount,
 * a date or a length of time is picked out, placed where it stands, and set beside the proposal's
 * value of the nearest kind when there is one. **Nothing is ever refused here**: a reading of
 * patterns cannot tell a disagreement from an honest clause, so the approver reads them and ticks
 * that they have (see the approval's check).
 */

export type FigureKind = 'money' | 'date' | 'duration' | 'percent' | 'number';

/** The terms of a proposal a typed figure can be set beside. */
export type ProposalTerm =
  'annualPay' | 'monthlyPay' | 'joining' | 'validity' | 'notice' | 'probation';

export interface Figure {
  kind: FigureKind;
  /** The figure as typed. */
  text: string;
  /** The paragraph it stands in (and which one, counted from 0), and where, to mark it in place. */
  paragraph: string;
  paragraphNo: number;
  start: number;
  end: number;
  /**
   * The nearest value of the proposal: pay in paise, a date, notice in days, probation in months
   * (empty when the company's policy decides). Null when the proposal holds nothing of the kind.
   */
  proposal: { term: ProposalTerm; value: string } | null;
  differs: boolean;
}

export interface FigureFacts {
  /** The offered pay a month and a year first, then every other amount that restates it. */
  monthlyPaise: readonly bigint[];
  annualPaise: readonly bigint[];
  joiningDate: string;
  validUntil: string;
  probationMonths: number | null;
  noticeDays: number | null;
}

const UNITS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const SCALES: Record<string, bigint> = {
  thousand: 1_000n,
  k: 1_000n,
  l: 100_000n,
  lakh: 100_000n,
  lakhs: 100_000n,
  lac: 100_000n,
  lacs: 100_000n,
  lpa: 100_000n,
  mn: 1_000_000n,
  million: 1_000_000n,
  cr: 10_000_000n,
  crore: 10_000_000n,
  crores: 10_000_000n,
};

const word = `(?:${[...Object.keys(UNITS), 'hundred', 'thousand', 'lakhs?', 'lacs?', 'crores?'].join('|')})`;
/** A run of number words: "twelve lakh fifty thousand", "a lakh", "thirty". */
const WORDS = `(?:(?:a|an)(?=\\s+(?:hundred|thousand|lakh|lac|crore))|${word})(?:(?:[\\s-]+(?:and\\s+)?(?:a\\s+half|half|${word}))(?![a-z]))*`;

/** The value of a run of number words, in hundredths, and whether it names a money scale. */
function wordValue(text: string): { hundredths: bigint; scaled: boolean } {
  let total = 0n;
  let current = 0n;
  let scaled = false;
  for (const part of text.toLowerCase().split(/[\s-]+/)) {
    if (part in UNITS) current += BigInt(UNITS[part]!) * 100n;
    else if (part === 'half') current += 50n;
    else if (part === 'hundred') current = (current || 100n) * 100n;
    else if (part in SCALES) {
      total += (current || 100n) * SCALES[part]!;
      current = 0n;
      scaled = true;
    }
  }
  return { hundredths: total + current, scaled };
}

/** "12,00,000.50" in hundredths. */
function digitValue(text: string): bigint {
  const [whole = '0', fraction = ''] = text.replace(/,/g, '').split('.');
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b';
const monthNo = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

interface DateParts {
  day: number | null;
  month: number;
  year: number | null;
}

const DATE_PATTERNS: [RegExp, (m: RegExpExecArray) => DateParts][] = [
  [
    /\b(\d{4})-(\d{2})-(\d{2})\b/g,
    (m) => ({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }),
  ],
  [
    /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g,
    (m) => ({ day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) }),
  ],
  [
    new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+(?:of\\s+)?(${MONTH})\\.?(?:[\\s,-]+(\\d{4}))?`,
      'gi',
    ),
    (m) => ({ day: Number(m[1]), month: monthNo(m[2]!), year: m[3] ? Number(m[3]) : null }),
  ],
  [
    new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, 'gi'),
    (m) => ({ month: monthNo(m[1]!), day: Number(m[2]), year: m[3] ? Number(m[3]) : null }),
  ],
  [
    new RegExp(`\\b(${MONTH})\\.?,?\\s+(\\d{4})\\b`, 'gi'),
    (m) => ({ month: monthNo(m[1]!), day: null, year: Number(m[2]) }),
  ],
];

const sameDate = (typed: DateParts, iso: string) => {
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  return (
    typed.month === month &&
    (typed.day === null || typed.day === day) &&
    (typed.year === null || typed.year === year || typed.year === year % 100)
  );
};

const WORD = {
  joining:
    /\b(join|joins|joined|joining|report(ing)? (for|to)|commenc\w*|start(ing)? date|date of appointment)\b/i,
  validity: /\b(valid|validity|accept\w*|sign|signed|lapses?|expir\w*|respond|reply|revert)\b/i,
  notice: /\bnotice\b/i,
  probation: /\bprobation\w*/i,
};

const PERCENT = /\b\d+(?:\.\d+)?\s*(?:%|per\s?cent\b)/gi;
const DURATION = new RegExp(
  `\\b(\\d+|${WORDS})[\\s-]*(?:\\(\\w+\\)\\s*)?(?:(?:calendar|working|business)\\s+)?(day|week|month|year)(?:s['’]?|['’]s)?(?![a-z])`,
  'gi',
);
const NUMBER = '\\d+(?:,\\d+)*(?:\\.\\d+)?';
const MONEY = new RegExp(
  `(?<![\\w.,])(₹|rs\\.?|inr|rupees)?\\s*(${NUMBER})(?:\\s*(lakhs?|lacs?|lpa|crores?|cr|l|k|thousand|million|mn)(?![a-z]))?(\\s*(?:\\/-|rupees\\b))?`,
  'gi',
);
const WORD_MONEY = new RegExp(
  `(₹|rs\\.?|inr|rupees)?\\s*\\b(${WORDS})(?![a-z])(\\s*rupees\\b)?`,
  'gi',
);
const ANY_NUMBER = /\d+(?:[.,]\d+)*/g;
const ANY_WORD_NUMBER = new RegExp(`\\b(?:${WORDS})(?![a-z])`, 'gi');
const PER_MONTH = /^\s*(?:\/-)?\s*(per month|a month|monthly|p\.\s?m\b|pm\b|\/\s?month)/i;
const PER_YEAR = /^\s*(?:\/-)?\s*(per annum|per year|a year|annually|p\.\s?a\b|\/\s?(year|annum))/i;

/** The sentence around a place in a paragraph, for the words that say what a figure speaks of. */
function sentenceAt(text: string, at: number): string {
  const breaks = [...text.matchAll(/(?<!\b(?:rs|p|a|m|no))[.!?;]\s+(?=[A-Z"(₹])|\n/gi)].map(
    (m) => m.index + m[0].length,
  );
  const start = breaks.filter((b) => b <= at).at(-1) ?? 0;
  const end = breaks.find((b) => b > at) ?? text.length;
  return text.slice(start, end);
}

const near = (a: bigint, b: bigint) => a - b < 100n && b - a < 100n;
const dayNumber = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day);

function scanParagraph(paragraph: string, paragraphNo: number, facts: FigureFacts): Figure[] {
  const out: Figure[] = [];
  // Merge fields and bold marks are not typed figures; blanked at the same length, places hold.
  let rest = paragraph.replace(/\{\{[^}]*\}\}|\*\*/g, (part) => ' '.repeat(part.length));
  const take = (
    kind: FigureKind,
    at: number,
    length: number,
    proposal: Figure['proposal'] = null,
    differs = false,
  ) => {
    const raw = rest.slice(at, at + length);
    const start = at + (raw.length - raw.trimStart().length);
    const end = at + raw.trimEnd().length;
    const text = paragraph.slice(start, end);
    out.push({ kind, text, paragraph, paragraphNo, start, end, proposal, differs });
    // What has been read is blanked, so one figure is not read again as another kind.
    rest = rest.slice(0, at) + ' '.repeat(length) + rest.slice(at + length);
  };

  for (const match of [...rest.matchAll(PERCENT)]) take('percent', match.index, match[0].length);

  for (const [pattern, parts] of DATE_PATTERNS) {
    for (const match of [...rest.matchAll(pattern)]) {
      const typed = parts(match as unknown as RegExpExecArray);
      if (typed.month < 1 || typed.month > 12) continue;
      const context = sentenceAt(paragraph, match.index);
      // The words name the date meant; failing that, the nearer of the two.
      const from = (iso: string) => {
        const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
        const year = typed.year === null ? y : typed.year < 100 ? 2000 + typed.year : typed.year;
        return Math.abs(dayNumber(year, typed.month, typed.day ?? d) - dayNumber(y, m, d));
      };
      const term: ProposalTerm = WORD.joining.test(context)
        ? 'joining'
        : WORD.validity.test(context) || from(facts.validUntil) < from(facts.joiningDate)
          ? 'validity'
          : 'joining';
      const value = term === 'joining' ? facts.joiningDate : facts.validUntil;
      take('date', match.index, match[0].length, { term, value }, !sameDate(typed, value));
    }
  }

  for (const match of [...rest.matchAll(DURATION)]) {
    const amount = /^\d/.test(match[1]!)
      ? Number(match[1])
      : Number(wordValue(match[1]!).hundredths) / 100;
    const unit = match[2]!.toLowerCase() as 'day' | 'week' | 'month' | 'year';
    const context = sentenceAt(paragraph, match.index);
    const notice = WORD.notice.test(context);
    const probation = WORD.probation.test(context);
    if (notice && !probation) {
      const days = amount * { day: 1, week: 7, month: 30, year: 365 }[unit];
      take(
        'duration',
        match.index,
        match[0].length,
        { term: 'notice', value: String(facts.noticeDays ?? '') },
        facts.noticeDays !== days,
      );
    } else if (probation && !notice) {
      const months = { day: amount / 30, week: amount / 4, month: amount, year: amount * 12 }[unit];
      take(
        'duration',
        match.index,
        match[0].length,
        { term: 'probation', value: String(facts.probationMonths ?? '') },
        facts.probationMonths !== months,
      );
    } else take('duration', match.index, match[0].length);
  }

  const money = (at: number, length: number, paise: bigint, yearly: boolean) => {
    const after = paragraph.slice(at + length);
    const context = sentenceAt(paragraph, at);
    const monthly =
      !yearly &&
      (PER_MONTH.test(after) ||
        (!PER_YEAR.test(after) && /\bmonthly\b/i.test(context) && !/\bannual/i.test(context)));
    const expected = monthly ? facts.monthlyPaise : facts.annualPaise;
    take(
      'money',
      at,
      length,
      { term: monthly ? 'monthlyPay' : 'annualPay', value: String(expected[0]) },
      !expected.some((v) => near(v, paise)),
    );
  };

  for (const match of [...rest.matchAll(MONEY)]) {
    const [text, prefix, digits, scale, marker] = match;
    const after = paragraph.slice(match.index + text.length);
    const isMoney =
      prefix ||
      scale ||
      marker ||
      /,\d{2,3}/.test(digits!) ||
      digits!.split('.')[0]!.length >= 5 ||
      PER_MONTH.test(after) ||
      PER_YEAR.test(after);
    if (!isMoney) continue;
    const unit = scale ? SCALES[scale.toLowerCase()]! : 1n;
    money(match.index, text.length, digitValue(digits!) * unit, scale?.toLowerCase() === 'lpa');
  }

  for (const match of [...rest.matchAll(WORD_MONEY)]) {
    const [text, prefix, words, suffix] = match;
    const value = wordValue(words!);
    // "one of our sites" is not money: a word amount needs a scale or the word rupees.
    if (!value.scaled && !prefix && !suffix) continue;
    money(match.index, text.length, value.hundredths, false);
  }

  // Whatever number is left, in digits or in words.
  for (const pattern of [ANY_NUMBER, ANY_WORD_NUMBER]) {
    for (const match of [...rest.matchAll(pattern)]) take('number', match.index, match[0].length);
  }

  return out.sort((a, b) => a.start - b.start);
}

/** Every figure typed into the given paragraphs, in reading order. */
export function scanFigures(paragraphs: readonly string[], facts: FigureFacts): Figure[] {
  return paragraphs.flatMap((paragraph, n) => scanParagraph(paragraph, n, facts));
}
