/*
 * Figures typed into the free text of an offer letter (pure). Pay, dates, probation and notice are
 * meant to reach the letter only through merge fields, so what HR types is scanned: amounts (₹, Rs,
 * lakh and crore, 1,00,000 grouping, LPA, per annum, p.m., amounts in words), dates, lengths of time
 * and percentages.
 *
 * A figure is **refused** when its sentence names something the proposal holds (the pay, the joining
 * date, the validity date, notice, probation) and the figure disagrees with it. Every other figure
 * (a joining bonus, one that agrees today) is **flagged** to the approver. This reads patterns, not
 * meaning: a wrong position name, or a term put without a figure, is not caught.
 */

export type FigureAbout = 'pay' | 'joining' | 'validity' | 'notice' | 'probation';

export interface Figure {
  kind: 'money' | 'date' | 'duration' | 'percent';
  /** The figure as typed. */
  text: string;
  sentence: string;
  verdict: 'refused' | 'flagged';
  /** What the sentence speaks of, when it is something the proposal holds. */
  about: FigureAbout | null;
}

export interface FigureFacts {
  /** Every amount a month that restates the offered pay (a twelfth, gross, in hand, cost). */
  monthlyPaise: readonly bigint[];
  /** The same for a year. */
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
  lakh: 100_000n,
  lakhs: 100_000n,
  lac: 100_000n,
  lacs: 100_000n,
  lpa: 100_000n,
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

const NAMES = {
  joining:
    /\b(join|joins|joined|joining|report(ing)? (for|to)|commenc\w*|start(ing)? date|date of appointment)\b/i,
  validity: /\b(valid|validity|accept\w*|sign|signed|lapses?|expir\w*|respond|reply|revert)\b/i,
  notice: /\bnotice\b/i,
  probation: /\bprobation\w*/i,
  extension: /\bexten(d|ded|sion)\b/i,
};

// Words that name the pay, and words that name another payment. The nearest one before a figure
// says which it is, so "your CTC of ... includes gratuity" is still the pay.
const PAY_WORDS =
  /\b(salary|ctc|cost to company|compensation|remuneration|emoluments|package|lpa)\b|\b(annual|monthly|fixed|gross|net|your|take[- ]home)\s+(fixed\s+)?pay\b|per annum|\bp\.\s?a\./gi;
const OTHER_WORDS =
  /\b(bonus|allowances?|reimburs\w*|relocation|incentives?|advance|bond|deposit|recover\w*|penalt\w*|insurance|gratuity)\b/gi;
/** "including all allowances": what the pay takes in, unless an amount of its own follows. */
const INCLUDED =
  /\b(?:includ(?:es|ing)|inclusive of)\s+(?:(?:all|any|the|and|our|your|of|allowances?|gratuity|insurance|benefits?|bonus(?:es)?|incentives?|reimbursements?|provident fund)\b[\s,]*)+(?!\s*(?:of|at|worth)?\s*(?:₹|rs\.?|inr|\d))/gi;

function speaksOfPay(sentence: string, at: number, length: number): boolean {
  const text = sentence.replace(INCLUDED, (part) => ' '.repeat(part.length));
  const words = [
    ...[...text.matchAll(PAY_WORDS)].map((w) => ({ at: w.index, pay: true })),
    ...[...text.matchAll(OTHER_WORDS)].map((w) => ({ at: w.index, pay: false })),
  ];
  const before = words.filter((w) => w.at < at).sort((a, b) => b.at - a.at)[0];
  const after = words.filter((w) => w.at >= at + length).sort((a, b) => a.at - b.at)[0];
  return (before ?? after)?.pay ?? false;
}

const PERCENT = /\b\d+(?:\.\d+)?\s*(?:%|per\s?cent\b)/gi;
const DURATION = new RegExp(
  `\\b(\\d+|${WORDS})[\\s-]*(?:\\(\\w+\\)\\s*)?(?:(?:calendar|working|business)\\s+)?(day|week|month|year)(?:s['’]?|['’]s)?(?![a-z])`,
  'gi',
);
const NUMBER = '\\d+(?:,\\d+)*(?:\\.\\d+)?';
const MONEY = new RegExp(
  `(?<![\\w.,])(₹|rs\\.?|inr|rupees)?\\s*(${NUMBER})(?:\\s*(lakhs?|lacs?|lpa|crores?|thousand|k)(?![a-z]))?(\\s*(?:\\/-|rupees\\b))?`,
  'gi',
);
const WORD_MONEY = new RegExp(
  `(₹|rs\\.?|inr|rupees)?\\s*\\b(${WORDS})(?![a-z])(\\s*rupees\\b)?`,
  'gi',
);
const PER_MONTH = /^\s*(?:\/-)?\s*(per month|a month|monthly|p\.\s?m\b|pm\b|\/\s?month)/i;
const PER_YEAR = /^\s*(?:\/-)?\s*(per annum|per year|a year|annually|p\.\s?a\b|\/\s?(year|annum))/i;

/** A line that ends mid-thought (no stop, no figure yet) runs on into the next. */
const lines = (paragraph: string) =>
  paragraph.split(/\n+/).reduce<string[]>((out, line) => {
    const last = out.at(-1);
    if (last !== undefined && !/[.!?;]\s*$/.test(last) && !/[\d₹]/.test(last))
      out[out.length - 1] = `${last} ${line}`;
    else out.push(line);
    return out;
  }, []);

/** Sentences; an abbreviation before a figure ("Rs. 50,000", "p.m.") does not end one. */
const sentences = (paragraph: string) =>
  lines(paragraph)
    .flatMap((line) => line.split(/(?<=[.!?;])(?<!\b(?:rs|p|a|m|no)\.)\s+(?=[A-Z"(₹])/i))
    .map((s) => s.trim())
    .filter(Boolean);

function scanSentence(sentence: string, facts: FigureFacts): Figure[] {
  const out: Figure[] = [];
  // What has been read is blanked, so one figure is not read again as another kind.
  let rest = sentence;
  const blank = (at: number, length: number) => {
    rest = rest.slice(0, at) + ' '.repeat(length) + rest.slice(at + length);
  };
  const add = (
    kind: Figure['kind'],
    text: string,
    about: FigureAbout | null,
    agrees: boolean | null,
  ) =>
    out.push({
      kind,
      text: text.trim(),
      sentence,
      about,
      verdict: about !== null && agrees === false ? 'refused' : 'flagged',
    });

  for (const match of [...rest.matchAll(PERCENT)]) {
    add('percent', match[0], null, null);
    blank(match.index, match[0].length);
  }

  const joining = NAMES.joining.test(sentence);
  const validity = NAMES.validity.test(sentence);
  for (const [pattern, parts] of DATE_PATTERNS) {
    for (const match of [...rest.matchAll(pattern)]) {
      const typed = parts(match as unknown as RegExpExecArray);
      if (typed.month < 1 || typed.month > 12) continue;
      const named = [
        ...(joining ? [['joining', facts.joiningDate] as const] : []),
        ...(validity ? [['validity', facts.validUntil] as const] : []),
      ];
      const hit = named.find(([, iso]) => sameDate(typed, iso));
      add('date', match[0], (hit ?? named[0])?.[0] ?? null, named.length ? Boolean(hit) : null);
      blank(match.index, match[0].length);
    }
  }

  const notice = NAMES.notice.test(sentence);
  const probation = NAMES.probation.test(sentence);
  // "Notice during probation" and "may be extended" speak of other lengths than the two terms.
  const term = notice !== probation && !NAMES.extension.test(sentence);
  for (const match of [...rest.matchAll(DURATION)]) {
    const amount = /^\d/.test(match[1]!)
      ? Number(match[1])
      : Number(wordValue(match[1]!).hundredths) / 100;
    const unit = match[2]!.toLowerCase();
    if (term && notice) {
      const days = amount * { day: 1, week: 7, month: 30, year: 365 }[unit as 'day']!;
      add('duration', match[0], 'notice', facts.noticeDays === days);
    } else if (term && probation) {
      const months =
        unit === 'month'
          ? amount
          : unit === 'year'
            ? amount * 12
            : unit === 'day'
              ? amount / 30
              : -1;
      add('duration', match[0], 'probation', facts.probationMonths === months);
    } else add('duration', match[0], null, null);
    blank(match.index, match[0].length);
  }

  const money = (at: number, text: string, paise: bigint, yearly: boolean) => {
    const after = sentence.slice(at + text.length);
    const period = PER_MONTH.test(after)
      ? 'month'
      : yearly || PER_YEAR.test(after)
        ? 'year'
        : /\bmonthly\b/i.test(sentence) && !/\bannual/i.test(sentence)
          ? 'month'
          : null;
    const expected = [
      ...(period === 'year' ? [] : facts.monthlyPaise),
      ...(period === 'month' ? [] : facts.annualPaise),
    ];
    const pay = speaksOfPay(sentence, at, text.length);
    // Within a rupee: a twelfth of a year's pay rarely comes out even.
    const agrees = expected.some((v) => v - paise < 100n && paise - v < 100n);
    add('money', text, pay ? 'pay' : null, pay ? agrees : null);
  };

  for (const match of [...rest.matchAll(MONEY)]) {
    const [text, prefix, digits, scale, marker] = match;
    const after = sentence.slice(match.index + text.length);
    const grouped = /,\d{2,3}/.test(digits!);
    const isMoney =
      prefix ||
      scale ||
      marker ||
      grouped ||
      digits!.split('.')[0]!.length >= 5 ||
      PER_MONTH.test(after) ||
      PER_YEAR.test(after);
    if (!isMoney) continue;
    const unit = scale ? SCALES[scale.toLowerCase()]! : 1n;
    money(match.index, text, digitValue(digits!) * unit, scale?.toLowerCase() === 'lpa');
    blank(match.index, text.length);
  }

  for (const match of [...rest.matchAll(WORD_MONEY)]) {
    const [text, prefix, words, suffix] = match;
    const value = wordValue(words!);
    // "one of our sites" is not money: a word amount needs a scale or the word rupees.
    if (!value.scaled && !prefix && !suffix) continue;
    money(match.index, text, value.hundredths, false);
  }

  return out;
}

/** Every figure in the given paragraphs (merge fields are not figures), refused ones first. */
export function scanFigures(paragraphs: readonly string[], facts: FigureFacts): Figure[] {
  const found = paragraphs.flatMap((paragraph) =>
    sentences(paragraph.replace(/\{\{[^}]*\}\}/g, ' ').replace(/\*\*/g, '')).flatMap((s) =>
      scanSentence(s, facts),
    ),
  );
  return found.sort((a, b) => Number(a.verdict === 'flagged') - Number(b.verdict === 'flagged'));
}

/** True when the words hold this date, in any of the forms the scan reads. */
export function namesDate(paragraphs: readonly string[], iso: string): boolean {
  return paragraphs.some((paragraph) =>
    DATE_PATTERNS.some(([pattern, parts]) =>
      [...paragraph.matchAll(pattern)].some((match) => {
        const typed = parts(match as unknown as RegExpExecArray);
        return typed.day !== null && sameDate(typed, iso);
      }),
    ),
  );
}
