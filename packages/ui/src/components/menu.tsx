'use client';

import { Check, ChevronRight } from 'lucide-react';
import { DropdownMenu as M } from 'radix-ui';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Kbd } from './kbd';

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;
export const MenuGroup = M.Group;
export const MenuSub = M.Sub;
export const MenuRadioGroup = M.RadioGroup;

const panel =
  'sh-pop z-50 min-w-48 overflow-hidden rounded-card border border-border bg-surface p-1 text-text shadow-popover outline-none';

export function MenuContent({
  className,
  align = 'end',
  sideOffset = 6,
  ...rest
}: ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(panel, 'origin-(--radix-dropdown-menu-content-transform-origin)', className)}
        {...rest}
      />
    </M.Portal>
  );
}

const item =
  'relative flex min-h-(--sh-control-sm) cursor-default select-none items-center gap-2 rounded-control px-2 text-body outline-none ' +
  'data-highlighted:bg-primary-fill data-highlighted:text-on-primary data-disabled:opacity-40 [&_svg]:size-4 [&_svg]:shrink-0';

/** The shortcut hint at full strength: `text-text` on the key's own `surface-2` is 15:1 light, 13:1 dark. */
export const MENU_SHORTCUT_CLASS = '[&>span]:text-text';

export interface MenuItemProps extends ComponentProps<typeof M.Item> {
  icon?: ReactNode;
  shortcut?: string;
  destructive?: boolean;
}

export function MenuItem({
  className,
  icon,
  shortcut,
  destructive,
  children,
  ...rest
}: MenuItemProps) {
  return (
    <M.Item
      className={cn(
        item,
        destructive &&
          'text-negative-ink data-highlighted:bg-negative-fill data-highlighted:text-on-negative',
        className,
      )}
      {...rest}
    >
      {icon}
      <span className="flex-1 truncate">{children}</span>
      {shortcut && <Kbd combo={shortcut} className={MENU_SHORTCUT_CLASS} />}
    </M.Item>
  );
}

export function MenuCheckboxItem({
  className,
  children,
  ...rest
}: ComponentProps<typeof M.CheckboxItem>) {
  return (
    <M.CheckboxItem className={cn(item, 'pl-8', className)} {...rest}>
      <M.ItemIndicator className="absolute left-2 inline-flex">
        <Check aria-hidden="true" strokeWidth={2} />
      </M.ItemIndicator>
      {children}
    </M.CheckboxItem>
  );
}

export function MenuRadioItem({
  className,
  children,
  ...rest
}: ComponentProps<typeof M.RadioItem>) {
  return (
    <M.RadioItem className={cn(item, 'pl-8', className)} {...rest}>
      <M.ItemIndicator className="absolute left-2 inline-flex">
        <span className="size-1.5 rounded-full bg-current" />
      </M.ItemIndicator>
      {children}
    </M.RadioItem>
  );
}

export function MenuLabel({ className, ...rest }: ComponentProps<typeof M.Label>) {
  return <M.Label className={cn('px-2 pb-1 pt-2 text-caption text-text-2', className)} {...rest} />;
}

export function MenuSeparator({ className, ...rest }: ComponentProps<typeof M.Separator>) {
  return <M.Separator className={cn('mx-2 my-1 h-px bg-border', className)} {...rest} />;
}

export function MenuSubTrigger({
  className,
  children,
  ...rest
}: ComponentProps<typeof M.SubTrigger>) {
  return (
    <M.SubTrigger className={cn(item, 'data-[state=open]:bg-hover', className)} {...rest}>
      <span className="flex-1">{children}</span>
      <ChevronRight aria-hidden="true" />
    </M.SubTrigger>
  );
}

export function MenuSubContent({ className, ...rest }: ComponentProps<typeof M.SubContent>) {
  return (
    <M.Portal>
      <M.SubContent sideOffset={4} className={cn(panel, className)} {...rest} />
    </M.Portal>
  );
}
