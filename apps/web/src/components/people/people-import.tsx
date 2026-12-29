'use client';

import { Banner, Button, Page, PageHeader, toast } from '@solarhr/ui';
import { Download, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { RecordSection } from '../org/record-section';
import { downloadBase64 } from '../imports/import-wizard';
import { PeopleSectionNav } from './section-nav';
import { useCan, useErrorText } from './hooks';

/** People → Import: the two Excel specs, with their template and export. */
export function PeopleImportHub() {
  const t = useTranslations('people.import');
  const errorText = useErrorText();
  const { can } = useCan();
  const exportFile = trpc.imports.export.useMutation({
    onSuccess: (result) => {
      downloadBase64(result.fileName, result.contentBase64);
      toast({
        title: result.sensitiveRevealed ? t('exportedRevealed') : t('exportedMasked'),
        tone: 'positive',
      });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const specs = [
    {
      key: 'people.employees',
      slug: 'employees',
      icon: <FileSpreadsheet aria-hidden="true" className="size-5" />,
    },
    {
      key: 'people.statutory',
      slug: 'statutory',
      icon: <ShieldCheck aria-hidden="true" className="size-5" />,
    },
  ] as const;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<PeopleSectionNav inHeader />}
      />
      {!can('people.import.manage') && (
        <Banner tone="warning" title={t('noImportTitle')} className="mb-4">
          {t('noImportBody')}
        </Banner>
      )}
      <div className="max-w-3xl">
        {specs.map((spec) => (
          <RecordSection
            key={spec.key}
            title={t(`${spec.slug}.title`)}
            subtitle={t(`${spec.slug}.body`)}
          >
            <p className="mb-4 flex items-start gap-2 text-callout text-text-2">
              {spec.icon}
              <span>{t(`${spec.slug}.note`)}</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {can('people.import.manage') && (
                <Button asChild>
                  <Link href={`/staff/people/import/${spec.slug}`}>{t('start')}</Link>
                </Button>
              )}
              <Button
                variant="ghost"
                leading={<Download />}
                loading={exportFile.isPending && exportFile.variables?.specKey === spec.key}
                onClick={() => exportFile.mutate({ specKey: spec.key })}
              >
                {t('export')}
              </Button>
            </div>
          </RecordSection>
        ))}
      </div>
    </Page>
  );
}
