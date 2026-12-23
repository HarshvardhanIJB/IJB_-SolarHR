import { beforeEach, describe, expect, it, vi } from 'vitest';

const findOrgIdBySlug = vi.fn();
vi.mock('@solarhr/core', () => ({
  findOrgIdBySlug: (...args: unknown[]) => findOrgIdBySlug(...args),
  getEnv: () => ({ AUTH_ORG_SLUG: 'example' }),
}));
vi.mock('./db', () => ({ getDb: () => ({ db: {} }) }));

describe('careers organisation', () => {
  beforeEach(() => {
    findOrgIdBySlug.mockReset();
    (globalThis as { solarhrCareersOrg?: unknown }).solarhrCareersOrg = undefined;
  });

  it('asks again after a failure (before setup there is no organisation yet)', async () => {
    const { careersOrgId } = await import('./careers');
    findOrgIdBySlug.mockRejectedValueOnce(new Error('not found'));
    await expect(careersOrgId()).rejects.toThrow('not found');
    findOrgIdBySlug.mockResolvedValueOnce('org-1');
    await expect(careersOrgId()).resolves.toBe('org-1');
    await expect(careersOrgId()).resolves.toBe('org-1');
    expect(findOrgIdBySlug).toHaveBeenCalledTimes(2);
  });
});
