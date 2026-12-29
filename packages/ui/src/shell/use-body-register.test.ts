import { describe, expect, it } from 'vitest';
import { holdRegister } from './use-body-register';

describe('the register on <body>', () => {
  it('follows a page with its own register and returns to the shell', () => {
    const body: DOMStringMap = {};
    // React runs a child's effect first: the page's comes before the shell's on a first load.
    const leavePage = holdRegister(body, 'personal', 'page');
    const leaveShell = holdRegister(body, 'operational', 'shell');
    expect(body.register).toBe('personal');
    leavePage();
    expect(body.register).toBe('operational');
    leaveShell();
    expect(body).not.toHaveProperty('register');
  });

  it('keeps the new page while the old one leaves after it', () => {
    const body: DOMStringMap = {};
    const leaveShell = holdRegister(body, 'operational', 'shell');
    const leaveOld = holdRegister(body, 'personal', 'page');
    const leaveNew = holdRegister(body, 'personal', 'page');
    leaveOld();
    expect(body.register).toBe('personal');
    leaveNew();
    expect(body.register).toBe('operational');
    leaveShell();
  });
});
