import {
  assertNoSensitiveText,
  renderTemplate,
  resolveText,
  SensitiveContentError,
} from '@solarhr/core';
import { BlockedTextError } from './errors';
import { automationEvents } from './events';
import { fillTemplate, spokenDate, type Definition, type VariableName } from './pure';

/*
 * A rule's words are tried as they will be sent: filled with sample values shaped like the real
 * ones, inside the sentences the product wraps them in, through the guard every notification passes.
 * What would be refused at three in the morning is refused at the keyboard, quoting the sentence.
 */

function samples(definition: Definition): Record<VariableName, string> {
  const days = Number(definition.trigger.days ?? 0);
  // A "waiting" trigger reports how long it has waited, which grows past its threshold into three
  // digits; those are what the guard reads as a figure beside "salary" or "payslip".
  const counted = definition.trigger.key.endsWith('.waiting')
    ? Math.max(days + 30, 365)
    : Math.max(days, 1);
  return {
    personName: 'Asha Sample',
    jobTitle: 'Site Engineer',
    department: 'Projects',
    date: definition.trigger.key === 'person.birthday' ? '30 September' : spokenDate('2027-09-30'),
    days: String(counted),
    documentType: 'Identity proof',
    years: '25',
    reference: 'HD-QRTW-KMPX',
  };
}

function check(text: string): void {
  try {
    assertNoSensitiveText('template', text);
  } catch (error) {
    if (!(error instanceof SensitiveContentError)) throw error;
    throw new BlockedTextError(text.replace(/\s+/g, ' ').slice(0, 160));
  }
}

/** Throws when anything this rule would send or write would be refused. */
export function assertSendable(definition: Definition): void {
  const vars = samples(definition);
  const due = spokenDate('2027-10-31');
  const assigned = automationEvents.taskAssigned;
  for (const action of definition.actions) {
    if (action.kind === 'notify') {
      check(fillTemplate(action.title, vars));
      check(fillTemplate(action.message, vars));
    } else if (action.kind === 'task') {
      const title = fillTemplate(action.title, vars);
      // The same text the run checks, then the notice the assignee is sent about it.
      check([title, ...action.items.map((item) => fillTemplate(item, vars))].join('\n'));
      for (const key of [assigned.titleKey, assigned.bodyKey]) {
        check(renderTemplate(resolveText(key), { title, dueDate: due }));
      }
    }
  }
}
