import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from './cn';

const base =
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ' +
  'disabled:pointer-events-none disabled:opacity-50 cursor-pointer';

const variants = {
  default: 'bg-primary text-primary-foreground hover:bg-primary/90',
  outline: 'border border-input bg-card text-foreground hover:bg-muted',
  ghost: 'text-foreground hover:bg-muted',
  destructive: 'bg-destructive text-primary-foreground hover:bg-destructive/90',
};

const sizes = {
  default: 'h-9 px-4',
  sm: 'h-8 px-3',
  lg: 'h-10 px-5',
  icon: 'size-9',
  'icon-sm': 'size-8',
};

export type ButtonVariant = keyof typeof variants;
export type ButtonSize = keyof typeof sizes;

/** Class string for anything styled as a button (e.g. a router Link). */
export const buttonClass = (variant: ButtonVariant = 'default', size: ButtonSize = 'default', className?: string) =>
  cn(base, variants[variant], sizes[size], className);

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, Props>(({ variant, size, className, ...props }, ref) => (
  <button ref={ref} className={buttonClass(variant, size, className)} {...props} />
));
Button.displayName = 'Button';
