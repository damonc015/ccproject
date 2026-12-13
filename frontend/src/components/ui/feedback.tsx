import type { ReactNode } from 'react';
import { cn } from './cn';

/** Inline error message. role="alert" so screen readers announce it. */
export function ErrorText({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div role="alert" className={cn('rounded-md bg-bad-bg px-2.5 py-2 text-[13px] text-bad', className)}>
      {children}
    </div>
  );
}

export function Empty({ children, small }: { children: ReactNode; small?: boolean }) {
  return (
    <div className={cn('rounded-lg border border-dashed text-center text-muted-foreground', small ? 'px-3 py-5 text-[13px]' : 'px-4 py-10')}>
      {children}
    </div>
  );
}

export const Spinner = () => <span className="size-2.5 animate-spin rounded-full border-2 border-current border-t-transparent" />;

export const outputClass = 'm-0 min-h-11 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-background p-2.5 font-mono text-[12.5px] leading-normal';
