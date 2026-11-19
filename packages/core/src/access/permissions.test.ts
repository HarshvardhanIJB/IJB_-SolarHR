import { describe, expect, it } from 'vitest';
import { definePermissions, isGrantablePermission, permissionMatches } from './permissions';

describe('permissions', () => {
  it('matches exact keys and wildcards', () => {
    expect(permissionMatches('core.user.read', 'core.user.read')).toBe(true);
    expect(permissionMatches('core.*', 'core.user.read')).toBe(true);
    expect(permissionMatches('*', 'leave.request.approve')).toBe(true);
    expect(permissionMatches('core.user.*', 'core.user_extra.read')).toBe(false);
    expect(permissionMatches('core.user.read', 'core.user.manage')).toBe(false);
  });

  it('registers module permissions and validates grants', () => {
    const keys = definePermissions({ 'demo.thing.read': 'Read things' });
    expect(keys['demo.thing.read']).toBe('demo.thing.read');
    expect(isGrantablePermission('demo.thing.read')).toBe(true);
    expect(isGrantablePermission('demo.*')).toBe(true);
    expect(isGrantablePermission('demo.unknown.read')).toBe(false);
    expect(() => definePermissions({ 'Bad Key': 'x' })).toThrow();
    expect(() => definePermissions({ 'demo.thing.read': 'Different' })).toThrow();
  });
});
