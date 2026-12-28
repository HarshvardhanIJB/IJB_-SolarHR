import { z } from 'zod';
import { raiseCasePriority } from '@solarhr/module-helpdesk';
import { fillArrangement, type ArrangementField } from '@solarhr/module-joining';
import { defineAutomationField } from './catalogue';

/*
 * The only fields a rule may set, each declared with the module's own write. None touches pay, bank,
 * a status, a class, an approval or a permission, and none replaces something a person typed: a
 * priority only goes up, a joining arrangement is only filled while it is blank.
 */

defineAutomationField({
  key: 'help.case.priority',
  record: 'helpdesk.case',
  permission: 'helpdesk.case.work',
  input: z.enum(['high', 'urgent']),
  options: ['high', 'urgent'],
  async apply(s, recordId, value, rule) {
    const result = await raiseCasePriority(s, recordId, value as 'high' | 'urgent', rule);
    return result === 'raised' ? 'done' : result === 'already' ? 'already' : 'gone';
  },
});

const arrangement = (
  key: string,
  field: ArrangementField,
  input: z.ZodType<string>,
  format: 'text' | 'time',
) =>
  defineAutomationField({
    key,
    record: 'joining.record',
    permission: 'joining.record.manage',
    input,
    format,
    async apply(s, recordId, value, rule) {
      const result = await fillArrangement(s, recordId, field, value, rule);
      return result === 'filled' ? 'done' : 'already';
    },
  });

arrangement('joiner.report_place', 'reportPlace', z.string().trim().min(2).max(200), 'text');
arrangement(
  'joiner.report_time',
  'reportTime',
  z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  'time',
);
arrangement('joiner.contact_name', 'contactName', z.string().trim().min(2).max(120), 'text');
