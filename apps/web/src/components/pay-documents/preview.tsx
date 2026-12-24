'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

/*
 * The preview is the page the server drew: shown in a frame that runs no script and loads nothing,
 * shrunk to the width there is (a phone included). Sizes are the paper's own.
 */

const PAGE = {
  A4: { width: 794, height: 1123 },
  A3: { width: 1123, height: 1587 },
};

export function PagePreview({
  html,
  landscape,
  page,
}: {
  html: string;
  landscape: boolean;
  page: 'A4' | 'A3';
}) {
  const t = useTranslations('payDocuments.preview');
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const paper = PAGE[page];
  const size = landscape ? { width: paper.height, height: paper.width } : paper;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / size.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [size.width]);

  return (
    <div
      ref={wrap}
      className="relative w-full min-w-0 overflow-hidden rounded-card border border-border"
      style={{ height: size.height * scale }}
      data-testid="preview"
    >
      <iframe
        title={t('frameTitle')}
        sandbox=""
        srcDoc={html}
        width={size.width}
        height={size.height}
        className="absolute left-0 top-0"
        style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}
      />
    </div>
  );
}
