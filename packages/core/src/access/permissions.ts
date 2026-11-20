/*
 * Permission catalogue. Keys are `<module>.<resource>.<action>`; role grants may also use the
 * wildcards `*` and `<prefix>.*`. Modules register their keys once at import time:
 *
 *   export const leavePermissions = definePermissions({
 *     'leave.request.read': 'Read leave requests',
 *     'leave.request.approve': 'Approve leave requests',
 *   });
 */

const registry = new Map<string, string>();

export function definePermissions<const T extends Record<string, string>>(
  definitions: T,
): { [K in keyof T]: K } {
  const keys = {} as { [K in keyof T]: K };
  for (const [key, description] of Object.entries(definitions)) {
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2,}$/.test(key)) {
      throw new Error(`Permission key "${key}" must look like module.resource.action`);
    }
    const existing = registry.get(key);
    if (existing !== undefined && existing !== description) {
      throw new Error(`Permission "${key}" is already defined differently`);
    }
    registry.set(key, description);
    (keys as Record<string, string>)[key] = key;
  }
  return keys;
}

export function listPermissions(): { key: string; description: string }[] {
  return [...registry].map(([key, description]) => ({ key, description }));
}

/** True when the grant pattern (`*`, `core.*`, or an exact key) covers `permission`. */
export function permissionMatches(pattern: string, permission: string): boolean {
  if (pattern === '*' || pattern === permission) return true;
  return pattern.endsWith('.*') && permission.startsWith(pattern.slice(0, -1));
}

/** A grant pattern is valid when it is a wildcard or a registered key. */
export function isGrantablePermission(pattern: string): boolean {
  if (pattern === '*' || /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*\.\*$/.test(pattern)) return true;
  return registry.has(pattern);
}

export const corePermissions = definePermissions({
  'core.org.read': 'View organisation settings',
  'core.org.manage': 'Change organisation settings',
  'core.entity.read': 'View legal entities and their statutory registrations',
  'core.entity.manage': 'Create and change legal entities and their statutory registrations',
  'core.bank_account.read': 'View company bank accounts (numbers masked)',
  'core.bank_account.manage': 'Create and change company bank accounts',
  'core.location.read': 'View locations',
  'core.location.manage': 'Create and change locations',
  'core.department.read': 'View departments',
  'core.department.manage': 'Create and change departments',
  'core.user.read': 'View user accounts',
  'core.user.manage': 'Enable, disable and change user accounts',
  'core.role.read': 'View roles and role assignments',
  'core.role.manage': 'Create roles and assign them to users',
  'core.audit.read': 'View the audit trail and record activity',
  'core.sequence.manage': 'Configure document number formats',
  'sensitive.aadhaar.reveal': 'Reveal full Aadhaar numbers',
  'sensitive.pan.reveal': 'Reveal full PAN numbers',
  'sensitive.bank_account.reveal': 'Reveal full bank account numbers',
  'sensitive.salary.reveal': 'Reveal salary figures',
  'sensitive.uan.reveal': 'Reveal full UAN (provident fund account) numbers',
  'sensitive.esic.reveal': 'Reveal full ESIC insurance numbers',
});
