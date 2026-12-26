import { describe, expect, it, vi } from 'vitest';
import {
  addLeaveGuard,
  announceLeaveAsked,
  inAppDestination,
  onLeaveAsked,
  requestLeave,
} from './unsaved-changes';

const here = 'https://hr.example.test/staff/people/1?tab=pay';
const click = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};
const link = (href: string, target = '', download = false) => ({ href, target, download });

describe('inAppDestination', () => {
  it('names the page a plain click would go to', () => {
    expect(inAppDestination(click, link('/staff/leave'), here)).toBe('/staff/leave');
    expect(inAppDestination(click, link('?tab=docs#top'), here)).toBe(
      '/staff/people/1?tab=docs#top',
    );
  });
  it('leaves alone what keeps this page', () => {
    expect(inAppDestination(click, link('#main'), here)).toBeNull();
    expect(inAppDestination(click, link('/staff/leave', '_blank'), here)).toBeNull();
    expect(inAppDestination(click, link('/file.pdf', '', true), here)).toBeNull();
    expect(inAppDestination({ ...click, metaKey: true }, link('/x'), here)).toBeNull();
    expect(inAppDestination({ ...click, button: 1 }, link('/x'), here)).toBeNull();
    expect(inAppDestination({ ...click, defaultPrevented: true }, link('/x'), here)).toBeNull();
  });
  it('leaves another site to the browser’s own warning', () => {
    expect(inAppDestination(click, link('https://other.example.test/'), here)).toBeNull();
  });
});

describe('requestLeave', () => {
  it('goes at once when nothing is unsaved', () => {
    const go = vi.fn();
    requestLeave(go);
    expect(go).toHaveBeenCalledOnce();
  });
  it('asks the newest unsaved form first, and goes again once it is gone', () => {
    const go = vi.fn();
    const first = vi.fn();
    const second = vi.fn();
    const dropFirst = addLeaveGuard(first);
    const dropSecond = addLeaveGuard(second);
    requestLeave(go);
    expect(second).toHaveBeenCalledWith(go);
    expect(first).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    dropSecond();
    dropFirst();
    requestLeave(go);
    expect(go).toHaveBeenCalledOnce();
  });
});

describe('onLeaveAsked', () => {
  it('tells listeners until they unsubscribe', () => {
    const close = vi.fn();
    const stop = onLeaveAsked(close);
    announceLeaveAsked();
    stop();
    announceLeaveAsked();
    expect(close).toHaveBeenCalledOnce();
  });
});
