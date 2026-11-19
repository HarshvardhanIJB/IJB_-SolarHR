/**
 * `<pack>:regime` selectors (old Act / new Code), per country and per seeded state.
 *
 * - Code-text packs (wages_definition, bonus, gratuity, wage_payment): the rule sits in the Code
 *   itself, in force everywhere from 21 Nov 2025 → old_act to 20 Nov 2025, new_code after, for the
 *   country and (explicitly) for each seeded state, so one state can be switched alone.
 * - State-governed packs (working_hours, leave_statutory): state S&E Acts continue and state OSH
 *   rules are uneven → old_act for each seeded state (status unclear, default per brief) and for
 *   the country. There is no country old_act version of these packs, so an unseeded state blocks.
 */
import type { Regime, Scope } from '../model';
import { prov, type FieldProvenance } from './provenance';
import {
  BASELINE,
  CODES_IN_FORCE,
  DAY_BEFORE_CODES,
  IN,
  SEEDED_STATES,
  inState,
  seed,
  text,
  type Seeded,
} from './seed';

export const CODE_TEXT_PACKS = ['wages_definition', 'bonus', 'gratuity', 'wage_payment'] as const;
export const STATE_GOVERNED_PACKS = ['working_hours', 'leave_statutory'] as const;
export const REGIME_AWARE_PACKS = [...CODE_TEXT_PACKS, ...STATE_GOVERNED_PACKS] as const;

const selector = (
  pack: string,
  scope: Scope,
  regime: Regime,
  from: string,
  p: FieldProvenance,
  to?: string,
): Seeded =>
  seed({
    packKey: `${pack}:regime`,
    scope,
    effectiveFrom: from,
    ...(to !== undefined ? { effectiveTo: to } : {}),
    changeNote:
      regime === 'new_code'
        ? 'Labour Codes in force from 21 Nov 2025 (S.O. 5319(E)–5322(E)).'
        : 'Pre-Code Act applies.',
    fields: { regime: [text(regime), p] },
  });

const codeSwitch = prov(
  'secondary_only',
  ['codesCommencement'],
  'Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)).',
);
const stateDefault = prov(
  'assumed',
  ['catalogue'],
  'Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear.',
);

export const regimeSelectorVersions: Seeded[] = [
  ...CODE_TEXT_PACKS.flatMap((pack) =>
    [IN, ...SEEDED_STATES.map(inState)].flatMap((scope) => [
      selector(pack, scope, 'old_act', BASELINE, codeSwitch, DAY_BEFORE_CODES),
      selector(pack, scope, 'new_code', CODES_IN_FORCE, codeSwitch),
    ]),
  ),
  ...STATE_GOVERNED_PACKS.flatMap((pack) =>
    [IN, ...SEEDED_STATES.map(inState)].map((scope) =>
      selector(pack, scope, 'old_act', BASELINE, stateDefault),
    ),
  ),
];
