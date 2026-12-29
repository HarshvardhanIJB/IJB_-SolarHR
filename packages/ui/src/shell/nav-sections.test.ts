import { describe, expect, it } from 'vitest';
import { sectionForPath } from './nav-sections';

const nav = [
  { id: 'home', items: [{ href: '/staff' }] },
  { id: 'people', items: [{ href: '/staff/people' }, { href: '/staff/people/probation' }] },
  { id: 'pay', items: [{ href: '/staff/payroll' }, { href: '/staff/pay' }] },
];

describe('the section a page without its own link belongs to', () => {
  it('is the one holding the longest start of the path', () => {
    expect(sectionForPath('/staff/people/123', nav)).toBe('people');
    expect(sectionForPath('/staff/people/probation/123', nav)).toBe('people');
    expect(sectionForPath('/staff/payroll/runs/123/register', nav)).toBe('pay');
  });

  it('matches whole segments only', () => {
    expect(sectionForPath('/staff/peoples', nav)).toBe('home');
    expect(sectionForPath('/staff/payments', nav.slice(1))).toBe('people');
  });

  it('is the first one when nothing matches', () => {
    expect(sectionForPath('/elsewhere', nav.slice(1))).toBe('people');
    expect(sectionForPath('/elsewhere', [])).toBeUndefined();
  });
});
