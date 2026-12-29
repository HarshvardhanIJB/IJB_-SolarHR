/**
 * @solarhr/ui — the SolarHR design system. Feature code builds screens only from these exports.
 * Styles: `@import '@solarhr/ui/styles.css'` once in the app stylesheet.
 */
export const packageName = '@solarhr/ui' as const;

// Foundations
export { cn } from './lib/cn';
export * from './lib/format';
export * from './lib/dates';
export { useMediaQuery, useIsPhone } from './lib/use-media-query';
export { useHotkey, matchesHotkey, formatHotkey } from './lib/use-hotkey';
export { useControllableState } from './lib/use-controllable';
export { browserThemeColor } from './theme/meta';
export { themeScript, THEME_STORAGE_KEY, DENSITY_STORAGE_KEY } from './theme/theme-script';
export {
  ThemeProvider,
  useTheme,
  useThemeOptional,
  type ThemePreference,
  type ResolvedTheme,
  type Density,
} from './theme/theme-provider';

// Motion
export * from './motion/presets';
export { MotionProvider, usePreset, useReducedMotionPref } from './motion/provider';
/** The only motion components feature code uses: `m.div` etc. (lazy features), plus presence. */
export { m, AnimatePresence, LayoutGroup, useMotionValue, useTransform } from 'motion/react';
export * from './motion/primitives';

// Components
export * from './components/button';
export * from './components/kbd';
export * from './components/tooltip';
export * from './components/popover';
export * from './components/menu';
export * from './components/dialog';
export * from './components/confirm-dialog';
export * from './components/unsaved-changes';
export { requestLeave } from './lib/unsaved-changes';
export * from './components/sheet';
export * from './components/field';
export * from './components/input';
export * from './components/selection';
export * from './components/select';
export * from './components/combobox';
export * from './components/segmented-control';
export * from './components/money';
export * from './components/money-input';
export * from './components/date-picker';
export * from './components/month-picker';
export { PickerToday, usePickerToday } from './lib/today';
export * from './components/badge';
export * from './components/chip';
export * from './components/avatar';
export * from './components/banner';
export * from './components/tabs';
export * from './components/progress';
export * from './components/skeleton';
export * from './components/card';
export * from './components/stat-tile';
export * from './components/timeline';
export * from './components/stepper';
export * from './components/empty-state';
export * from './components/toast';
export * from './components/swipe-row';
export * from './components/table';
export * from './components/data-table';
export * from './components/kanban';
export * from './components/org-chart-node';
export * from './components/calendar';
export * from './components/sparkline';
export * from './components/command-palette';
export * from './components/file-uploader';
export * from './components/signed-document-card';
export * from './components/document-viewer';
export * from './components/pdf-frame';

// Shell
export * from './shell/logo';
export * from './shell/shell-context';
export * from './shell/app-shell';
export * from './shell/portal-shell';

// Page patterns
export * from './patterns/page';
export * from './patterns/layouts';
export * from './patterns/canvas';
export * from './patterns/calendar-page';
export { uiMessages, type UiMessages } from './i18n/messages';
