import { useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from './cn';
import { IconChevronRight } from './icons';

/** A card with a shaded header; the chevron button collapses it. */
export function Panel(props: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Buttons shown on the right of the header. */
  actions?: ReactNode;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const { title, open } = props;
  return (
    <section aria-label={title} className={cn('flex min-h-0 flex-col rounded-xl border bg-card', props.className)} style={props.style}>
      <div className={cn('flex shrink-0 items-center gap-2 bg-muted pr-2', open ? 'rounded-t-xl border-b' : 'rounded-xl')}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => props.onOpenChange(!open)}
          className="flex flex-1 cursor-pointer items-center gap-1.5 rounded-xl px-3 py-2 text-left text-sm font-semibold text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <IconChevronRight className={cn('transition-transform', open && 'rotate-90')} />
          {title}
        </button>
        {props.actions}
      </div>
      {open && <div className="flex min-h-0 flex-1 flex-col p-3">{props.children}</div>}
    </section>
  );
}

/**
 * Drag bar (or ArrowUp/ArrowDown when focused) that sets the height of the panel it belongs to.
 * `grow`: the direction that makes that panel taller. `max` is read when resizing starts.
 */
export function ResizeHandle(props: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: (handle: HTMLElement) => number;
  grow: 'up' | 'down';
}) {
  const { value, onChange, min } = props;
  const sign = props.grow === 'down' ? 1 : -1;
  const drag = useRef<{ y: number; start: number; max: number } | null>(null);
  const clamp = (v: number, max: number) => Math.round(Math.min(max, Math.max(min, v)));

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={props.label}
      aria-valuenow={value}
      tabIndex={0}
      onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, start: value, max: props.max(e.currentTarget) };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) onChange(clamp(d.start + sign * (e.clientY - d.y), d.max));
      }}
      onPointerUp={() => (drag.current = null)}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        const step = e.key === 'ArrowDown' ? 20 : e.key === 'ArrowUp' ? -20 : 0;
        if (!step) return;
        e.preventDefault();
        onChange(clamp(value + sign * step, props.max(e.currentTarget)));
      }}
      className="group flex h-3 shrink-0 cursor-row-resize touch-none items-center justify-center outline-none"
    >
      <span className="h-1 w-10 rounded-full bg-input transition-colors group-hover:bg-primary group-focus-visible:bg-primary" />
    </div>
  );
}
