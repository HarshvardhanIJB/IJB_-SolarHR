import { describe, expect, it } from 'vitest';
import {
  RuleBook,
  RulesError,
  parseBundle,
  parsePack,
  parsePin,
  parseVersion,
  serializeBundle,
  serializePack,
  serializePin,
  serializeVersion,
  stableStringify,
  type RuleVersion,
} from '../index';
import { ALL_PACKS, ALL_VERSIONS, IN, attendanceV3, fundV2 } from '../fixtures/invented';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'no error';
  } catch (error) {
    return error instanceof RulesError ? error.code : 'other';
  }
};

describe('stable JSON format', () => {
  it('round-trips every fixture pack and version exactly', () => {
    for (const pack of ALL_PACKS) {
      const text = serializePack(pack);
      expect(parsePack(text)).toEqual(pack);
      expect(serializePack(parsePack(text))).toBe(text);
    }
    for (const version of ALL_VERSIONS) {
      const text = serializeVersion(version);
      expect(parseVersion(text)).toEqual(version);
      expect(serializeVersion(parseVersion(text))).toBe(text);
    }
  });

  it('round-trips a whole bundle and the result resolves identically', () => {
    const text = serializeBundle(ALL_PACKS, [...ALL_VERSIONS].reverse());
    const bundle = parseBundle(text);
    expect(serializeBundle(bundle.packs, bundle.versions)).toBe(text);
    expect(serializeBundle(ALL_PACKS, ALL_VERSIONS)).toBe(text); // input order does not matter
    const a = RuleBook.create({ packs: ALL_PACKS, versions: ALL_VERSIONS });
    const b = RuleBook.create(bundle);
    for (const pack of a.packs()) {
      for (const date of ['2025-06-01', '2026-03-31', '2026-04-01', '2026-08-01']) {
        const scope = { country: 'IN', state: 'MH', entity: 'E1', grade: 'G1' };
        const r = (book: RuleBook) => {
          try {
            return book.resolve(pack.key, { date, scope }).version;
          } catch (error) {
            return (error as RulesError).code;
          }
        };
        expect(r(b)).toEqual(r(a));
      }
    }
  });

  it('writes sorted keys, string money and percent rates', () => {
    const shuffled = Object.fromEntries(Object.entries(attendanceV3).reverse()) as RuleVersion;
    expect(serializeVersion(shuffled)).toBe(serializeVersion(attendanceV3));
    expect(serializeVersion(fundV2)).toBe(
      [
        '{',
        '  "changeNote": "Invented for tests.",',
        '  "effectiveFrom": "2026-04-01",',
        '  "id": "demo_fund.2026",',
        '  "packKey": "demo_fund",',
        '  "scope": {',
        '    "country": "IN"',
        '  },',
        '  "source": "INVENTED test fixture — not a statutory value",',
        '  "status": "approved",',
        '  "values": {',
        '    "employee_rate": {',
        '      "kind": "rate",',
        '      "percent": "11.5"',
        '    },',
        '    "employer_rate": {',
        '      "kind": "rate",',
        '      "percent": "11.5"',
        '    },',
        '    "wage_ceiling": {',
        '      "kind": "money",',
        '      "paise": "1650000"',
        '    }',
        '  },',
        '  "verified": false',
        '}',
      ].join('\n'),
    );
  });

  it('rejects floats, unknown keys and malformed data', () => {
    const base = JSON.parse(serializeVersion(fundV2)) as Record<string, unknown>;
    const withValue = (value: unknown) =>
      JSON.stringify({ ...base, values: { ...(base.values as object), wage_ceiling: value } });
    expect(codeOf(() => parseVersion(withValue({ kind: 'money', paise: 1650000 })))).toBe(
      'INVALID_VERSION',
    );
    expect(codeOf(() => parseVersion(withValue({ kind: 'money', paise: '16500.50' })))).toBe(
      'INVALID_VERSION',
    );
    expect(
      codeOf(() => parseVersion(withValue({ kind: 'money', paise: '99999999999999999999' }))),
    ).toBe('INVALID_VERSION');
    expect(codeOf(() => parseVersion(withValue({ kind: 'money', paise: '1', extra: 1 })))).toBe(
      'INVALID_VERSION',
    );
    expect(codeOf(() => parseVersion(JSON.stringify({ ...base, unknown: true })))).toBe(
      'INVALID_VERSION',
    );
    expect(
      codeOf(() => parseVersion(JSON.stringify({ ...base, effectiveFrom: '2026-02-30' }))),
    ).toBe('INVALID_VERSION');
    expect(
      codeOf(() => parseVersion(JSON.stringify({ ...base, scope: { ...IN, city: 'x' } }))),
    ).toBe('INVALID_VERSION');
    expect(codeOf(() => parseVersion('{not json'))).toBe('INVALID_VERSION');
    expect(
      codeOf(() =>
        parseVersion(
          JSON.stringify({ ...base, values: { __proto__x: { kind: 'money', paise: '1' } } }),
        ),
      ),
    ).toBe('INVALID_VERSION');
    expect(
      codeOf(() => parseBundle(JSON.stringify({ format: 'other/1', packs: [], versions: [] }))),
    ).toBe('INVALID_VERSION');
    expect(() => stableStringify({ x: 1n })).toThrow(RulesError);
  });

  it('round-trips pins', () => {
    const pin = { versionIds: ['a.1', 'b.2'] };
    expect(parsePin(serializePin(pin))).toEqual(pin);
    expect(codeOf(() => parsePin('{"versionIds":["bad id!"]}'))).toBe('INVALID_VERSION');
  });
});
