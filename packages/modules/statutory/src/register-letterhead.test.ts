import { describe, expect, it } from 'vitest';
import type { ObjectStore } from '@solarhr/core/storage';
import { testPng } from '@solarhr/module-payroll-outputs/testing-pdf';
import { registerImages } from './registers';

/* A prescribed register carries the company's pictures only where its template says so. */
describe('the logo and letterhead on a statutory register', () => {
  const store = { get: async () => testPng(12, 4) } as unknown as ObjectStore;
  const entity = { logoFileKey: 'logo', letterheadFileKey: 'letterhead' };

  it('are left off unless the template chooses them', async () => {
    expect(await registerImages({ letterhead: false }, entity, store)).toEqual({
      logo: null,
      letterhead: null,
    });
  });

  it('are printed where it does', async () => {
    const images = await registerImages({ letterhead: true }, entity, store);
    expect(images.logo).toMatch(/^data:image\/png;base64,/);
    expect(images.letterhead).toMatch(/^data:image\/png;base64,/);
  });
});
