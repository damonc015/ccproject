import type { ComponentProps } from 'react';
import { ToggleGroup as Group } from 'radix-ui';
import { cn } from './cn';

/** shadcn-style Toggle Group over Radix: `type="single"` is a radiogroup with arrow-key navigation. */
export function ToggleGroup({ className, ...props }: ComponentProps<typeof Group.Root>) {
  return <Group.Root className={cn('flex gap-2', className)} {...props} />;
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof Group.Item>) {
  return (
    <Group.Item
      className={cn(
        'grid size-10 cursor-pointer place-items-center rounded-xl border bg-card text-primary outline-none transition-colors',
        'hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
        'data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground',
        className,
      )}
      {...props}
    />
  );
}
