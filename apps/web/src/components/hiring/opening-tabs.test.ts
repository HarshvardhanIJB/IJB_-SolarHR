import { describe, expect, it } from 'vitest';
import { openingTabs } from './opening-tabs';

const holding =
  (...held: string[]) =>
  (permission: string) =>
    held.includes(permission);

describe('the tabs of an opening', () => {
  it('offers the applications only to someone who may read applications', () => {
    expect(openingTabs(holding('recruitment.opening.read'))).toEqual([
      'content',
      'preview',
      'links',
    ]);
    expect(
      openingTabs(holding('recruitment.opening.read', 'recruitment.application.read')),
    ).toEqual(['content', 'preview', 'links', 'applications']);
  });
});
