import { notFound } from 'next/navigation';
import { StressChart } from '../../../../../../components/org-chart/stress-chart';

/** Generated organisation for measuring chart interaction (development and tests only). */
export default function Page() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <StressChart />;
}
