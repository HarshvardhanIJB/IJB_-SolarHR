import { collectErrors, expect, setTheme, test, type Theme } from './fixtures';
import { walkScreens } from './tour';
import { expectScreen } from '../shared/screen';

// Visual baselines of every new screen, light and dark, at 1440 (`auth`) and 360 px (`auth-phone`).
// Run `pnpm test:e2e --project=auth --project=auth-phone --update-snapshots` to refresh.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`visual: every sign-in and account screen (${theme})`, async ({
    page,
    context,
    request,
    baseURL,
  }, testInfo) => {
    test.setTimeout(180_000);
    const errors = collectErrors(page);
    await setTheme(page, theme);
    const phones: Record<string, string> = {
      'auth-light': '9000077711',
      'auth-dark': '9000077712',
      'auth-phone-light': '9000077713',
      'auth-phone-dark': '9000077714',
    };
    // Same-length addresses keep the sessions list laid out identically on every run.
    const addresses: Record<string, { browser: string; phone: string }> = {
      'auth-light': { browser: '10.77.1.1', phone: '10.77.1.2' },
      'auth-dark': { browser: '10.77.2.1', phone: '10.77.2.2' },
      'auth-phone-light': { browser: '10.77.3.1', phone: '10.77.3.2' },
      'auth-phone-dark': { browser: '10.77.4.1', phone: '10.77.4.2' },
    };
    await walkScreens({
      page,
      context,
      request,
      baseURL: baseURL!,
      candidateNational: phones[`${testInfo.project.name}-${theme}`]!,
      addresses: addresses[`${testInfo.project.name}-${theme}`]!,
      onScreen: async (name, options) => {
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect.soft(overflow, `${name}: page must not scroll horizontally`).toBeLessThanOrEqual(0);
        await expectScreen(page, `${name}-${theme}.png`, {
          timeout: 20_000,
          mask: options?.mask ?? [],
          fullPage: false,
          soft: true,
        });
      },
    });
    // Refused sign-ins (wrong password, wrong code) are expected 4xx responses the browser logs.
    const unexpected = errors.filter(
      (message) =>
        !/Failed to load resource: the server responded with a status of 4\d\d/.test(message),
    );
    expect(unexpected, unexpected.join('\n')).toEqual([]);
  });
}
