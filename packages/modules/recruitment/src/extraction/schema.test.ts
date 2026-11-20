import { describe, expect, it } from 'vitest';
import { sampleExtraction } from './fake';
import { extractionJsonSchema, parseExtraction, parseFieldValue } from './schema';

describe('parseExtraction', () => {
  it('accepts a well-formed answer, as an object or as JSON text', () => {
    const fromObject = parseExtraction(sampleExtraction);
    expect(Object.keys(fromObject.fields).sort()).toEqual(Object.keys(sampleExtraction).sort());
    expect(fromObject.dropped).toEqual([]);
    expect(parseExtraction(JSON.stringify(sampleExtraction)).fields.totalYears?.value).toBe(8.5);
  });

  it('drops fields it does not know, with their keys named', () => {
    const result = parseExtraction({
      ...sampleExtraction,
      aadhaar: { value: '999900000012', confidence: 1, snippet: '' },
      religion: 'x',
    });
    expect(result.dropped.sort()).toEqual(['aadhaar', 'religion']);
    expect(JSON.stringify(result)).not.toContain('999900000012');
  });

  it('drops forbidden keys nested inside a field and values that look like identity numbers', () => {
    const result = parseExtraction({
      skills: { value: ['AutoCAD', 'ABCDE1234F'], confidence: 0.9, snippet: 's' },
      experience: {
        value: [
          {
            employer: 'Demo Co',
            title: 'Engineer',
            from: '2020',
            to: null,
            dateOfBirth: '1990-01-01',
            bankAccount: '123456789012',
          },
        ],
        confidence: 0.9,
        snippet: 'x',
      },
    });
    expect(result.fields.skills).toBeUndefined();
    expect(result.dropped).toContain('skills');
    expect(JSON.stringify(result.fields.experience)).not.toMatch(
      /1990|123456789012|dateOfBirth|bank/i,
    );
  });

  it('blanks a snippet that quotes date of birth, religion or marital status', () => {
    const result = parseExtraction({
      location: { value: 'Pune', confidence: 0.7, snippet: 'Date of Birth: 12 March 1990, Pune' },
    });
    expect(result.fields.location?.snippet).toBe('');
    expect(result.fields.location?.value).toBe('Pune');
  });

  it('caps lengths and sizes, and drops a malformed field without losing the others', () => {
    const result = parseExtraction({
      skills: {
        value: Array.from({ length: 80 }, (_, i) => `s${i}`),
        confidence: 0.5,
        snippet: 'x',
      },
      totalYears: { value: 'many', confidence: 0.5, snippet: 'x' },
      location: { value: 'Pune', confidence: 7, snippet: 'y'.repeat(900) },
    });
    expect(result.dropped.sort()).toEqual(['skills', 'totalYears']);
    expect(result.fields.location?.confidence).toBe(0);
    expect(result.fields.location?.snippet.length).toBeLessThanOrEqual(300);
  });

  it('returns an empty result for unusable answers and never throws', () => {
    for (const raw of ['not json', null, 42, [], '[]']) {
      expect(parseExtraction(raw).fields).toEqual({});
    }
  });

  it('treats text in the resume as plain text (markup is kept as characters, not interpreted)', () => {
    const result = parseExtraction({
      location: { value: '<script>alert(1)</script>', confidence: 0.5, snippet: '' },
    });
    expect(result.fields.location?.value).toBe('<script>alert(1)</script>');
  });
});

describe('parseFieldValue and the JSON schema', () => {
  it('validates what a person edits', () => {
    expect(parseFieldValue('totalYears', 9)).toEqual({ ok: true, value: 9 });
    expect(parseFieldValue('totalYears', -1)).toEqual({ ok: false });
    expect(parseFieldValue('skills', ['PAN 99999 AAAAA1234A'])).toEqual({ ok: false });
  });
  it('describes every field', () => {
    expect(Object.keys(extractionJsonSchema.properties).sort()).toEqual(
      Object.keys(sampleExtraction).sort(),
    );
  });
});
