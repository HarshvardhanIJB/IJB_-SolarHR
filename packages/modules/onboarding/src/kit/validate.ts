import {
  ROW_SOURCES,
  answerInfo,
  copiesBuiltin,
  isPrintableInFull,
  ownKey,
  sealedAs,
  sealedColumnRef,
} from './answers';
import {
  placeholdersOf,
  signatureSlots,
  type Block,
  type FormDefinition,
  type KitDefinition,
} from './model';

/*
 * What is wrong with a kit before it is saved or imported: a form naming an answer nobody defined,
 * a column its list does not have, two signature boxes with one name. Pure, so the designer shows
 * the same problems the server refuses with.
 */

export interface KitProblem {
  /** The form's code; empty for the kit itself or its cover. */
  form: string;
  /** Translation key under `onboarding.kit.problems`. */
  code: string;
  value: string;
}

function blockProblems(
  block: Block,
  kit: KitDefinition,
  form: string,
  cover: boolean,
): KitProblem[] {
  const out: KitProblem[] = [];
  const problem = (code: string, value: string) => out.push({ form, code, value });
  /** A value that may be marked to print in full: a sealed built-in, or a sealed company answer. */
  const sealable = (name: string) => {
    const own = ownKey(name);
    if (own === null) return isPrintableInFull(name);
    const def = kit.answers.find((a) => a.key === own);
    return Boolean(def && sealedAs(def));
  };
  const ref = (name: string) => {
    if (!answerInfo(name, kit.answers)) problem('unknownAnswer', name);
  };
  const wording = (text: string) => {
    for (const { raw, parsed } of placeholdersOf(text)) {
      if (!parsed) problem('badBlank', raw);
      else ref(parsed.answer);
    }
  };
  switch (block.kind) {
    case 'text':
      wording(block.text);
      break;
    case 'fields':
      block.fields.forEach((f) => {
        ref(f.answer);
        if (f.full && !sealable(f.answer)) problem('fullNotSealed', f.answer);
      });
      break;
    case 'ticks':
      ref(block.answer);
      if (block.other?.answer) ref(block.other.answer);
      break;
    case 'table': {
      const source = block.source ? ROW_SOURCES[block.source] : undefined;
      if (block.source && !source) problem('unknownList', block.source);
      for (const column of block.columns) {
        if (column.answer) ref(column.answer);
        const sealed = column.full ? sealedColumnRef(block.source, column) : null;
        if (column.full && !(sealed && (sealed === 'tax.heads' || sealable(sealed))))
          problem('fullNotSealed', column.answer ?? column.field ?? column.label);
        if (column.field && !source?.fields.includes(column.field))
          problem('unknownColumn', column.field);
      }
      for (const row of block.rows ?? []) {
        if (row.match && !source?.fields.includes(row.match.field))
          problem('unknownColumn', row.match.field);
      }
      const keys = (block.rows ?? []).map((r) => r.key);
      if (new Set(keys).size !== keys.length) problem('duplicateRow', keys.join(', '));
      break;
    }
    case 'strike':
      for (const line of block.lines) {
        wording(line.text);
        if (line.answer) ref(line.answer);
      }
      break;
    case 'signatures':
      for (const slot of block.slots) {
        if (slot.statement) wording(slot.statement);
        // The joiner and their witnesses have no screen once they have left.
        if (slot.atExit && (slot.party === 'joiner' || slot.party === 'witness'))
          problem('exitSlotParty', slot.id);
      }
      break;
    case 'index':
      if (!cover) problem('indexOnCover', '');
      break;
    case 'checklist': {
      const keys = block.rows.map((r) => r.key);
      if (new Set(keys).size !== keys.length) problem('duplicateRow', keys.join(', '));
      for (const row of block.rows) {
        for (const rule of row.appliesWhen ?? []) {
          if (rule.fact === 'answer') ref(rule.answer);
        }
      }
      break;
    }
    default:
      break;
  }
  return out;
}

export function kitProblems(kit: KitDefinition, forms: readonly FormDefinition[]): KitProblem[] {
  const out: KitProblem[] = [];
  const keys = kit.answers.map((a) => a.key);
  for (const key of new Set(keys.filter((k, i) => keys.indexOf(k) !== i)))
    out.push({ form: '', code: 'duplicateAnswer', value: key });
  for (const answer of kit.answers) {
    // The record already holds it, or asks for it in the standard steps: one answer, one place.
    if (copiesBuiltin(answer.key)) out.push({ form: '', code: 'copiesBuiltin', value: answer.key });
    // Only a written value can be sealed, and only money as an amount.
    if (
      answer.secret &&
      answer.secret !== 'none' &&
      (!['text', 'multiline', 'number', 'money'].includes(answer.type) ||
        (answer.secret === 'amount') !== (answer.type === 'money'))
    )
      out.push({ form: '', code: 'secretType', value: answer.key });
    if (answer.type === 'choice' && !(answer.options && answer.options.length > 0))
      out.push({ form: '', code: 'choiceNeedsOptions', value: answer.key });
  }
  for (const block of kit.cover.blocks) {
    out.push(...blockProblems(block, kit, '', true));
    if (block.kind === 'signatures') out.push({ form: '', code: 'coverSignature', value: '' });
  }
  const codes = forms.map((f) => f.code.toLowerCase());
  for (const code of new Set(codes.filter((c, i) => codes.indexOf(c) !== i)))
    out.push({ form: code, code: 'duplicateCode', value: code });
  const standsFor = forms.flatMap((f) => (f.standsFor ? [f.standsFor] : []));
  for (const kind of new Set(standsFor.filter((k, i) => standsFor.indexOf(k) !== i)))
    out.push({ form: '', code: 'duplicateStatutory', value: kind });
  for (const form of forms) {
    for (const block of form.blocks) out.push(...blockProblems(block, kit, form.code, false));
    // Signing it is what sends the declaration it stands for, so the joiner must have a box.
    if (form.standsFor && !signatureSlots(form).some((s) => s.party === 'joiner'))
      out.push({ form: form.code, code: 'standsForNeedsJoiner', value: form.standsFor });
    const slots = signatureSlots(form).map((s) => s.id);
    for (const id of new Set(slots.filter((s, i) => slots.indexOf(s) !== i)))
      out.push({ form: form.code, code: 'duplicateSlot', value: id });
    for (const rule of form.appliesWhen ?? []) {
      if (rule.fact === 'answer' && ownKey(rule.answer) !== null) {
        if (!answerInfo(rule.answer, kit.answers))
          out.push({ form: form.code, code: 'unknownAnswer', value: rule.answer });
      }
    }
  }
  return out;
}
