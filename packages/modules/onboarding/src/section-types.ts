import type { CaseAccess } from './context';

/** What one section of data can do. The dispatcher in `sections.ts` holds one per section key. */
export interface SectionModule {
  /** The section as the screen shows it (values the person typed; numbers by their last four). */
  read(access: CaseAccess): Promise<unknown>;
  /** Writes what the person typed, through the people module's services. Marks the item in progress. */
  save(access: CaseAccess, input: unknown): Promise<void>;
  /**
   * What is missing before the item can be sent (translation keys under `onboarding.problems`).
   * An empty list means it can be submitted.
   */
  problems(access: CaseAccess): Promise<string[]>;
  /** Work done in the transaction that submits the item (apply sealed drafts, make a form). */
  onSubmit?(access: CaseAccess): Promise<void>;
}
