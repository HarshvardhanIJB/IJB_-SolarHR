'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { SignBox } from '../joining/sign-box';
import {
  DateField,
  day,
  FilePick,
  openLink,
  Row,
  sendFile,
  useErrorText,
  useFail,
  useNs,
  useReturnFocus,
} from '../records/shared';
import { LoadError } from '../load-error';

/** What the signed-in person holds, what they still have to sign for, and reporting a problem. */
export function MyAssetsPage() {
  const t = useNs('assets.mine');
  const to = useNs('assets.outcome');
  const tr = useNs('assets.reports');
  const th = useNs('assets.handovers');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.assets.mine.get.useQuery(undefined, { retry: false });
  const sign = trpc.assets.mine.sign.useMutation();
  const paper = trpc.assets.handover.document.useMutation();
  const report = trpc.assets.mine.report.useMutation();
  const photoRequest = trpc.assets.mine.photoRequest.useMutation();
  const photoComplete = trpc.assets.mine.photoComplete.useMutation();
  const [problem, setProblem] = useState<{ id: string; item: string } | null>(null);
  useReturnFocus(problem !== null);
  const [kind, setKind] = useState<'damaged' | 'lost'>('damaged');
  const [when, setWhen] = useState('');
  const [what, setWhat] = useState('');
  const refresh = () => {
    void utils.assets.invalidate();
    void utils.home.invalidate();
  };

  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('title')} />;
  const data = query.data;
  const toSign = data.handovers.filter((h) => h.signing === 'pending');
  const open = new Set(data.reports.filter((r) => r.status === 'open').map((r) => r.holdingId));

  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {/* A refresh that failed leaves the list on screen with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {!data.linked && <Banner tone="info" title={t('noPerson')} className="mb-6" />}
      <div className="flex flex-col gap-6">
        {toSign.map((handover) => (
          <Card key={handover.id} data-testid="to-sign">
            <CardHeader title={t('toSign')} subtitle={t('toSignBody')} />
            <ul className="mb-4 flex flex-col gap-1">
              {handover.items.map((item) => (
                <li key={item.id} className="text-body">
                  {item.description}
                </li>
              ))}
            </ul>
            <Button
              size="sm"
              className="mb-4"
              onClick={() =>
                paper.mutate({ handoverId: handover.id }, { onSuccess: openLink, onError: fail })
              }
            >
              {t('paper')}
            </Button>
            <SignBox
              testId="sign-handover"
              busy={sign.isPending}
              onSign={(signature) =>
                sign.mutate(
                  { handoverId: handover.id, signature },
                  {
                    onSuccess: () => {
                      toast({ title: t('signed'), tone: 'positive' });
                      refresh();
                    },
                    onError: fail,
                  },
                )
              }
            />
          </Card>
        ))}
        <Card>
          <CardHeader title={t('held')} />
          {data.held.length === 0 ? (
            <EmptyState compact illustration="inbox" title={t('nothing')} />
          ) : (
            <ul>
              {data.held.map((item) => (
                <Row
                  key={item.id}
                  testId="held-item"
                  actions={
                    open.has(item.id) ? (
                      <Badge tone="warning">{t('reportOpen')}</Badge>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => {
                          setKind('damaged');
                          setWhen(data.today);
                          setWhat('');
                          setProblem({ id: item.id, item: item.typeName });
                        }}
                      >
                        {t('report')}
                      </Button>
                    )
                  }
                >
                  <p className="text-body">{item.description}</p>
                  <p className="text-callout text-text-2">
                    {t('issuedOn', { date: day(item.issuedOn) })}
                    {item.replacementDueOn
                      ? ` · ${t('replaceBy', { date: day(item.replacementDueOn) })}`
                      : ''}
                  </p>
                </Row>
              ))}
            </ul>
          )}
        </Card>
        {data.reports.length > 0 && (
          <Card>
            <CardHeader title={t('reports')} />
            <ul>
              {data.reports.map((r) => (
                <li key={r.id} className="border-b border-border py-4 last:border-b-0">
                  <p className="text-body">{r.item}</p>
                  <p className="text-callout text-text-2">
                    {tr(`kind.${r.kind}`)} · {day(r.occurredOn)}
                    {r.resolution ? ` · ${r.resolution}` : ''}
                  </p>
                  {r.status === 'open' && (
                    <div className="mt-2">
                      <FilePick
                        camera
                        accept="image/jpeg,image/png,image/webp"
                        title={t('addPhoto')}
                        onFile={async (file) => {
                          await sendFile(
                            file,
                            (meta) => photoRequest.mutateAsync({ reportId: r.id, ...meta }),
                            (intentId) => photoComplete.mutateAsync({ reportId: r.id, intentId }),
                          );
                        }}
                      />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Card>
        )}
        {data.handovers.length > 0 && (
          <Card>
            <CardHeader title={t('acknowledgements')} />
            <ul>
              {data.handovers.map((handover) => (
                <Row
                  key={handover.id}
                  testId="acknowledgement"
                  actions={
                    <>
                      <Badge tone={handover.signing === 'signed' ? 'positive' : 'warning'}>
                        {th(handover.signing)}
                      </Badge>
                      {handover.signing !== 'unavailable' && (
                        <Button
                          size="sm"
                          onClick={() =>
                            paper.mutate(
                              { handoverId: handover.id },
                              { onSuccess: openLink, onError: fail },
                            )
                          }
                        >
                          {t('paper')}
                        </Button>
                      )}
                    </>
                  }
                >
                  <p className="text-body">{t('issuedOn', { date: day(handover.issuedOn) })}</p>
                  <p className="text-callout text-text-2">
                    {handover.items.map((i) => i.typeName).join(', ')}
                  </p>
                </Row>
              ))}
            </ul>
          </Card>
        )}
        {data.past.length > 0 && (
          <Card>
            <CardHeader title={t('past')} />
            <ul>
              {data.past.map((item) => (
                <Row key={item.id} actions={<Badge tone="neutral">{to(item.outcome)}</Badge>}>
                  <p className="text-body">{item.description}</p>
                </Row>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <Dialog open={problem !== null} onOpenChange={(o) => !o && setProblem(null)}>
        <DialogContent
          title={t('reportTitle', { item: problem?.item ?? '' })}
          size="sm"
          footer={
            <Button
              variant="primary"
              loading={report.isPending}
              disabled={what.trim().length < 5 || !when}
              onClick={() =>
                problem &&
                report.mutate(
                  { holdingId: problem.id, kind, occurredOn: when, description: what },
                  {
                    onSuccess: () => {
                      setProblem(null);
                      toast({ title: t('reported'), tone: 'positive' });
                      refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {t('send')}
            </Button>
          }
        >
          <div className="flex flex-col gap-4">
            <SegmentedControl
              aria-label={t('kind')}
              value={kind}
              onValueChange={setKind}
              options={[
                { value: 'damaged', label: tr('kind.damaged') },
                { value: 'lost', label: tr('kind.lost') },
              ]}
              fullWidth
            />
            <Field label={t('when')}>
              <DateField value={when} onChange={setWhen} max={data.today} />
            </Field>
            <Field label={t('what')}>
              <Textarea rows={3} value={what} onChange={(e) => setWhat(e.target.value)} />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
