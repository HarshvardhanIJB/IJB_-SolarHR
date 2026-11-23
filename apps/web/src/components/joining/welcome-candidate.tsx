'use client';

import { WelcomePage } from './welcome-page';

/** The candidate-side welcome page: from the moment the joining exists until the joiner is an employee. */
export function CandidateWelcome() {
  return <WelcomePage side="candidate" />;
}
