'use client';

import { RouteError } from '../../components/route-error';

/** A staff page that failed: the app's navigation stays, the problem shows in its place. */
export default function StaffError({ reset }: { error: Error; reset: () => void }) {
  return <RouteError reset={reset} />;
}
