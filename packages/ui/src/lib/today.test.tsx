import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PickerToday, usePickerToday } from './today';

function Shown({ own }: { own?: string }) {
  return <p>{usePickerToday(own)}</p>;
}

describe('the pickers’ today', () => {
  it('is the organisation’s date the app gives, not the browser’s', () => {
    const html = renderToStaticMarkup(
      <PickerToday today="2031-04-01">
        <Shown />
      </PickerToday>,
    );
    expect(html).toBe('<p>2031-04-01</p>');
  });
  it('is the picker’s own when it is given one', () => {
    const html = renderToStaticMarkup(
      <PickerToday today="2031-04-01">
        <Shown own="2026-11-19" />
      </PickerToday>,
    );
    expect(html).toBe('<p>2026-11-19</p>');
  });
});
