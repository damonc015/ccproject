import { useState } from 'react';
import type { RunStatus } from '../api';
import { USE_LOCAL_API } from '../config';
import { Badge, type Tone } from './ui/badge';
import { cn } from './ui/cn';
import { Empty, ErrorText, Spinner, outputClass } from './ui/feedback';
import { Panel, ResizeHandle } from './ui/panel';

const ERROR_TEXT: Record<string, string> = {
  NONZERO_EXIT: 'The program exited with an error.',
  TIMEOUT: 'The program was stopped after the 10 second limit.',
  BAD_LANGUAGE: 'Only Python can be run.',
  CODE_TOO_LARGE: 'The source is longer than the 64,000 character limit.',
  DISPATCH_FAILED: 'The sandbox could not be started. Try again.',
};

const STATUS: Record<RunStatus['status'], { text: string; tone: Tone }> = {
  queued: { text: 'Queued', tone: 'warn' },
  running: { text: 'Running', tone: 'warn' },
  completed: { text: 'Completed', tone: 'ok' },
  failed: { text: 'Failed', tone: 'bad' },
};

const body = 'flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto';
const outLabel = 'text-[11px] font-semibold uppercase tracking-wide text-muted-foreground';

interface Props {
  run: RunStatus | null;
  requestError: string;
  /** Seconds from the Run click until the result arrived (queue, sandbox start, polling included). */
  totalSeconds?: number | null;
}

export function RunPanel({ run, requestError, totalSeconds = null }: Props) {
  if (requestError) return <div className={body}><ErrorText>{requestError}</ErrorText></div>;
  if (!run) {
    return (
      <div className={body}>
        <Empty small>{USE_LOCAL_API ? 'Run creates a sample result for testing. Your code will not be executed.' : 'Press Run to execute the shared code in the sandbox. Output appears here.'}</Empty>
      </div>
    );
  }

  const active = run.status === 'queued' || run.status === 'running';
  const duration =
    run.startedAt && run.finishedAt ? ((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000).toFixed(1) : null;

  return (
    <div className={body}>
      <div className="flex items-center gap-2.5" aria-live="polite">
        <Badge pill tone={STATUS[run.status].tone} className={`run-${run.status}`}>
          {active && <Spinner />}
          {STATUS[run.status].text}
        </Badge>
        {run.exitCode !== null && <span className="text-muted-foreground">exit code {run.exitCode}</span>}
        {duration && (
          <span className="text-muted-foreground" title="Program time (in the sandbox) and total time since Run was clicked">
            {totalSeconds === null ? `ran in ${duration}s` : `ran in ${duration}s · ${totalSeconds.toFixed(1)}s total`}
          </span>
        )}
      </div>

      {run.status === 'queued' && <p className="text-[12.5px] text-muted-foreground">Waiting for a sandbox. A cold start can take up to a minute.</p>}
      {run.error && <div className="rounded-md bg-bad-bg px-2.5 py-2 text-[13px] text-bad">{ERROR_TEXT[run.error] ?? run.error}</div>}

      {!active && (
        <>
          <div className={outLabel}>stdout</div>
          <pre className={outputClass}>{run.stdout || <span className="text-muted-foreground">(no output)</span>}</pre>
          {run.stderr && (
            <>
              <div className={outLabel}>stderr</div>
              <pre className={cn(outputClass, 'text-bad')}>{run.stderr}</pre>
            </>
          )}
        </>
      )}
    </div>
  );
}

const MIN_OUTPUT = 80;
const MIN_EDITOR = 160;

/** Output docked under the editor: drag the bar above it to resize, click the header to collapse. */
export function OutputDock({ open, onOpenChange, ...panel }: Props & { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [height, setHeight] = useState(220);
  return (
    <>
      {open && (
        // ponytail: clamped only while resizing; a shrunken window can squeeze the editor until the next drag.
        <ResizeHandle label="Resize output" value={height} onChange={setHeight} min={MIN_OUTPUT} max={(el) => el.parentElement!.clientHeight - MIN_EDITOR} grow="up" />
      )}
      <Panel title="Output" open={open} onOpenChange={onOpenChange} className={cn('shrink-0', !open && 'mt-3')} style={open ? { height } : undefined}>
        <RunPanel {...panel} />
      </Panel>
    </>
  );
}
