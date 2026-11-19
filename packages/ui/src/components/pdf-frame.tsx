'use client';

import { Download, Printer } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';
import { Button } from './button';

export interface PdfFrameProps {
  /** Document content laid out at A4 width (794 px @ 96 dpi). */
  children: ReactNode;
  title: string;
  className?: string | undefined;
  onDownload?: () => void;
  /** Show the print button (prints only the document; chrome is hidden by print styles). */
  printable?: boolean;
  /** Toolbar on top of the frame. */
  toolbar?: boolean;
  /**
   * `scale` (default): a fixed A4 page shrunk to fit (previews, thumbnails).
   * `reflow`: the page takes the container width up to A4 and content reflows; use container
   * query variants (@md:, @lg:) inside. Best for documents read on phones (payslips, résumés).
   */
  fit?: 'scale' | 'reflow';
  /** Page count for `scale`, used to reserve height before measuring (no layout shift). */
  pages?: number;
}

const A4_W = 794;
const A4_H = 1123;

/**
 * PDF frame: a paper page that scales to fit its container (transform), with print and download.
 * The page is the print root: everything else on screen is hidden when printing.
 */
export function PdfFrame({
  children,
  title,
  className,
  onDownload,
  printable = true,
  toolbar = true,
  fit = 'scale',
  pages = 1,
}: PdfFrameProps) {
  const t = useUiT();
  const wrap = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<number | null>(null);

  useEffect(() => {
    if (fit !== 'scale') return;
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setScale(Math.min(1, el.clientWidth / A4_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      {toolbar && (
        <div className="flex items-center justify-between gap-2" data-print-hide>
          <p className="truncate text-callout text-text-2">{title}</p>
          <div className="flex gap-2">
            {onDownload && (
              <Button size="sm" leading={<Download />} onClick={onDownload}>
                {t('pdf.download')}
              </Button>
            )}
            {printable && (
              <Button size="sm" leading={<Printer />} onClick={() => window.print()}>
                {t('pdf.print')}
              </Button>
            )}
          </div>
        </div>
      )}
      {fit === 'reflow' ? (
        <div
          data-print-root
          aria-label={title}
          role="document"
          className="sh-paper @container mx-auto w-full max-w-[794px] rounded-xs border border-border shadow-popover"
        >
          {children}
        </div>
      ) : (
        // Height is reserved from the A4 ratio; scaling is a transform, so nothing shifts.
        <div
          ref={wrap}
          className="sh-pdf-wrap relative w-full overflow-hidden rounded-xs shadow-popover"
          style={{ aspectRatio: `${A4_W} / ${A4_H * pages}` }}
        >
          <div
            data-print-root
            aria-label={title}
            role="document"
            className="sh-paper sh-pdf-page absolute left-0 top-0 origin-top-left rounded-xs border border-border"
            style={{
              width: A4_W,
              minHeight: A4_H * pages,
              ...(scale === null ? {} : { transform: `scale(${scale})` }),
            }}
          >
            {children}
          </div>
        </div>
      )}
    </div>
  );
}
