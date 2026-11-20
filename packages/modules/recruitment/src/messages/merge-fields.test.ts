import { describe, expect, it } from 'vitest';
import { missingFields, renderMerge, unknownPlaceholders } from './merge-fields';

describe('merge fields', () => {
  it('renders allowed fields and leaves nothing behind for a missing one', () => {
    const values = { firstName: 'Meera', openingTitle: 'Design Engineer' };
    expect(renderMerge('Hi {{ firstName }}, about {{openingTitle}} {{applyLink}}.', values)).toBe(
      'Hi Meera, about Design Engineer .',
    );
    expect(missingFields('{{firstName}} {{applyLink}}', values)).toEqual(['applyLink']);
  });
  it('names placeholders that are not on the allow-list', () => {
    expect(unknownPlaceholders('Dear {{firstName}}', 'Your {{salary}} and {{phone}}')).toEqual([
      'salary',
      'phone',
    ]);
    expect(unknownPlaceholders(null, 'ok {{candidateName}}')).toEqual([]);
  });
  it('does not render text typed in as a value as a new placeholder', () => {
    expect(renderMerge('{{firstName}}', { firstName: '{{salary}}' })).toBe('{{salary}}');
  });
});
