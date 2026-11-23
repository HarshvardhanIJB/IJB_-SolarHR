import { describe, expect, it } from 'vitest';
import { appCorsRule, CORS_RULE_ID, mergeCorsRules, originOf } from './cors';

const ORIGIN = 'https://web-production-1234.up.railway.app';

describe('bucket upload rule', () => {
  it('takes the origin from APP_URL, without a path, and refuses anything that is not http(s)', () => {
    expect(originOf('https://web-production-1234.up.railway.app/staff?x=1')).toBe(ORIGIN);
    expect(originOf('http://localhost:3600')).toBe('http://localhost:3600');
    expect(originOf('ftp://example.test')).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });

  it('adds the rule to a bucket without rules, and changes nothing the second time', () => {
    const first = mergeCorsRules([], ORIGIN);
    expect(first.changed).toBe(true);
    expect(first.rules).toEqual([appCorsRule(ORIGIN)]);
    const second = mergeCorsRules(first.rules, ORIGIN);
    expect(second.changed).toBe(false);
  });

  it('keeps the bucket’s other rules and replaces only its own when the address changes', () => {
    const other = { ID: 'other', AllowedOrigins: ['https://x.test'], AllowedMethods: ['GET'] };
    const old = mergeCorsRules([other], 'https://old.example').rules;
    const next = mergeCorsRules(old, ORIGIN);
    expect(next.changed).toBe(true);
    expect(next.rules.find((r) => r.ID === 'other')).toEqual(other);
    expect(next.rules.filter((r) => r.ID === CORS_RULE_ID)).toEqual([appCorsRule(ORIGIN)]);
    expect(next.rules).toHaveLength(2);
  });

  it('allows what a browser upload needs: PUT and GET from the site, ETag exposed', () => {
    const rule = appCorsRule(ORIGIN);
    expect(rule.AllowedMethods).toEqual(expect.arrayContaining(['PUT', 'GET']));
    expect(rule.AllowedOrigins).toEqual([ORIGIN]);
    expect(rule.ExposeHeaders).toContain('ETag');
  });
});
