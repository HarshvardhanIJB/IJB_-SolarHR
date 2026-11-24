import { browserThemeColor } from '@solarhr/ui';
import type { MetadataRoute } from 'next';
import { getTranslations } from 'next-intl/server';

/**
 * The web app manifest: makes the site installable (added to a phone's home screen, opened without
 * browser chrome). Start at "/", which sends a signed-in person to their own home. The colours are
 * the browser colours the design system already defines for each theme.
 */
export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const t = await getTranslations('app');
  return {
    id: '/',
    name: t('name'),
    short_name: t('name'),
    description: t('tagline'),
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: browserThemeColor.light,
    theme_color: browserThemeColor.light,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/icons/icon-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };
}
