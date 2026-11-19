import { expect, expectNoAxeViolations, setTheme, test, type Theme } from './fixtures';
import { walkScreens } from './tour';

// WCAG 2.2 AA sweep (axe) of every new screen, in light and dark, at 1440 and 360 px
// (the `auth` and `auth-phone` projects). One tour per theme and width visits every screen.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`axe AA: every sign-in and account screen (${theme})`, async ({
    page,
    context,
    request,
    baseURL,
  }, testInfo) => {
    test.setTimeout(180_000);
    await setTheme(page, theme);
    const seen: string[] = [];
    // Fixed numbers per theme and width keep re-runs deterministic.
    const phones: Record<string, string> = {
      'auth-light': '9000077701',
      'auth-dark': '9000077702',
      'auth-phone-light': '9000077703',
      'auth-phone-dark': '9000077704',
    };
    await walkScreens({
      page,
      context,
      request,
      baseURL: baseURL!,
      candidateNational: phones[`${testInfo.project.name}-${theme}`]!,
      onScreen: async (name) => {
        seen.push(name);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expectNoAxeViolations(page, `${name} (${theme})`);
      },
    });
    expect(seen.length).toBeGreaterThanOrEqual(15);
  });
}
