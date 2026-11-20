import { initials } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

/**
 * A drawn identity card (not a real document layout). Used for the viewer and verification desk.
 * Everything on it is invented.
 */
export function SampleId({
  name = 'Ananya Kulkarni',
  number = 'ABCPK 4821 Q',
  dob = '14/02/1991',
}: {
  name?: string;
  number?: string;
  dob?: string;
}) {
  const t = useTranslations('showcase.sampleDoc');
  return (
    <div className="sh-paper relative aspect-[1.586] w-[340px] max-w-full overflow-hidden rounded-card border border-border p-5 shadow-card">
      <div
        aria-hidden="true"
        className="absolute -right-10 -top-10 size-40 rounded-full bg-tint-2/10"
      />
      <p
        data-doc-field="issuer"
        className="w-fit text-caption font-semibold uppercase tracking-wide text-text-2"
      >
        {t('issuer')}
      </p>
      <p className="text-caption text-text-2">{t('kind')}</p>
      <div className="mt-4 flex gap-4">
        <div className="grid size-16 shrink-0 place-items-center rounded-control bg-surface-2 text-title-2 text-text-2">
          {initials(name)}
        </div>
        <div className="min-w-0 text-callout">
          <p data-doc-label="name" className="text-caption text-text-2">
            {t('name')}
          </p>
          <p data-doc-field="name" className="w-fit font-semibold">
            {name}
          </p>
          <p data-doc-label="dob" className="mt-1 text-caption text-text-2">
            {t('dob')}
          </p>
          <p data-doc-field="dob" className="num w-fit">
            {dob}
          </p>
        </div>
      </div>
      <p data-doc-label="number" className="mt-3 text-caption text-text-2">
        {t('number')}
      </p>
      <p data-doc-field="number" className="num w-fit font-mono text-headline tracking-widest">
        {number}
      </p>
    </div>
  );
}
