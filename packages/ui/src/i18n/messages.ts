import en from './en.json';

/** Design-system messages per locale. The app merges these under the `ui` namespace. */
export const uiMessages = { en } as const;
export type UiMessages = typeof en;
