/** A stored source that is wrong must not take the rules screen down. */
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '../../../messages/en/rules.json';
import { ProvenanceBlock } from './field-card';
import type { FieldState } from './hooks';
import { ConfidenceBadge } from './status';

const field = {
  sources: [
    {
      id: 'entered_1',
      title: 'A note',
      kind: 'secondary',
      accessed: '2026-99-99',
      url: 'javascript:alert(1)',
    },
  ],
  review: '',
  note: null,
  verification: 'unverified',
  enteredByName: null,
} as unknown as FieldState;

describe('the sources of a field', () => {
  it('renders a date that is not one, and links only web addresses', () => {
    const html = renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'en',
        messages: { rules: en },
        timeZone: 'Asia/Kolkata',
        children: createElement(ProvenanceBlock, { field }),
      }),
    );
    expect(html).toContain('A note');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<a ');
  });
});

describe('the confidence badge', () => {
  const badge = (kind: string) =>
    renderToStaticMarkup(
      createElement(NextIntlClientProvider, {
        locale: 'en',
        messages: { rules: en },
        timeZone: 'Asia/Kolkata',
        children: createElement(ConfidenceBadge, {
          confidence: 'primary_confirmed',
          sources: [{ kind }],
        }),
      }),
    );

  it('does not call a summary page the primary source', () => {
    expect(badge('primary')).toContain('Primary source confirmed');
    expect(badge('official_summary')).toContain('Confirmed on an official summary');
    expect(badge('official_summary')).not.toContain('Primary source');
  });
});
