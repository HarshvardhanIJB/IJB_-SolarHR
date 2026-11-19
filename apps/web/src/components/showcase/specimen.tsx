import { cn } from '@solarhr/ui';
import type { ReactNode } from 'react';

/** One showcase entry: name, what it is for, the live component, and notes on states/keyboard. */
export function Specimen({
  title,
  description,
  children,
  notes,
  className,
  wide,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  notes?: ReactNode;
  className?: string;
  wide?: boolean;
}) {
  return (
    <section
      className={cn('flex min-w-0 flex-col gap-3', wide && 'lg:col-span-2', className)}
      aria-labelledby={`sp-${slug(title)}`}
    >
      <div>
        <h2 id={`sp-${slug(title)}`} className="text-headline">
          {title}
        </h2>
        {description && <p className="mt-0.5 text-callout text-text-2">{description}</p>}
      </div>
      <div className="min-w-0 rounded-card border border-border bg-surface p-5 shadow-card">
        {children}
      </div>
      {notes && <p className="text-callout text-text-2">{notes}</p>}
    </section>
  );
}

export function SpecimenGrid({ children }: { children: ReactNode }) {
  return <div className="grid gap-x-6 gap-y-10 lg:grid-cols-2">{children}</div>;
}

/** Row of labelled examples inside a specimen. */
export function Row({
  label,
  children,
  className,
}: {
  label?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col gap-2 border-b border-border py-3 first:pt-0 last:border-0 last:pb-0',
        className,
      )}
    >
      {label && <p className="text-caption text-text-2">{label}</p>}
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}
