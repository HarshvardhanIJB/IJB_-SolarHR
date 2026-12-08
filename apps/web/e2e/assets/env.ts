import { join } from 'node:path';

const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

/** Saved sessions of this package's own people (written by setup.spec.ts; git-ignored). */
export const AST_HR_STATE = auth('ast-hr.json');
export const AST_APPROVER_STATE = auth('ast-approver.json');
export const AST_HOLDER_STATE = auth('ast-holder.json');
export const AST_ENV_FILE = auth('ast-env.json');

/** Invented people of this package. */
export const AST_PEOPLE = {
  hr: 'Hema Demo-Assets',
  approver: 'Arun Demo-Assets',
  /** The employee the screens show. */
  screens: 'Sia Demo-Assets',
  /** The employee of the story (and the one it ends for). */
  story: 'Aarav Demo-Assets',
  /** The employee of the keyboard check. */
  keyboard: 'Kavya Demo-Assets',
} as const;

export const AST_IMPORT_REF = 'ast-e2e:';
export const AST_SEATS = {
  hr: 'AST-HR',
  approver: 'AST-APR',
  screens: 'AST-ENG1',
  story: 'AST-ENG2',
  keyboard: 'AST-ENG3',
} as const;
export const AST_KIT = 'AST field kit';
/** Tags sort before the demo stock, so a kit picks this package's own equipment. */
export const AST_TAG = 'A0-AST';

export interface AstRunEnv {
  today: string;
  persons: Record<keyof typeof AST_SEATS, string>;
  /** Records the screens open. */
  screens: {
    assetId: string;
    changeId: string;
    moveId: string;
  };
}
