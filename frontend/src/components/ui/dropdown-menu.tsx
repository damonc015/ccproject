import type { ComponentProps, ReactNode } from 'react';
import { DropdownMenu as Menu } from 'radix-ui';
import { buttonClass } from './button';
import { cn } from './cn';

/**
 * Top-bar menu. Non-modal, so a click on another menu or button closes this one and still
 * reaches its target. Escape closes and returns focus to the trigger.
 */
export function DropdownMenu({ label, trigger, children, onOpenChange }: { label: string; trigger?: ReactNode; children: ReactNode; onOpenChange?: (open: boolean) => void }) {
  return (
    <Menu.Root modal={false} onOpenChange={onOpenChange}>
      {/* With a custom trigger (icon, avatar) the label becomes its accessible name. */}
      <Menu.Trigger className={trigger ? 'cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring' : buttonClass('outline', 'sm')} aria-label={trigger ? label : undefined} title={trigger ? label : undefined}>
        {trigger ?? label}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          sideOffset={6}
          className="z-50 min-w-[210px] rounded-lg border border-border bg-card p-1 text-foreground shadow-lg"
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** keepOpen: the menu stays open after choosing this item (for repeatable actions like font size). */
export function DropdownMenuItem({ keepOpen, className, onSelect, ...props }: ComponentProps<typeof Menu.Item> & { keepOpen?: boolean }) {
  return (
    <Menu.Item
      onSelect={(e) => {
        if (keepOpen) e.preventDefault();
        onSelect?.(e);
      }}
      className={cn(
        'flex cursor-pointer select-none items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    />
  );
}

/** Non-interactive heading inside a menu (e.g. the signed-in account). */
export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof Menu.Label>) {
  return <Menu.Label className={cn('px-2.5 py-1.5 text-sm', className)} {...props} />;
}

export function DropdownMenuSeparator() {
  return <Menu.Separator className="-mx-1 my-1 h-px bg-border" />;
}

/** On/off menu item drawn as a switch; stays open so it can be flipped again. Role: menuitemcheckbox. */
export function DropdownMenuSwitch({ checked, onCheckedChange, icon, children }: { checked: boolean; onCheckedChange: (v: boolean) => void; icon?: ReactNode; children: ReactNode }) {
  return (
    <Menu.CheckboxItem
      checked={checked}
      onCheckedChange={onCheckedChange}
      onSelect={(e) => e.preventDefault()}
      className="flex cursor-pointer select-none items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-muted"
    >
      {children}
      {/* Icon sits beside the switch so labels in the menu stay left-aligned. */}
      <span className="ml-auto flex items-center gap-2 text-muted-foreground" aria-hidden="true">
        {icon}
        <span className={cn('flex h-5 w-9 items-center rounded-full p-0.5 transition-colors', checked ? 'bg-primary' : 'bg-input')}>
          <span className={cn('size-4 rounded-full bg-card shadow transition-transform', checked && 'translate-x-4')} />
        </span>
      </span>
    </Menu.CheckboxItem>
  );
}

export const DropdownMenuRadioGroup = Menu.RadioGroup;

/** One choice in a radio group; stays open so the choice is visible. Role: menuitemradio. */
export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof Menu.RadioItem>) {
  return (
    <Menu.RadioItem
      onSelect={(e) => e.preventDefault()}
      className={cn(
        'flex cursor-pointer select-none items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-muted data-[state=checked]:font-semibold data-[state=checked]:text-primary',
        className,
      )}
      {...props}
    >
      {children}
      <Menu.ItemIndicator aria-hidden="true">✓</Menu.ItemIndicator>
    </Menu.RadioItem>
  );
}
