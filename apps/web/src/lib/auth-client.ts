'use client';

import { phoneNumberClient, twoFactorClient } from 'better-auth/client/plugins';
import { createAuthClient } from 'better-auth/react';

/**
 * The browser's Better Auth client, configured for the plugins the server enables (phone-number
 * OTP and TOTP two-factor). Same-origin: it calls /api/auth/*. Import it only from client
 * components; every business rule (rate limits, lockouts, policy) stays on the server.
 *
 * Usage: `const { data, error } = await authClient.signIn.email({ email, password })`, then map
 * `error` with `authErrorKey(error)` from `./auth-errors` and show the translated message.
 */
export const authClient = createAuthClient({
  plugins: [twoFactorClient(), phoneNumberClient()],
});

export type AuthClient = typeof authClient;
