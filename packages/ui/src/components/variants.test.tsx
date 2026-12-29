import { NextIntlClientProvider } from 'next-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import messages from '../i18n/en.json';
import { PageHeader } from '../patterns/page';
import { Button } from './button';
import { DescriptionList } from './card';
import { EmptyState } from './empty-state';
import { SignedDocumentCard, type SignedDocumentState } from './signed-document-card';
import { TabPanel, Tabs } from './tabs';

const html = renderToStaticMarkup;

describe('optional looks', () => {
  it('draws a quiet destructive button without the red fill', () => {
    const quiet = html(<Button variant="destructive-quiet">Reject</Button>);
    expect(quiet).toContain('text-negative-ink');
    expect(quiet).not.toContain('bg-negative-fill');
    expect(html(<Button variant="destructive">Reject</Button>)).toContain('bg-negative-fill');
  });

  it('draws segmented tabs with the same roles and no underline', () => {
    const tabs = (variant?: 'segmented') =>
      html(
        <Tabs
          variant={variant}
          aria-label="View"
          defaultValue="a"
          items={[
            { value: 'a', label: 'People' },
            { value: 'b', label: 'Checks' },
          ]}
        >
          <TabPanel value="a">People</TabPanel>
        </Tabs>,
      );
    expect(tabs()).toContain('bg-signal');
    expect(tabs('segmented')).not.toContain('bg-signal');
    for (const markup of [tabs(), tabs('segmented')]) {
      expect(markup).toContain('role="tablist"');
      expect(markup.match(/role="tab"/g)).toHaveLength(2);
    }
  });

  it('leaves the illustration out of an empty state only when asked', () => {
    expect(html(<EmptyState title="Nothing yet" />)).toContain('<svg');
    expect(html(<EmptyState title="Nothing yet" illustration={false} />)).not.toContain('<svg');
  });

  it('lays a description list out in three columns', () => {
    const list = (columns?: 2 | 3) =>
      html(
        <DescriptionList items={[{ label: 'Code', value: 'A1' }]} {...(columns && { columns })} />,
      );
    expect(list(3)).toContain('lg:grid-cols-3');
    expect(list(2)).not.toContain('lg:grid-cols-3');
  });
});

describe('PageHeader', () => {
  it('never cuts the subtitle, and keeps the whole title at hand', () => {
    const header = html(<PageHeader title="Salary register" subtitle="Every word of this." />);
    expect(header).toContain('title="Salary register"');
    expect(/<p class="([^"]*)"/.exec(header)?.[1]).not.toMatch(/truncate|line-clamp|one-line/);
  });

  it('hides the tab row while nothing in it can be used', () => {
    const header = html(<PageHeader title="Pay runs" tabs={<nav />} />);
    const row = /<div data-sh-page-tabs="true" class="([^"]*)"/.exec(header)?.[1];
    expect(row).toContain(':not(:has(a,button,[role=tab]))]:hidden');
    expect(header).toContain('id="sh-header-end"');
    expect(html(<PageHeader title="Pay runs" />)).not.toContain('data-sh-page-tabs');
  });
});

describe('SignedDocumentCard', () => {
  const STATES: SignedDocumentState[] = ['todo', 'downloaded', 'uploaded', 'accepted', 'sentBack'];
  const offered = (uploadAlways?: boolean) =>
    STATES.filter((state) =>
      html(
        <NextIntlClientProvider locale="en" timeZone="Asia/Kolkata" messages={{ ui: messages }}>
          <SignedDocumentCard
            title="Offer letter"
            state={state}
            onDownload={() => undefined}
            upload={<input type="file" />}
            {...(uploadAlways && { uploadAlways })}
          />
        </NextIntlClientProvider>,
      ).includes('type="file"'),
    );

  it('takes the signed copy after the download, or at any time before it is accepted', () => {
    expect(offered()).toEqual(['downloaded', 'sentBack']);
    expect(offered(true)).toEqual(['todo', 'downloaded', 'uploaded', 'sentBack']);
  });
});
