'use client';

import { LogoMark, PdfFrame, cn, formatMoney } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useDayLabel, useMonthLabel, type SlipView } from './hooks';

type Line = SlipView['earnings'][number];

/**
 * A payslip as it reads on screen: the same sections as the printed one, two columns on a wide screen
 * and one on a phone, net pay as the hero number. Built from the stored slip data; nothing is
 * recomputed here.
 */
export function PayslipSheet({ slip }: { slip: SlipView }) {
  const t = useTranslations('payrollOutputs.slip');
  const month = useMonthLabel();
  const day = useDayLabel();
  const e = slip.employee;
  const facts: [
    (
      | 'name'
      | 'code'
      | 'title'
      | 'department'
      | 'grade'
      | 'location'
      | 'joined'
      | 'left'
      | 'pan'
      | 'uan'
      | 'esic'
    ),
    string | null,
  ][] = [
    ['name', e.name],
    ['code', e.employeeCode],
    ['title', e.title],
    ['department', e.department],
    ['grade', e.grade],
    ['location', e.location],
    ['joined', e.joined ? day(e.joined) : null],
    ['left', slip.afterExit ? day(slip.afterExit.exitDate) : null],
    ['pan', e.pan],
    ['uan', e.uan],
    ['esic', e.esic ?? null],
  ];
  return (
    <PdfFrame
      title={t(slip.afterExit ? 'docTitleAdvice' : 'docTitle', {
        name: e.name,
        period: month(slip.period.from, true),
      })}
      toolbar={false}
      fit="reflow"
    >
      <article className="flex flex-col gap-8 p-5 text-body @lg:p-12" data-testid="payslip-sheet">
        <header className="flex flex-col items-start justify-between gap-4 @md:flex-row">
          <div className="flex items-center gap-3">
            <LogoMark size={36} />
            <div>
              <p className="text-headline">{slip.employer.name}</p>
              <p className="text-caption font-normal text-text-2">
                {slip.employer.addressLines.join(', ')}
              </p>
            </div>
          </div>
          <div className="@md:text-right">
            <p className="text-caption font-semibold uppercase tracking-wide text-text-2">
              {slip.afterExit
                ? t('paymentAdvice')
                : slip.kind === 'regular'
                  ? t('payslip')
                  : t(`kind.${slip.kind}`)}
            </p>
            <p className="text-headline">{month(slip.period.from, true)}</p>
          </div>
        </header>
        <section
          className="grid items-end gap-4 rounded-card bg-surface-2 p-5 @md:grid-cols-[minmax(0,1fr)_auto] @md:gap-6 @md:p-6"
          data-print-avoid-break
        >
          <div>
            <p className="text-callout text-text-2">{t('net')}</p>
            <p className="num text-title-1 @md:text-hero" data-testid="slip-net">
              {formatMoney(BigInt(slip.totals.net), { paise: 'always' })}
            </p>
            <p className="mt-1 text-callout text-text-2" data-testid="slip-words">
              {slip.netInWords}
            </p>
            <p className="mt-1 text-callout text-text-2">
              {slip.bank
                ? t('paidOn', { date: day(slip.payDate), bank: slip.bank })
                : t('payDate', { date: day(slip.payDate) })}
            </p>
          </div>
          {slip.days && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-callout @md:text-right">
              <dt className="text-text-2">{t('paidDays')}</dt>
              <dd className="num">{`${slip.days.payable} / ${slip.days.employed}`}</dd>
              <dt className="text-text-2">{t('lop')}</dt>
              <dd className="num">{slip.days.lossOfPay}</dd>
            </dl>
          )}
        </section>
        <section
          className="grid gap-x-10 gap-y-2 text-callout @md:grid-cols-2"
          data-print-avoid-break
        >
          {facts
            .filter(([, v]) => v)
            .map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 border-b border-border py-1.5">
                <span className="text-text-2">{t(`f.${k}`)}</span>
                <span className="num text-right font-medium">{v}</span>
              </div>
            ))}
        </section>
        <section className="grid gap-8 @md:grid-cols-2" data-print-avoid-break>
          <Column
            title={t('earnings')}
            total={t('grossTotal')}
            lines={slip.earnings}
            amount={slip.totals.gross}
            ytd={slip.totals.ytdGross}
            testId="slip-earnings"
          />
          <Column
            title={t('deductions')}
            total={t('deductionsTotal')}
            lines={slip.deductions}
            amount={slip.totals.deductions}
            ytd={slip.totals.ytdDeductions}
            testId="slip-deductions"
          />
        </section>
        {slip.carried.length > 0 && (
          <section data-print-avoid-break data-testid="slip-carried">
            <h2 className="border-b border-border-strong pb-2 text-caption font-semibold uppercase tracking-wide text-text-2">
              {t('carriedTitle')}
            </h2>
            <ul className="flex flex-col">
              {slip.carried.map((c) => (
                <li
                  key={c.label}
                  className="flex justify-between gap-3 border-b border-border py-2"
                >
                  <span className="min-w-0 text-callout">
                    <span className="block">{c.label}</span>
                    <span className="block text-text-2">
                      {c.reason !== 'NEGATIVE_NET' &&
                        `${t('carriedTaken', {
                          amount: formatMoney(BigInt(c.taken), { paise: 'always' }),
                        })} `}
                      {t(
                        `carriedWhy.${c.reason === 'DEDUCTION_CAP' ? 'cap' : c.reason === 'NEGATIVE_NET' ? 'negative' : 'pay'}`,
                      )}
                    </span>
                  </span>
                  <span className="num text-right">
                    {formatMoney(BigInt(c.carried), { paise: 'always' })}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {slip.employerLines.length > 0 && (
          <section data-print-avoid-break>
            <h2 className="border-b border-border-strong pb-2 text-caption font-semibold uppercase tracking-wide text-text-2">
              {t('employer')}
            </h2>
            <p className="py-2 text-callout text-text-2">{t('employerNote')}</p>
            <table className="w-full">
              <tbody>
                {slip.employerLines.map((l) => (
                  <Row key={l.key} line={l} />
                ))}
              </tbody>
            </table>
          </section>
        )}
        {slip.tax && (
          <section data-print-avoid-break data-testid="slip-tax">
            <h2 className="border-b border-border-strong pb-2 text-caption font-semibold uppercase tracking-wide text-text-2">
              {t('tax', { year: slip.tax.taxYear })}
            </h2>
            <dl className="grid grid-cols-[1fr_auto] gap-x-6 text-callout">
              {(
                [
                  ['regime', t(`regime.${slip.tax.regime === 'old' ? 'old' : 'new'}`)],
                  ['taxable', slip.tax.taxableIncome],
                  ['annual', slip.tax.taxForYear],
                  ['so_far', slip.tax.deductedSoFar],
                  ['this', slip.tax.thisPeriod],
                ] as const
              )
                .filter(([, v]) => v !== null)
                .map(([k, v]) => (
                  <div
                    key={k}
                    className="col-span-2 grid grid-cols-subgrid border-b border-border py-2"
                  >
                    <dt className="text-text-2">{t(`taxLine.${k}`)}</dt>
                    <dd className="num text-right">
                      {k === 'regime' ? v : formatMoney(BigInt(v as string), { paise: 'always' })}
                    </dd>
                  </div>
                ))}
            </dl>
          </section>
        )}
        <footer className="flex flex-col gap-1 border-t border-border pt-4 text-caption font-normal text-text-2">
          {slip.releasedFrom && <p>{t('released', { month: month(slip.releasedFrom, true) })}</p>}
          {slip.earlierPayElsewhere && (
            <p data-testid="slip-earlier-pay">{t(slip.tax ? 'earlierPayWithTax' : 'earlierPay')}</p>
          )}
          {slip.afterExit && (
            <p data-testid="slip-after-exit">
              {t('afterExit', { date: day(slip.afterExit.exitDate) })}
            </p>
          )}
          {slip.unverifiedRules.length > 0 && (
            <p data-testid="slip-unverified">
              {t('unverified', { rules: slip.unverifiedRules.join(', ') })}
            </p>
          )}
          <p>{t(slip.afterExit ? 'generatedAdvice' : 'generated')}</p>
        </footer>
      </article>
    </PdfFrame>
  );
}

function Column({
  title,
  total,
  lines,
  amount,
  ytd,
  testId,
}: {
  title: string;
  total: string;
  lines: Line[];
  amount: string;
  ytd: string;
  testId: string;
}) {
  const t = useTranslations('payrollOutputs.slip');
  const heading: Record<string, string> = {
    arrears: t('section.arrears'),
    late_loss_of_pay: t('section.late_loss_of_pay'),
    loss_of_pay_taken_back: t('section.loss_of_pay_taken_back'),
    adjustments: t('section.adjustments'),
    statutory: t('section.statutory'),
    deductions: t('section.deductions'),
    recoveries: t('section.recoveries'),
  };
  let last = '';
  return (
    <div data-testid={testId}>
      <h2 className="border-b border-border-strong pb-2 text-caption font-semibold uppercase tracking-wide text-text-2">
        <span className="flex justify-between gap-3">
          <span>{title}</span>
          <span className="flex gap-6">
            <span>{t('thisPeriod')}</span>
            <span className="hidden @md:inline">{t('yearToDate')}</span>
          </span>
        </span>
      </h2>
      <table className="w-full">
        <tbody>
          {lines.map((l) => {
            const show = l.section !== last && heading[l.section];
            last = l.section;
            return [
              show ? (
                <tr key={`${l.key}-h`}>
                  <td colSpan={3} className="pt-3 text-caption font-semibold uppercase text-text-2">
                    {heading[l.section]}
                  </td>
                </tr>
              ) : null,
              <Row key={l.key} line={l} />,
            ];
          })}
          <tr>
            <td className="pt-3 font-semibold">{total}</td>
            <td className="num pt-3 text-right font-semibold">
              {formatMoney(BigInt(amount), { paise: 'always' })}
            </td>
            <td className="num hidden pt-3 text-right text-text-2 @md:table-cell">
              {formatMoney(BigInt(ytd), { paise: 'always' })}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Row({ line }: { line: Line }) {
  return (
    <tr className={cn('border-b border-border')}>
      <td className="py-2 pr-3">{line.label}</td>
      <td className="num py-2 text-right">
        {formatMoney(BigInt(line.amount), { paise: 'always' })}
      </td>
      <td className="num hidden py-2 pl-4 text-right text-text-2 @md:table-cell">
        {formatMoney(BigInt(line.ytd), { paise: 'always' })}
      </td>
    </tr>
  );
}
