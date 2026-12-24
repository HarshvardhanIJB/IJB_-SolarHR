'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

/*
 * The preview is the page the server drew: shown in a frame that runs no script and loads nothing,
 * shrunk to the width there is (a phone included). Sizes are the paper's own.
 */

const PAGE = { portrait: { width: 794, height: 1123 }, landscape: { width: 1123, height: 794 } };

export function PagePreview({ html, landscape }: { html: string; landscape: boolean }) {
  const t = useTranslations('payDocuments.preview');
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const size = landscape ? PAGE.landscape : PAGE.portrait;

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
