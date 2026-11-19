import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

// Teach tailwind-merge the custom type scale and radii so `cn('text-body', 'text-caption')` resolves.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: ['display', 'title-1', 'title-2', 'headline', 'body', 'callout', 'caption', 'hero'],
        },
      ],
      rounded: [{ rounded: ['xs', 'control', 'card', 'sheet', 'hero', 'full'] }],
      shadow: [{ shadow: ['card', 'popover', 'modal', 'lift', 'none'] }],
    },
  },
});

/** Merge class names, resolving Tailwind conflicts (later wins). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
