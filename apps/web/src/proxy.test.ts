import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { PATH_HEADER } from './lib/route-access';
import { proxy } from './proxy';

const request = (path: string, cookie?: string) =>
  new NextRequest(`http://localhost:3000${path}`, cookie ? { headers: { cookie } } : {});

describe('proxy', () => {
  it('sends a signed-out visitor to the staff sign-in, remembering the path', () => {
    const response = proxy(request('/staff/account/security?tab=1'));
    expect(response.status).toBe(307);
    expect(
      new URL(response.headers.get('location')!).pathname +
        new URL(response.headers.get('location')!).search,
    ).toBe('/staff/sign-in?next=%2Fstaff%2Faccount%2Fsecurity%3Ftab%3D1');
  });

  it('sends candidate paths to the candidate sign-in', () => {
    const response = proxy(request('/candidate'));
    expect(new URL(response.headers.get('location')!).pathname).toBe('/candidate/sign-in');
  });

  it.each(['/', '/showcase', '/showcase/portal', '/staff/sign-in', '/candidate/sign-in'])(
    'lets %s through without a session',
    (path) => {
      const response = proxy(request(path));
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('x-middleware-next')).toBe('1');
    },
  );

  it('lets a visitor with a session cookie through (the layouts validate it)', () => {
    const response = proxy(request('/staff', 'solarhr.session_token=abc.def'));
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });

  it('accepts the secure cookie name used in production', () => {
    const response = proxy(request('/staff', '__Secure-solarhr.session_token=abc.def'));
    expect(response.headers.get('location')).toBeNull();
  });

  it('forwards the requested path to the layouts and ignores a client-supplied one', () => {
    const forged = new NextRequest('http://localhost:3000/staff', {
      headers: { cookie: 'solarhr.session_token=abc.def', [PATH_HEADER]: '/forged' },
    });
    const response = proxy(forged);
    expect(response.headers.get(`x-middleware-request-${PATH_HEADER}`)).toBe('/staff');
  });
});
