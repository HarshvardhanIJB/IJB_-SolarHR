'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type Ref } from 'react';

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
  frameRef,
  testId = 'preview',
}: {
  html: string;
  landscape: boolean;
  page: 'A4' | 'A3';
  /** Given where the screen prints the page: the frame may then open the print dialog. */
  frameRef?: Ref<HTMLIFrameElement>;
  testId?: string;
}) {
  const t = useTranslations('payDocuments.preview');
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const paper = PAGE[page];
  const sheet = landscape ? { width: paper.height, height: paper.width } : paper;
  // A page read to be printed shows all of itself, however far it runs.
  const [ran, setRan] = useState(0);
  const size = { width: sheet.width, height: Math.max(sheet.height, ran) };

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
      data-testid={testId}
    >
      <iframe
        ref={frameRef}
        title={t('frameTitle')}
        // Never scripts. Same origin and dialogs only where the page is printed from here.
        sandbox={frameRef ? 'allow-same-origin allow-modals' : ''}
        onLoad={(event) =>
          setRan(event.currentTarget.contentDocument?.documentElement.scrollHeight ?? 0)
        }
        srcDoc={html}
        width={size.width}
        height={size.height}
        className="absolute left-0 top-0"
        style={{ transform: `scale(${scale})`, transformOrigin: 'top left' }}
      />
    </div>
  );
}
