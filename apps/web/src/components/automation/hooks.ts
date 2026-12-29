'use client';

import { TRPCClientError } from '@trpc/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import type { RouterOutputs } from '../org/hooks';

export type RuleSummary = RouterOutputs['automation']['rules']['list']['rules'][number];
export type RuleDetail = RouterOutputs['automation']['rules']['get'];
export type Version = NonNullable<RuleDetail['active']>;
export type Definition = Version['definition'];
export type Action = Definition['actions'][number];
export type EditorOptions = RouterOutputs['automation']['rules']['options'];
export type Run = RouterOutputs['automation']['rules']['runs'][number];
export type Delivery = RouterOutputs['automation']['webhooks']['deliveries'][number];
export type MyTask = RouterOutputs['automation']['tasks']['mine']['tasks'][number];

/** Message keys cannot hold dots: `person.joined` is `person_joined`. */
export const messageKey = (key: string) => key.replace(/\./g, '_');

/** Server errors are translation keys; anything else gets the general line. */
export function useErrorText() {
  const t = useTranslations('automation.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      // A refusal of the rule's own words quotes the sentence it is about.
      const phrase =
        error instanceof TRPCClientError
          ? (error.data as { phrase?: string } | undefined)?.phrase
          : undefined;
      if (phrase) return t('automation_blockedText', { phrase });
      if (message === 'errors.core.accessDenied') return t('accessDenied');
      const own = message.replace(/^errors\./, '').replace(/\./g, '_');
      if (own !== message && own.length > 0 && t.has(own as never)) return t(own as never);
      return t('generic');
    },
    [t],
  );
}

interface Names {
  staff?: readonly { id: string; name: string }[];
  roles?: readonly { key: string; name: string }[];
  endpoints?: readonly { id: string; name: string }[];
}

/** A rule in words: what sets it off, and each thing it then does. */
export function useRuleWords(names: Names = {}) {
  const t = useTranslations('automation');
  const trigger = useCallback(
    (config: Definition['trigger']): string => {
      const key = messageKey(config.key);
      const c = config as Record<string, unknown>;
      if (config.key === 'schedule') {
        const time = String(c.time);
        if (c.every === 'week') {
          const weekday = t(`weekdays.${String(c.weekday ?? 1)}` as never);
          return t('sentences.scheduleWeek', { weekday, time });
        }
        if (c.every === 'month') {
          return t('sentences.scheduleMonth', { day: Number(c.dayOfMonth ?? 1), time });
        }
        return t('sentences.scheduleDay', { time });
      }
      if (config.key === 'person.date') {
        const offset = Number(c.offsetDays);
        return t('sentences.person_date', {
          days: Math.abs(offset),
          direction: t(offset < 0 ? 'sentences.before' : 'sentences.after'),
          field: t(`dateFields.${String(c.field)}` as never),
        });
      }
      if (!t.has(`sentences.${key}` as never)) return config.key;
      return t(`sentences.${key}` as never, { days: Number(c.days ?? 0) } as never);
    },
    [t],
  );

  const who = useCallback(
    (to: { type: string; userId?: string; roleKey?: string }): string => {
      if (to.type === 'manager') return t('who.manager');
      if (to.type === 'role') {
        const role = names.roles?.find((r) => r.key === to.roleKey);
        return t('who.role', { name: role?.name ?? to.roleKey ?? '' });
      }
      const person = names.staff?.find((u) => u.id === to.userId);
      return person ? t('who.person', { name: person.name }) : t('who.someone');
    },
    [t, names.roles, names.staff],
  );

  const action = useCallback(
    (a: Action): string => {
      if (a.kind === 'notify') {
        return t('actionSentences.notify', { who: who(a.to), title: a.title });
      }
      if (a.kind === 'task') {
        return t('actionSentences.task', {
          who: who(a.to),
          title: a.title,
          days: a.dueInDays,
        });
      }
      if (a.kind === 'set_field') {
        return t('actionSentences.set_field', {
          field: t(`settable.${messageKey(a.field)}` as never),
          value: a.value,
        });
      }
      const endpoint = names.endpoints?.find((e) => e.id === a.endpointId);
      return t('actionSentences.webhook', { address: endpoint?.name ?? '' });
    },
    [t, who, names.endpoints],
  );

  return { trigger, action };
}
