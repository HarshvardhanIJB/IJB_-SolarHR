/** Coarse browser / operating-system names from a user-agent string, for the session list. */
export type BrowserName = 'chrome' | 'safari' | 'firefox' | 'edge' | 'unknown';
export type OsName = 'mac' | 'windows' | 'linux' | 'android' | 'ios' | 'unknown';

export function parseUserAgent(userAgent: string | null | undefined): {
  browser: BrowserName;
  os: OsName;
} {
  const ua = userAgent ?? '';
  const browser: BrowserName = /Edg(e|A|iOS)?\//.test(ua)
    ? 'edge'
    : /Firefox\/|FxiOS\//.test(ua)
      ? 'firefox'
      : /Chrome\/|CriOS\//.test(ua)
        ? 'chrome'
        : /Safari\//.test(ua)
          ? 'safari'
          : 'unknown';
  const os: OsName = /iPhone|iPad|iPod/.test(ua)
    ? 'ios'
    : /Android/.test(ua)
      ? 'android'
      : /Windows/.test(ua)
        ? 'windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'mac'
          : /Linux|X11/.test(ua)
            ? 'linux'
            : 'unknown';
  return { browser, os };
}
