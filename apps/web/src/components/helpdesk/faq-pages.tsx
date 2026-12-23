'use client';

import {
  Badge,
  Button,
  Card,
  Checkbox,
  CollectionPage,
  Field,
  Input,
  Page,
  RecordPage,
  SearchField,
  Sheet,
  SheetContent,
  TabPanel,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type FaqView } from './hooks';
import { ErrorBanner, LinkButton, ListState } from './parts';

function useCanManageFaq(): boolean {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return (me.data?.grants ?? []).some(
    (g) => g.permission === '*' || g.permission === 'helpdesk.faq.manage',
  );
}

function ArticleSheet({
  open,
  onOpenChange,
  article,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  article: FaqView | null;
}) {
  const t = useTranslations('helpdesk.faq');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [keywords, setKeywords] = useState('');
  const [published, setPublished] = useState(true);
  const save = trpc.helpdesk.faq.save.useMutation({
    onSuccess: () => {
      void utils.helpdesk.faq.list.invalidate();
      void utils.helpdesk.faq.get.invalidate();
      toast({ title: t('saved'), tone: 'positive' });
      onOpenChange(false);
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!open) return;
    setTitle(article?.title ?? '');
    setBody(article?.body ?? '');
    setKeywords(article?.keywords ?? '');
    setPublished(article?.published ?? true);
    reset();
  }, [open, article, reset]);
  const valid = title.trim().length >= 3 && body.trim().length >= 3;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={article ? t('editTitle') : t('newTitle')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="faq-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="faq-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          id="faq-form"
          data-testid="faq-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              save.mutate({
                ...(article ? { id: article.id } : {}),
                title: title.trim(),
                body: body.trim(),
                keywords: keywords.trim(),
                published,
              });
          }}
        >
          <Field label={t('articleTitle')} required>
            <Input
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              data-testid="faq-title"
            />
          </Field>
          <Field label={t('articleBody')} required>
            <Textarea
              rows={8}
              maxLength={8000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              data-testid="faq-body"
            />
          </Field>
          <Field label={t('keywords')} hint={t('keywordsHint')}>
            <Input value={keywords} maxLength={500} onChange={(e) => setKeywords(e.target.value)} />
          </Field>
          <Checkbox
            checked={published}
            onCheckedChange={(v) => setPublished(v === true)}
            label={t('published')}
            description={t('publishedHint')}
          />
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="faq-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The FAQ: articles HR wrote, searchable here and offered while a person types a subject.
 *
 * TESTIDS: faq-page, faq-search, faq-list, faq-item, faq-new
 */
export function FaqPage() {
  const t = useTranslations('helpdesk.faq');
  const errorText = useErrorText();
  const manage = useCanManageFaq();
  const list = trpc.helpdesk.faq.list.useQuery(undefined, { retry: false });
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(false);
  const needle = q.trim().toLowerCase();
  const rows = (list.data ?? []).filter(
    (a) => needle === '' || `${a.title} ${a.keywords} ${a.body}`.toLowerCase().includes(needle),
  );
  return (
    <div data-testid="faq-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: manage ? (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setEditing(true)}
              data-testid="faq-new"
            >
              {t('new')}
            </Button>
          ) : (
            <LinkButton href="/staff/help/new">{t('ask')}</LinkButton>
          ),
        }}
        above={
          <SearchField
            aria-label={t('search')}
            placeholder={t('search')}
            value={q}
            onValueChange={setQ}
            data-testid="faq-search"
          />
        }
        table={
          <div data-testid="faq-list">
            <ListState
              query={{
                data: list.data ? rows : undefined,
                isLoading: list.isLoading,
                isError: list.isError,
                refetch: list.refetch,
                error: list.error,
              }}
              errorTitle={errorText(list.error)}
              empty={{ title: t('emptyTitle'), description: t('emptyText') }}
            >
              {(items) => (
                <ul className="flex flex-col gap-3">
                  {items.map((a) => (
                    <li key={a.id}>
                      <Link
                        href={`/staff/help/faq/${a.id}`}
                        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
                        data-testid="faq-item"
                      >
                        <Card interactive className="flex flex-col gap-1">
                          <span className="text-body font-medium text-text">{a.title}</span>
                          <span className="line-clamp-2 text-callout text-text-2">{a.body}</span>
                          {!a.published && <Badge tone="warning">{t('draft')}</Badge>}
                        </Card>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </ListState>
          </div>
        }
      />
      <ArticleSheet open={editing} onOpenChange={setEditing} article={null} />
    </div>
  );
}

/** One article, as a record; HR may edit it. TESTIDS: faq-record, faq-edit, faq-ask */
export function FaqRecordPage({ id }: { id: string }) {
  const t = useTranslations('helpdesk.faq');
  const errorText = useErrorText();
  const manage = useCanManageFaq();
  const query = trpc.helpdesk.faq.get.useQuery({ id }, { retry: false });
  const [editing, setEditing] = useState(false);
  if (query.isError && !query.data) {
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  }
  const article = query.data;
  if (!article) {
    return (
      <Page width="reading">
        <div role="status" aria-busy="true">
          {t('loading')}
        </div>
      </Page>
    );
  }
  return (
    <div data-testid="faq-record">
      <RecordPage
        header={{
          title: article.title,
          back: { href: '/staff/help/faq', label: t('back') },
          actions: manage ? (
            <Button onClick={() => setEditing(true)} data-testid="faq-edit">
              {t('edit')}
            </Button>
          ) : undefined,
        }}
        tabs={[{ value: 'article', label: t('article') }]}
      >
        <TabPanel value="article">
          <div className="flex flex-col gap-6">
            <p className="whitespace-pre-wrap break-words text-body text-text">{article.body}</p>
            <div>
              <LinkButton href="/staff/help/new" testId="faq-ask">
                {t('stillAsk')}
              </LinkButton>
            </div>
          </div>
        </TabPanel>
      </RecordPage>
      <ArticleSheet open={editing} onOpenChange={setEditing} article={article} />
    </div>
  );
}
