'use client';

import { WelcomePage } from './welcome-page';

/** The staff-side welcome page: shown for the first days after joining (a setting). */
export function StaffWelcome() {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <WelcomePage side="staff" />
    </div>
  );
}
