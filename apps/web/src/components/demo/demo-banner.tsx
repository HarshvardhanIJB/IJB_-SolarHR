import { getTranslations } from 'next-intl/server';

/**
 * On every screen of a demo deployment (DEMO_MODE=true): this is a demo with invented data. Not
 * rendered at all when demo mode is off.
 */
export async function DemoBanner() {
  // Read straight from the environment (not through getEnv): this renders in the root layout, which
  // also builds without any environment, and getEnv rejects an empty production environment.
  if (process.env['DEMO_MODE'] !== 'true') return null;
  const t = await getTranslations('demo.banner');
  return (
    <div
      role="status"
      data-demo-banner
      className="border-b border-border bg-warning-soft px-4 py-1.5 text-center text-callout text-text"
    >
      <strong className="font-semibold">{t('label')}</strong> {t('text')}
    </div>
  );
}
