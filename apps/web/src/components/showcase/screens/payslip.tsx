'use client';

import { Button, LogoMark, Page, PageHeader, PdfFrame, formatDate, formatMoney } from '@solarhr/ui';
import { Download, Printer } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { payslip } from '../data/payroll';

/** Payslip: print-perfect, earnings and deductions side by side, net pay as the hero number. */
export function PayslipScreen() {
  const t = useTranslations('screens.payslip');
  const gross = payslip.earnings.reduce((a, e) => a + e.amount, 0n);
  const ded = payslip.deductions.reduce((a, e) => a + e.amount, 0n);
  const net = gross - ded;
  const e = payslip.employee;
  return (
    <Page width="content">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', { period: payslip.period })}
        actions={
          <>
            <Button leading={<Download />}>{t('download')}</Button>
            <Button variant="primary" leading={<Printer />} onClick={() => window.print()}>
              {t('print')}
            </Button>
          </>
        }
      />
      <div className="mx-auto max-w-[820px]">
        <PdfFrame
          title={t('docTitle', { name: e.name, period: payslip.period })}
          toolbar={false}
          fit="reflow"
        >
          <article className="flex flex-col gap-8 p-5 text-body @lg:p-12">
            <header className="flex flex-col items-start justify-between gap-4 @md:flex-row">
              <div className="flex items-center gap-3">
                <LogoMark size={36} />
                <div>
                  <p className="text-headline">Sunridge Solar Pvt Ltd</p>
                  <p className="text-caption font-normal text-text-2">{t('address')}</p>
                </div>
              </div>
              <div className="@md:text-right">
                <p className="text-caption font-semibold uppercase tracking-wide text-text-2">
                  {t('payslip')}
                </p>
                <p className="text-headline">{payslip.period}</p>
              </div>
            </header>
            <section
              className="grid items-end gap-4 rounded-card bg-surface-2 p-5 @md:grid-cols-[minmax(0,1fr)_auto] @md:gap-6 @md:p-6"
              data-print-avoid-break
            >
              <div>
                <p className="text-callout text-text-2">{t('net')}</p>
                <p className="num text-title-1 @md:text-hero">
                  {formatMoney(net, { paise: 'always' })}
                </p>
                <p className="mt-1 text-callout text-text-2">
                  {t('paidOn', { date: formatDate(payslip.payDate), bank: e.bank })}
                </p>
              </div>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-callout @md:text-right">
                <dt className="text-text-2">{t('paidDays')}</dt>
                <dd className="num">{payslip.days.paid}</dd>
                <dt className="text-text-2">{t('lop')}</dt>
                <dd className="num">{payslip.days.lop}</dd>
              </dl>
            </section>
            <section
              className="grid gap-x-10 gap-y-2 text-callout @md:grid-cols-2"
              data-print-avoid-break
            >
              {(
                [
                  ['name', e.name],
                  ['code', e.code],
                  ['title', e.title],
                  ['department', e.department],
                  ['grade', e.grade],
                  ['location', e.location],
                  ['pan', e.pan],
                  ['uan', e.uan],
                  ['joined', formatDate(e.joined)],
                ] as const
              ).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-border py-1.5">
                  <span className="text-text-2">{t(`f.${k}`)}</span>
                  <span className="num text-right font-medium">{v}</span>
                </div>
              ))}
            </section>
            <section className="grid gap-8 @md:grid-cols-2" data-print-avoid-break>
              {(
                [
                  ['earnings', payslip.earnings, gross],
                  ['deductions', payslip.deductions, ded],
                ] as const
              ).map(([k, rows, total]) => (
                <div key={k}>
                  <h2 className="border-b border-border-strong pb-2 text-caption font-semibold uppercase tracking-wide text-text-2">
                    {t(k)}
                  </h2>
                  <table className="w-full">
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.label} className="border-b border-border">
                          <td className="py-2">{t(`lines.${r.label}`)}</td>
                          <td className="num py-2 text-right">
                            {formatMoney(r.amount, { paise: 'always' })}
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td className="pt-3 font-semibold">
                          {t(k === 'earnings' ? 'grossTotal' : 'deductionsTotal')}
                        </td>
                        <td className="num pt-3 text-right font-semibold">
                          {formatMoney(total, { paise: 'always' })}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ))}
            </section>
            <footer className="flex flex-wrap items-end justify-between gap-4 border-t border-border pt-4 text-caption font-normal text-text-2">
              <p>{t('ytd', { amount: formatMoney(payslip.ytdNet) })}</p>
              <p>{t('generated')}</p>
            </footer>
          </article>
        </PdfFrame>
      </div>
    </Page>
  );
}
