'use client';

import {
  Banner,
  Button,
  Combobox,
  DatePicker,
  DescriptionList,
  Field,
  GradePill,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { buildTree, descendantsOfSeat, wouldLoop, type ChartNode } from '@solarhr/module-org/chart';
import { ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useErrorText } from '../org/hooks';
import { useEscapeClose } from './use-escape';

export interface ReparentSheetProps {
  /** The seat whose reporting line changes; null closes the sheet. */
  seatId: string | null;
  /** Manager chosen by dropping the seat on another one. */
  initialTargetId: string | null;
  nodes: readonly ChartNode[];
  departmentName: (id: string) => string;
  /** Default date: the chart's "as of" date when it is in the future, otherwise today. */
  defaultDate: string;
  onClose: () => void;
}

/**
 * Confirmation sheet for a reporting-line change: shows the change, asks for the effective date and
 * a reason, refuses loops and warns about a move across departments. Confirming only proposes: the
 * change goes through the approval and the maker cannot approve it.
 */
export function ReparentSheet({
  seatId,
  initialTargetId,
  nodes,
  departmentName,
  defaultDate,
  onClose,
}: ReparentSheetProps) {
  const today = useOrgToday();
  const t = useTranslations('org.chart.reparent');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const seat = seatId ? tree.nodes.get(seatId) : undefined;
  const [targetId, setTargetId] = useState<string | null>(initialTargetId);
  const [effectiveFrom, setEffectiveFrom] = useState(defaultDate);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (seatId) {
      setTargetId(initialTargetId);
      setEffectiveFrom(defaultDate > today ? defaultDate : today);
      setReason('');
      setError(null);
    }
  }, [seatId, initialTargetId, defaultDate, today]);

  useEscapeClose(seatId !== null, onClose);

  const propose = trpc.org.positions.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), description: t('sentBody'), tone: 'positive' });
      void utils.org.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  const below = useMemo(
    () => (seat ? new Set(descendantsOfSeat(tree, seat.id)) : new Set<string>()),
    [tree, seat],
  );
  const options = useMemo(
    () =>
      nodes
        .filter((n) => seat && n.id !== seat.id && !below.has(n.id))
        .map((n) => ({
          value: n.id,
          label: n.title,
          hint: `${n.holderName ?? t('vacant')} · ${departmentName(n.departmentId)}`,
          keywords: [n.code, n.holderName ?? '', departmentName(n.departmentId)],
        })),
    [nodes, seat, below, t, departmentName],
  );

  const current = seat?.parentId ? tree.nodes.get(seat.parentId) : undefined;
  const target = targetId ? tree.nodes.get(targetId) : undefined;
  const refused = Boolean(seat && target && wouldLoop(tree, seat.id, target.id));
  const unchanged = Boolean(seat && target && seat.parentId === target.id);
  const crossDepartment = Boolean(seat && target && seat.departmentId !== target.departmentId);
  const targetVacant = Boolean(target?.vacant);
  const ready = Boolean(seat && target && !refused && !unchanged && effectiveFrom);

  return (
    <Sheet open={seatId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('description')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={propose.isPending}
              onClick={() => {
                if (!seat || !target) return;
                setError(null);
                propose.mutate({
                  kind: 'reporting_line',
                  positionId: seat.id,
                  effectiveFrom,
                  ...(reason.trim() ? { reason: reason.trim() } : {}),
                  values: { reportsToPositionId: target.id },
                });
              }}
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        {seat && (
          <div className="flex flex-col gap-5">
            <div className="rounded-card border border-border bg-surface-2 p-4">
              <p className="text-caption text-text-2">{t('seat')}</p>
              <p className="flex items-center gap-2 text-headline">
                {seat.title} <GradePill grade={seat.gradeCode} />
              </p>
              <p className="text-callout text-text-2">{seat.holderName ?? t('vacant')}</p>
              <div className="mt-3 flex items-center gap-3 text-callout">
                <span className="min-w-0 flex-1">
                  <span className="block text-caption text-text-2">{t('from')}</span>
                  <span className="block truncate" data-testid="reparent-from">
                    {current ? current.title : t('top')}
                  </span>
                </span>
                <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-text-2" />
                <span className="min-w-0 flex-1">
                  <span className="block text-caption text-text-2">{t('to')}</span>
                  <span className="block truncate font-semibold" data-testid="reparent-to">
                    {target ? target.title : t('choose')}
                  </span>
                </span>
              </div>
            </div>

            <Field label={t('newManager')} required>
              <Combobox
                value={targetId}
                onValueChange={setTargetId}
                options={options}
                placeholder={t('choose')}
                searchPlaceholder={t('search')}
                aria-label={t('newManager')}
              />
            </Field>

            {refused && (
              <Banner tone="negative" title={t('loopTitle')}>
                {t('loopBody', { seat: seat.title, manager: target?.title ?? '' })}
              </Banner>
            )}
            {unchanged && <Banner tone="info" title={t('unchanged')} />}
            {!refused && crossDepartment && target && (
              <Banner tone="warning" title={t('crossTitle')}>
                {t('crossBody', {
                  seat: seat.title,
                  own: departmentName(seat.departmentId),
                  other: departmentName(target.departmentId),
                })}
              </Banner>
            )}
            {!refused && targetVacant && (
              <Banner tone="info" title={t('vacantManagerTitle')}>
                {t('vacantManagerBody')}
              </Banner>
            )}

            <Field label={t('effective')} hint={t('effectiveHint')} required>
              <DatePicker value={effectiveFrom} onValueChange={(v) => setEffectiveFrom(v ?? '')} />
            </Field>
            <Field label={t('reason')} optionalLabel={t('optional')}>
              <Textarea
                rows={3}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
            {error && (
              <Banner tone="negative" title={t('failed')}>
                {error}
              </Banner>
            )}
            <DescriptionList
              columns={1}
              items={[{ label: t('approvalLabel'), value: t('approvalNote') }]}
            />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
