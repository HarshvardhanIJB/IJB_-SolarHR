'use client';

import { DocumentViewer, FileUploader, PdfFrame, UploadList, type UploadItem } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { SampleId } from '../sample-doc';
import { Specimen, SpecimenGrid } from '../specimen';

export function MediaGroup() {
  const t = useTranslations('showcase.g.media');
  const [items, setItems] = useState<UploadItem[]>([
    { id: 'u1', name: 'pan-card.jpg', size: '412 KB', status: 'done', message: t('verifiedPan') },
    {
      id: 'u2',
      name: 'degree-certificate.pdf',
      size: '1.8 MB',
      status: 'error',
      message: t('blurry'),
    },
  ]);
  useEffect(() => {
    const iv = setInterval(() => {
      setItems((list) =>
        list.map((it) => {
          if (it.status !== 'uploading') return it;
          const p = Math.min(1, (it.progress ?? 0) + 0.2);
          return p >= 1
            ? { ...it, status: 'done', progress: 1, message: t('received') }
            : { ...it, progress: p };
        }),
      );
    }, 300);
    return () => clearInterval(iv);
  }, [t]);
  return (
    <SpecimenGrid>
      <Specimen
        title={t('upload.title')}
        description={t('upload.description')}
        notes={t('upload.notes')}
      >
        <div className="flex flex-col gap-3">
          <FileUploader
            camera
            multiple
            accept="image/*,application/pdf"
            onFiles={(files) =>
              setItems((l) => [
                ...l,
                ...files.map((f, i) => ({
                  id: `${Date.now()}-${i}`,
                  name: f.name,
                  size: `${Math.max(1, Math.round(f.size / 1024))} KB`,
                  status: 'uploading' as const,
                  progress: 0,
                })),
              ])
            }
          />
          <UploadList
            items={items}
            onRemove={(id) => setItems((l) => l.filter((x) => x.id !== id))}
            onRetry={(id) =>
              setItems((l) =>
                l.map((x) => (x.id === id ? { ...x, status: 'uploading', progress: 0 } : x)),
              )
            }
          />
        </div>
      </Specimen>
      <Specimen
        title={t('viewer.title')}
        description={t('viewer.description')}
        notes={t('viewer.notes')}
      >
        <DocumentViewer
          alt={t('viewer.alt')}
          className="h-[360px]"
          highlight={{ x: 0.36, y: 0.42, w: 0.5, h: 0.12 }}
        >
          <SampleId />
        </DocumentViewer>
      </Specimen>
      <Specimen title={t('pdf.title')} description={t('pdf.description')} wide>
        <div className="mx-auto max-w-[640px]">
          <PdfFrame title={t('pdf.doc')} printable={false}>
            <div className="p-14">
              <p className="text-caption text-text-2">{t('pdf.ref')}</p>
              <h3 className="mt-6 text-title-2">{t('pdf.heading')}</h3>
              <p className="mt-4 text-body">{t('pdf.p1')}</p>
              <p className="mt-3 text-body">{t('pdf.p2')}</p>
              <div className="mt-10 h-px w-40 bg-border" />
              <p className="mt-2 text-callout text-text-2">Ishita Rao · {t('pdf.sign')}</p>
            </div>
          </PdfFrame>
        </div>
      </Specimen>
    </SpecimenGrid>
  );
}
