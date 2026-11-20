'use client';

import { Banner, Button, Sheet, SheetContent } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/** Shared shell of every edit sheet: title, error banner, save and cancel. */
export function EditSheet({
  open,
  onOpenChange,
  title,
  description,
  onSubmit,
  saving,
  failure,
  children,
  disabled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  onSubmit: () => void;
  saving: boolean;
  failure: string | null;
  children: ReactNode;
  disabled?: boolean;
}) {
  const t = useTranslations('people.common');
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={title}
        description={description}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button variant="primary" loading={saving} disabled={disabled} onClick={onSubmit}>
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {failure && <Banner tone="negative" title={failure} />}
          {children}
        </form>
      </SheetContent>
    </Sheet>
  );
}
