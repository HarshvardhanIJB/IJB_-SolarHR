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
  /**
   * `underline` (default) for a page's or record's one tab row. `segmented` for a switch inside the
   * content of a page that already has its tab row; same roles and keys.
   */
  variant?: 'underline' | 'segmented' | undefined;
  'aria-label'?: string;
}

/** Tabs for record sections. The underline glides; panels fade. Arrow keys move between tabs. */
export function Tabs({
  items,
  children,
  className,
  listClassName,
  variant = 'underline',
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
          'scrollbar-none flex overflow-x-auto',
          variant === 'segmented'
            ? 'w-fit max-w-full rounded-card bg-surface-2 p-[2px]'
            : '-mx-1 gap-1 border-b border-border px-1',
          listClassName,
        )}
      >
        <LayoutGroup id={id}>
          {items.map((it) => (
            <TabTrigger
              key={it.value}
              item={it}
              spring={spring}
              controlledValue={current}
              segmented={variant === 'segmented'}
            />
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
  segmented,
}: {
  item: TabItem;
  spring: ReturnType<typeof usePreset>;
  controlledValue: string | undefined;
  segmented: boolean;
}) {
  return (
    <T.Trigger
      value={item.value}
      className={cn(
        'group relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control text-text-2 transition-colors duration-150 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus data-[state=active]:text-text [&_svg]:size-4',
        segmented
          ? 'h-[calc(var(--sh-control-md)-4px)] border border-transparent px-3.5 text-callout font-medium data-[state=active]:border-border-strong data-[state=active]:bg-surface dark:data-[state=active]:bg-surface-3'
          : 'h-[40px] px-2.5 text-body data-[state=active]:font-medium',
      )}
    >
      {item.icon}
      {item.label}
      {item.count !== undefined && <CountBadge count={item.count} />}
      {!segmented && controlledValue === item.value && (
        <m.span
          layoutId="tab-underline"
          transition={spring}
          className="absolute inset-x-2 -bottom-px h-0.5 bg-signal"
        />
      )}
      {!segmented && controlledValue === undefined && (
        <span className="absolute inset-x-2 -bottom-px hidden h-0.5 bg-signal group-data-[state=active]:block" />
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
