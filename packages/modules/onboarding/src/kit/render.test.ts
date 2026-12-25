import { describe, expect, it } from 'vitest';
import { answerInfo } from './answers';
import { demoKitDefinition, demoKitFile, demoKitForms } from './demo-kit';
import { BLOCK_KINDS, formDefinition, kitDefinition, parsePlaceholder } from './model';
import { emptyKitData, partBlocks, printValue, renderKitHtml, type RenderContext } from './render';
import { formStatusOf, ruleApplicability } from './status';
import { kitProblems } from './validate';

const context = (): RenderContext => ({
  kit: demoKitDefinition,
  branding: { entity: { legalName: 'Invented Solar Ltd', addressLines: ['1 Invented Road'] } },
  fontCss: '',
});

describe('the demo kit', () => {
  it('is a kit the schema accepts, with nothing wrong in it and every kind of block', () => {
    const file = demoKitFile();
    expect(() => kitDefinition.parse(file.kit)).not.toThrow();
    for (const form of file.forms) expect(() => formDefinition.parse(form)).not.toThrow();
    expect(kitProblems(file.kit, file.forms)).toEqual([]);
    const used = new Set(
      [...file.kit.cover.blocks, ...file.forms.flatMap((f) => f.blocks)].map((b) => b.kind),
    );
    expect([...used].sort()).toEqual([...BLOCK_KINDS].sort());
    expect(file.forms).toHaveLength(14);
  });

  it('names what is wrong with a kit', () => {
    const kit = demoKitFile().kit;
    const forms = demoKitFile().forms.slice(0, 2);
    forms[0]!.blocks.push({ kind: 'text', text: 'Hello {{own.nobodyAsked}} and {{broken}}' });
    forms[1]!.code = forms[0]!.code;
    expect(
      kitProblems(kit, forms)
        .map((p) => p.code)
        .sort(),
    ).toEqual(['badBlank', 'duplicateCode', 'unknownAnswer']);
  });
});

describe('printing', () => {
  const data = () => {
    const d = emptyKitData();
    d.values['person.fullName'] = 'Ada <Invented>';
    d.values['identity.pan'] = 'ABCDE1234F';
    d.masked['identity.pan'] = '•••• 234F';
    d.values['person.gender'] = 'female';
    return d;
  };
  const sheet = demoKitForms.find((f) => f.code === 'SUN-F03')!;
  const html = (inFull: boolean) =>
    renderKitHtml(context(), {
      title: 't',
      forms: [
        {
          form: sheet,
          data: data(),
          marks: {},
          ...(inFull ? { inFull: new Set(['identity.pan']) } : {}),
          stamp: 'ABC123',
        },
      ],
    });

  it('prints an identity number in full only where the form says so and the print asks for it', () => {
    expect(html(true)).toContain('ABCDE1234F');
    expect(html(false)).not.toContain('ABCDE1234F');
    expect(html(false)).toContain('•••• 234F');
  });

  it('escapes what people typed and ticks the company’s own box for the stored value', () => {
    expect(html(false)).toContain('Ada &lt;Invented&gt;');
    expect(html(false)).toContain('<span class="box">X</span> Woman');
    expect(html(false)).toContain('<span class="box">&#160;</span> Man');
  });

  it('prints dates, money and yes or no as a form writes them', () => {
    const value = (ref: string, raw: string) =>
      printValue(answerInfo(ref, demoKitDefinition.answers)!, raw);
    expect(value('person.dateOfBirth', '1990-02-03')).toBe('03/02/1990');
    expect(value('own.rentMonthly', '1250000')).toBe('₹12,500.00');
    expect(value('own.needsAccount', 'no')).toBe('No');
    expect(value('own.engagement', 'probation')).toBe('On probation');
  });

  it('reads blanks and alternatives from the company’s wording', () => {
    expect(parsePlaceholder('person.fullName')).toEqual({
      kind: 'blank',
      answer: 'person.fullName',
    });
    expect(parsePlaceholder('choose:person.gender|male=Mr|female=Ms')?.kind).toBe('choose');
    expect(parsePlaceholder('choose:person.gender|male=Mr')).toBeNull();
    expect(parsePlaceholder('not a name')).toBeNull();
  });

  it('gives an office signer only their own questions and signature box', () => {
    const bank = demoKitForms.find((f) => f.code === 'SUN-F04')!;
    const part = partBlocks(bank, 'finance', demoKitDefinition.answers);
    expect(part.map((b) => b.kind)).toEqual(['ticks', 'signatures']);
    expect(JSON.stringify(part)).not.toContain('bank.account');
  });
});

describe('who a form applies to and where it stands', () => {
  const facts = { postingKind: 'site', firstJob: false, esiApplies: false } as const;
  const ctx = {
    facts,
    values: { 'own.employmentCategory': 'engineer' },
  };

  it('holds every rule, and leaves it open while something is unsaid', () => {
    expect(ruleApplicability(undefined, ctx)).toBe('applies');
    expect(ruleApplicability([{ fact: 'postingKind', op: 'eq', value: 'site' }], ctx)).toBe(
      'applies',
    );
    expect(ruleApplicability([{ fact: 'esiApplies', op: 'eq', value: true }], ctx)).toBe('not');
    expect(
      ruleApplicability(
        [{ fact: 'answer', answer: 'own.employmentCategory', op: 'in', value: ['engineer'] }],
        ctx,
      ),
    ).toBe('applies');
    expect(
      ruleApplicability([{ fact: 'answer', answer: 'own.siteName', op: 'in', value: ['x'] }], ctx),
    ).toBe('unknown');
    expect(ruleApplicability([{ fact: 'joinsMidYear', op: 'eq', value: true }], ctx)).toBe(
      'unknown',
    );
  });

  it('says whose turn it is', () => {
    const base = { applies: 'applies' as const, missing: [], verified: false };
    const slots = [
      { party: 'joiner' as const, signed: false },
      { party: 'hr' as const, signed: false },
    ];
    expect(formStatusOf({ ...base, slots })).toBe('to_sign');
    expect(formStatusOf({ ...base, slots, missing: [{ by: 'joiner' }] })).toBe('to_fill');
    expect(formStatusOf({ ...base, slots: [{ party: 'joiner', signed: true }, slots[1]!] })).toBe(
      'waiting',
    );
    expect(formStatusOf({ ...base, slots: [] })).toBe('complete');
    expect(formStatusOf({ ...base, slots, applies: 'not' })).toBe('not_applicable');
    expect(formStatusOf({ ...base, slots, verified: true })).toBe('verified');
  });
});
