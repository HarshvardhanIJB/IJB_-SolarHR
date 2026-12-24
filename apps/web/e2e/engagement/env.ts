import { join } from 'node:path';

/*
 * The recognition, surveys and announcements browser tests. The wide and the phone project each have
 * a department of invented people of their own, so their changes never meet. Saved sessions sit in
 * the organisation tests' git-ignored `.auth` folder.
 */
const auth = (name: string) => join(import.meta.dirname, '..', 'org', '.auth', name);

export const ENGAGE_HR_STATE = auth('engage-hr.json');
export const ENGAGE_IDS_FILE = auth('engage-ids.json');
export const askerState = (lane: Lane) => auth(`engage-asker-${lane}.json`);

export type Lane = 'wide' | 'phone';
export const LANES: readonly Lane[] = ['wide', 'phone'];

export const SUFFIX = 'Demo-Engage';
/** The department, person and seat prefix of a lane. */
export const prefixOf = (lane: Lane) => (lane === 'wide' ? 'WEW' : 'WEP');
export const departmentName = (lane: Lane) => `${prefixOf(lane)} site`;
export const personName = (lane: Lane, n: number) => `${prefixOf(lane)} site person ${n}`;
export const surveyTitle = (lane: Lane) => `Site pulse ${prefixOf(lane)} ${SUFFIX}`;
/** A retry writes its own, so what an earlier attempt left does not answer for it. */
export const announcementTitle = (lane: Lane, attempt: number) =>
  `Gate timings ${prefixOf(lane)} ${attempt} ${SUFFIX}`;
export const THANKS = `Kept the whole crew safe on the roof. ${SUFFIX}`;

export interface LaneIds {
  surveyId: string;
  departmentId: string;
  colleagueId: string;
}
export type Ids = Record<Lane, LaneIds>;
