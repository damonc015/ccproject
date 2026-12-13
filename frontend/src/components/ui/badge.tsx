import type { HTMLAttributes } from 'react';
import { cn } from './cn';

const tones = {
  neutral: 'bg-muted text-muted-foreground',
  primary: 'bg-primary/15 text-primary',
  ok: 'bg-ok-bg text-ok',
  warn: 'bg-warn-bg text-warn',
  bad: 'bg-bad-bg text-bad',
};
export type Tone = keyof typeof tones;

/** Small rounded label. `pill` is the larger status variant used in the top bar and run panel. */
export function Badge({ tone = 'neutral', pill, className, ...props }: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; pill?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-semibold',
        pill ? 'px-2.5 py-0.5 text-xs font-medium' : 'px-2 py-0.5 text-[11px] capitalize',
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}

export const roleTone = (role: string): Tone => (role === 'owner' ? 'primary' : role === 'editor' ? 'ok' : 'neutral');
