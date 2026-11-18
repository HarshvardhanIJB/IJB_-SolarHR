import { HealthStatus } from '../components/health-status';

export default function HomePage() {
  return (
    <main className="p-8">
      <h1 className="text-2xl font-semibold">SolarHR</h1>
      <HealthStatus />
    </main>
  );
}
