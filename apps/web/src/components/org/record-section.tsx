import { cn } from '@solarhr/ui';
import type { ReactNode } from 'react';

/**
 * One part of a record: a heading, its action, and the facts under it, set apart from the part above
 * by a hairline. Flat on the page, so a table or an approval inside it is never a card in a card.
 */
export function RecordSection({
  title,
  subtitle,
  action,
  stackOnPhone = false,
  className,
  children,
  ...rest
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  /** Two or more buttons go under the heading on a phone, which they would otherwise crowd. */
  stackOnPhone?: boolean;
  className?: string;
  children?: ReactNode;
  'data-testid'?: string;
}) {
  return (
    <section
      className={cn('border-t border-border py-5 first:border-t-0 first:pt-0 last:pb-0', className)}
      {...rest}
    >
      <div
        className={cn(
          'mb-3 flex items-start justify-between gap-x-3 gap-y-2',
          stackOnPhone && 'flex-col sm:flex-row',
        )}
      >
        <div className="min-w-0">
          <h3 className="text-headline">{title}</h3>
          {subtitle && <p className="text-callout text-text-2">{subtitle}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** Two columns of label and value pairs, three where the window is wide enough. */
export const RECORD_COLUMNS = 'gap-y-4 xl:grid-cols-3 [&_dd]:break-words';
