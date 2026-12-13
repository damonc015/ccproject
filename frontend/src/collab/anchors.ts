import * as Y from 'yjs';

/**
 * A comment anchor: two Yjs relative positions around the selected text. They point at the
 * characters themselves, not offsets, so the range follows the code as people edit around it.
 * The end sticks to the last selected character, so typing right after the range does not grow it.
 */
export function createAnchor(ytext: Y.Text, from: number, to: number): string {
  return JSON.stringify({
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, from, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, to, -1)),
  });
}

/** The anchor's current range, or null when its text was deleted (the range collapsed). */
export function resolveAnchor(doc: Y.Doc, anchor: string): { from: number; to: number } | null {
  let parsed: { start: unknown; end: unknown };
  try {
    parsed = JSON.parse(anchor);
  } catch {
    return null;
  }
  const at = (json: unknown) => Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(json), doc)?.index;
  const from = at(parsed.start);
  const to = at(parsed.end);
  return from === undefined || to === undefined || to <= from ? null : { from, to };
}

/**
 * Where a thread's quoted text sits in an old version's plain text (anchors only resolve in the
 * live document): the occurrence nearest `near`, or null when the quote is not in that text.
 */
export function locateQuote(text: string, quote: string, near: number): { from: number; to: number } | null {
  if (!quote) return null;
  let best = -1;
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) {
    if (best === -1 || Math.abs(i - near) < Math.abs(best - near)) best = i;
  }
  return best === -1 ? null : { from: best, to: best + quote.length };
}

/**
 * The span of `current` a restore to `next` replaces: everything between the common prefix and the
 * common suffix (the collaboration server's applyTextDiff uses the same rule).
 */
export function replacedSpan(current: string, next: string): { from: number; to: number } {
  const max = Math.min(current.length, next.length);
  let start = 0;
  while (start < max && current[start] === next[start]) start++;
  let end = 0;
  while (end < max - start && current[current.length - 1 - end] === next[next.length - 1 - end]) end++;
  return { from: start, to: current.length - end };
}
