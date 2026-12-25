import type { AnswerType, Party } from './model';
import type { KitFormStatus } from './status';
import type { Missing, SlotState } from './load';
import type { Applicability } from '../applicability';

/*
 * What the screens get. No identity number, account or amount is ever in a view: a question shows
 * the company's own answer as the person who gives it typed it, and nothing else of the record.
 */

export interface KitQuestion {
  ref: string;
  label: string;
  type: AnswerType;
  options: { value: string; label: string }[];
  required: boolean;
  hint: string | null;
  value: string | null;
  /** For a question asked once per row of a list. */
  rows: { key: string; label: string; value: string | null }[] | null;
}

export interface KitSlotView {
  id: string;
  party: Party;
  title: string;
  how: 'online' | 'paper' | 'either';
  state: SlotState;
  /** Who signed and when, kept while a changed answer leaves the signature not counting. */
  signedBy: string | null;
  signedOn: string | null;
  /** What changed since the page was made, in words. */
  changed: string[];
  /** A box signed on leaving: HR may file a scan of it on its own. */
  returnLine: boolean;
  /** The page waiting for this viewer's signature. */
  renderId: string | null;
}

export interface KitChecklistRowView {
  key: string;
  description: string;
  requirement: string;
  applies: boolean;
  submitted: boolean;
  verified: boolean;
  remarks: string | null;
  /** A line with no uploaded document: HR ticks it here. */
  manual: boolean;
}

export interface KitFormView {
  code: string;
  title: string;
  revision: string | null;
  applicability: string;
  applies: Applicability;
  status: KitFormStatus;
  missing: Missing[];
  slots: KitSlotView[];
  checklist: KitChecklistRowView[];
  verified: boolean;
  /** Printed on each page made now: HR compares it with a scanned page. */
  fingerprint: string;
  /** HR's view only: what a tick made now would be bound to, sent back with the tick. */
  seal: string;
  /** A signed copy exists that carries values this viewer may not see: it is not theirs to open. */
  copyClosed: boolean;
  /** Witness box → the colleague asked (HR's view only). */
  witnesses: Record<string, string>;
  hasScan: boolean;
}

export interface KitFileView {
  renderId: string;
  formCode: string | null;
  purpose: 'print' | 'sign' | 'paper';
  state: 'queued' | 'rendering' | 'ready' | 'failed';
  createdAt: string;
}

export interface KitView {
  configured: true;
  caseId: string;
  joinerName: string;
  joiningDate: string;
  forms: KitFormView[];
  /** The company's questions this viewer answers. */
  questions: KitQuestion[];
  /** Prints this viewer asked for, newest first. */
  prints: KitFileView[];
  progress: { done: number; total: number };
  /**
   * HR's view only: forms whose newest print for this joiner ran past the pages they state (the
   * cover sheet's code is '').
   */
  overruns: { code: string; pages: number; stated: number }[];
}

export type KitViewOrNone = KitView | { configured: false };

export interface KitPartSummary {
  caseId: string;
  joinerName: string;
  joiningDate: string;
  code: string;
  title: string;
  party: Party;
  waiting: boolean;
}

export interface KitPartView {
  caseId: string;
  joinerName: string;
  code: string;
  title: string;
  party: Party;
  questions: KitQuestion[];
  slots: KitSlotView[];
  /** The part exactly as it will be signed, for a sandboxed frame. */
  html: string;
}
