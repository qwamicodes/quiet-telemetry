import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * tailwind-merge that knows the soft theme (`src/styles.css`): the type scale
 * (`text-ui`, `text-small`, …) is a font size, not a colour, and the control
 * heights / `radius-row` are theme values, so they merge with their own kind
 * instead of knocking out `text-primary-foreground` and friends.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['display', 'title', 'heading', 'body', 'ui', 'small', 'metric', 'micro'],
      spacing: ['control-xs', 'control-sm', 'chip', 'control', 'control-lg', 'row'],
      radius: ['row', 'card'],
      shadow: ['float', 'focus'],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
