import { describe, expect, it } from 'vitest';
import type { WorkflowInput } from '../approvals/workflows';
import { withoutDemoValues } from './items';

/* A real site's workflow may ask for more approvals than the demo's, never fewer. */

const at = new Date('2024-04-01T00:00:00+05:30');

describe('workflows on a real site', () => {
  it('keeps the step of an amount threshold and makes it apply to every request', () => {
    const requisition: WorkflowInput = {
      entityType: 'recruitment.requisition',
      name: 'Manpower requisition approval (demo)',
      effectiveFrom: at,
      fallbackRoleKey: 'hr_admin',
      steps: [
        { name: 'Department head', approver: { kind: 'resolver', ref: 'department_head' } },
        { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' } },
        {
          name: 'Director approval',
          approver: { kind: 'role', ref: 'director' },
          conditions: [{ fact: 'amountPaise', op: 'gte', value: '120000000' }],
        },
      ],
    };
    const real = withoutDemoValues(requisition);
    expect(real.name).toBe('Manpower requisition approval');
    expect(real.steps.map((s) => s.name)).toEqual([
      'Department head',
      'HR review',
      'Director approval',
    ]);
    expect(real.steps[2]).not.toHaveProperty('conditions');
    expect(real.steps[2]!.approver).toEqual({ kind: 'role', ref: 'director' });
  });

  it('keeps the step of a number threshold and makes it apply to every request', () => {
    const leave: WorkflowInput = {
      entityType: 'leave.request',
      name: 'Leave approval (demo)',
      effectiveFrom: at,
      fallbackRoleKey: 'hr_admin',
      steps: [
        { name: 'Reporting manager', approver: { kind: 'resolver', ref: 'reporting_manager' } },
        {
          name: 'HR approval',
          approver: { kind: 'role', ref: 'hr_admin' },
          conditions: [{ fact: 'days', op: 'gt', value: 5 }],
        },
      ],
    };
    const real = withoutDemoValues(leave);
    expect(real.steps).toHaveLength(2);
    expect(real.steps[1]).toMatchObject({ name: 'HR approval' });
    expect(real.steps[1]).not.toHaveProperty('conditions');
  });

  it('keeps conditions on yes/no facts and on rule values', () => {
    const claim: WorkflowInput = {
      entityType: 'expenses.claim',
      name: 'Expense claim',
      effectiveFrom: at,
      fallbackRoleKey: 'hr_admin',
      steps: [
        {
          name: 'HR exception',
          approver: { kind: 'role', ref: 'hr_admin' },
          conditions: [{ fact: 'hasException', op: 'eq', value: true }],
        },
        {
          name: 'Outside the band',
          approver: { kind: 'role', ref: 'payroll' },
          conditions: [{ fact: 'outOfBand', op: 'eq', value: 'yes' }],
        },
        {
          name: 'Director',
          approver: { kind: 'role', ref: 'director' },
          conditions: [
            { fact: 'amountPaise', op: 'gte', valueFrom: { source: 'rules', key: 'x.limit' } },
          ],
        },
      ],
    };
    expect(withoutDemoValues(claim).steps).toEqual(claim.steps);
  });
});
