'use client';

import { LayoutGroup, m } from 'motion/react';
import { Tabs as T } from 'radix-ui';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { CountBadge } from './badge';

export interface TabItem {
  value: string;
  label: ReactNode;
  count?: number;
  icon?: ReactNode;
}

export interface TabsProps extends Omit<ComponentProps<typeof T.Root>, 'children'> {
  items: TabItem[];
  children: ReactNode;
  listClassName?: string;
  'aria-label'?: string;
}

/** Underline tabs for record sections. The indicator glides; panels fade. Arrow keys move between tabs. */
export function Tabs({
  items,
  children,
  className,
  listClassName,
  value,
  defaultValue,
  onValueChange,
  'aria-label': ariaLabel,
  ...rest
}: TabsProps) {
  const id = useId();
  const spring = usePreset('snappy');
  const current = value ?? defaultValue;
  return (
    <T.Root
      className={cn('flex min-w-0 max-w-full flex-col', className)}
      {...(value !== undefined ? { value } : {})}
      {...(defaultValue !== undefined ? { defaultValue } : {})}
      {...(onValueChange ? { onValueChange } : {})}
      {...rest}
    >
      <T.List
        aria-label={ariaLabel}
        className={cn(
          'scrollbar-none -mx-1 flex gap-1 overflow-x-auto border-b border-border px-1',
          listClassName,
        )}
      >
        <LayoutGroup id={id}>
          {items.map((it) => (
            <TabTrigger key={it.value} item={it} spring={spring} controlledValue={current} />
          ))}
        </LayoutGroup>
      </T.List>
      {children}
    </T.Root>
  );
}

function TabTrigger({
  item,
  spring,
  controlledValue,
}: {
  item: TabItem;
  spring: ReturnType<typeof usePreset>;
  controlledValue: string | undefined;
}) {
  return (
    <T.Trigger
      value={item.value}
      className="group relative inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 text-body text-text-2 outline-none transition-colors duration-150 hover:text-text focus-visible:rounded-control focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent data-[state=active]:font-medium data-[state=active]:text-text [&_svg]:size-4"
    >
      {item.icon}
      {item.label}
      {item.count !== undefined && <CountBadge count={item.count} />}
      {controlledValue === item.value && (
        <m.span
          layoutId="tab-underline"
          transition={spring}
          className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-text"
        />
      )}
      {controlledValue === undefined && (
        <span className="absolute inset-x-2 -bottom-px hidden h-0.5 rounded-full bg-text group-data-[state=active]:block" />
      )}
    </T.Trigger>
  );
}

export function TabPanel({ className, ...rest }: ComponentProps<typeof T.Content>) {
  return (
    <T.Content
      className={cn(
        'pt-5 outline-none data-[state=active]:animate-[sh-fade-in_200ms_ease-out]',
        className,
      )}
      {...rest}
    />
  );
}
