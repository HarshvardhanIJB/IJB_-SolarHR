'use client';

import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTrigger,
  Field,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  Sheet,
  SheetContent,
  SheetTrigger,
  Textarea,
  Timeline,
  Tooltip,
  toast,
} from '@solarhr/ui';
import { HelpCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { foundationText as f } from '../data/foundation';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function OverlaysGroup() {
  const t = useTranslations('showcase.g.overlays');
  const [confirm, setConfirm] = useState(false);
  return (
    <SpecimenGrid>
      <Specimen title={t('tooltip.title')} description={t('tooltip.description')}>
        <Row>
          <Tooltip content={t('tooltip.ctc')}>
            <Button variant="ghost" leading={<HelpCircle />}>
              {t('tooltip.trigger')}
            </Button>
          </Tooltip>
          <Tooltip content={t('tooltip.side')} side="right">
            <Button>{t('tooltip.right')}</Button>
          </Tooltip>
        </Row>
      </Specimen>
      <Specimen title={t('popover.title')} description={t('popover.description')}>
        <Popover>
          <PopoverTrigger asChild>
            <Button>{t('popover.trigger')}</Button>
          </PopoverTrigger>
          <PopoverContent className="w-72">
            <div className="flex flex-col gap-3">
              <p className="text-headline">{t('popover.heading')}</p>
              <Field label={t('popover.reason')}>
                <Select
                  defaultValue="docs"
                  options={[
                    { value: 'docs', label: t('popover.docs') },
                    { value: 'pay', label: t('popover.pay') },
                  ]}
                />
              </Field>
              <Button
                variant="primary"
                size="sm"
                onClick={() => toast({ title: t('popover.done') })}
              >
                {t('popover.apply')}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </Specimen>
      <Specimen
        title={t('dialog.title')}
        description={t('dialog.description')}
        notes={t('dialog.notes')}
      >
        <Row>
          <Dialog>
            <DialogTrigger asChild>
              <Button>{t('dialog.open')}</Button>
            </DialogTrigger>
            <DialogContent
              title={t('dialog.heading')}
              description={t('dialog.sub')}
              footer={
                <>
                  <DialogClose asChild>
                    <Button variant="ghost">{t('cancel')}</Button>
                  </DialogClose>
                  <DialogClose asChild>
                    <Button variant="primary" onClick={() => toast({ title: t('dialog.sent') })}>
                      {t('dialog.send')}
                    </Button>
                  </DialogClose>
                </>
              }
            >
              <div className="flex flex-col gap-4">
                <Field label={t('dialog.to')}>
                  <Input defaultValue="ananya.kulkarni@example.com" />
                </Field>
                <Field label={t('dialog.message')}>
                  <Textarea rows={4} defaultValue={t('dialog.body')} />
                </Field>
              </div>
            </DialogContent>
          </Dialog>
          <Button variant="destructive" onClick={() => setConfirm(true)}>
            {t('confirm.open')}
          </Button>
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            destructive
            title={t('confirm.heading')}
            description={t('confirm.body')}
            confirmLabel={t('confirm.action')}
            onConfirm={() => toast({ title: t('confirm.done'), tone: 'info' })}
          />
        </Row>
      </Specimen>
      <Specimen
        title={t('sheet.title')}
        description={t('sheet.description')}
        notes={t('sheet.notes')}
      >
        <Sheet>
          <SheetTrigger asChild>
            <Button>{t('sheet.open')}</Button>
          </SheetTrigger>
          <SheetContent
            title={t('sheet.heading')}
            description={t('sheet.sub')}
            footer={<Button variant="primary">{t('sheet.approve')}</Button>}
          >
            <Timeline
              items={[
                { id: '1', actor: 'Kabir Malhotra', title: t('sheet.e1'), time: t('sheet.t1') },
                {
                  id: '2',
                  actor: 'Ishita Rao',
                  title: t('sheet.e2'),
                  time: t('sheet.t2'),
                  tone: 'positive',
                },
                { id: '3', title: t('sheet.e3'), time: t('sheet.t3'), tone: 'accent' },
              ]}
            />
          </SheetContent>
        </Sheet>
      </Specimen>
      <Specimen title={f.sheet.title} description={f.sheet.description}>
        <Row>
          {(['sm', 'md', 'lg', 'xl'] as const).map((size) => (
            <Sheet key={size}>
              <SheetTrigger asChild>
                <Button>{f.sheet.sizes[size]}</Button>
              </SheetTrigger>
              <SheetContent size={size} title={f.sheet.sizes[size]}>
                <p className="text-body">{f.sheet.body}</p>
              </SheetContent>
            </Sheet>
          ))}
        </Row>
      </Specimen>
    </SpecimenGrid>
  );
}
