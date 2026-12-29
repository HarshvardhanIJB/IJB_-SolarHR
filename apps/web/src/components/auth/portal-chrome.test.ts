import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe("the portal's sign-out", () => {
  it('goes through the unsaved-changes guard', () => {
    const source = readFileSync(new URL('./portal-chrome.tsx', import.meta.url), 'utf8');
    expect(source).toContain('onClick={() => requestLeave(() => void signOut())}');
  });
});
