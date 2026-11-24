import { browserThemeColor, themeScript } from '@solarhr/ui';
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { DemoBanner } from '../components/demo/demo-banner';
import { Providers } from '../components/providers';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('app');
  return {
    title: { default: t('name'), template: `%s · ${t('name')}` },
    description: t('tagline'),
    // Installable: the manifest comes from app/manifest.ts; these are the iPhone's own hints.
    icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
    appleWebApp: { capable: true, title: t('name'), statusBarStyle: 'default' },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: browserThemeColor.light },
    { media: '(prefers-color-scheme: dark)', color: browserThemeColor.dark },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // A demo build (DEMO_MODE=true when the image is built, as the Dockerfile arranges) renders every
  // page per request, so the demo banner is on all of them, including pages that would otherwise be
  // prerendered. A normal build does not take this line and keeps its static pages.
  if (process.env['DEMO_MODE'] === 'true') await connection();
  const locale = await getLocale();
  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        {/* Applies the stored or system theme before first paint: no flash. */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body>
        <NextIntlClientProvider>
          <DemoBanner />
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
