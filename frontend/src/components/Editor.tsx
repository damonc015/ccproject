import { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { Compartment, EditorState } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import type { Language } from '../api';
import { oneDarkTheme } from '@codemirror/theme-one-dark';
import { tags as t } from '@lezer/highlight';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import type * as Y from 'yjs';
import { resolveAnchor } from '../collab/anchors';
import type { MockCollabProvider } from '../collab/mockProvider';
import type { ServerCollabProvider } from '../collab/serverProvider';

interface Props {
  provider: MockCollabProvider | ServerCollabProvider;
  /** Fixed per document, so it is set once when the view is built. */
  language: Language;
  readOnly: boolean;
  dark: boolean;
  fontSize: number;
  /** Open comment threads, highlighted line by line in the code. */
  threads?: AnchoredThread[];
  /** The selected comment, whose lines get the blue bar. */
  activeThreadId?: string | null;
  /** A plain click on a commented line. */
  onCommentedLineClick?: (threadId: string) => void;
  /** Scroll this anchor into view; a new `nonce` repeats the request. */
  reveal?: { anchor: string; nonce: number } | null;
  /** Set for people who may comment: a pencil button follows any selection and calls this. */
  onComment?: (range: { from: number; to: number }) => void;
}

/** A thread's anchor and id, so a click on its line can point to the thread. */
export interface AnchoredThread { id: string; anchor: string; quotedText?: string }

/**
 * A bordered pencil button next to the end of the selection; clicking it comments on that range.
 * Positioned by hand (not a CodeMirror tooltip, which hides itself when the selection's end is
 * not fully on screen) and kept inside the visible editor area.
 */
function commentPencil(onComment: (range: { from: number; to: number }) => void) {
  return ViewPlugin.fromClass(
    class {
      dom = document.createElement('button');
      constructor(readonly view: EditorView) {
        const dom = this.dom;
        dom.type = 'button';
        dom.className = 'cm-comment-pencil';
        dom.hidden = true;
        dom.setAttribute('aria-label', 'Comment on selection');
        dom.title = 'Comment';
        dom.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
        dom.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
        dom.addEventListener('click', () => {
          const { from, to } = view.state.selection.main;
          if (from !== to) onComment({ from, to });
        });
        document.body.append(dom);
        view.scrollDOM.addEventListener('scroll', this.place);
        this.place();
      }
      update(u: ViewUpdate) {
        if (u.selectionSet || u.docChanged || u.viewportChanged || u.geometryChanged) this.place();
      }
      place = () => {
        const { head, to, empty } = this.view.state.selection.main;
        if (empty) {
          this.dom.hidden = true;
          return;
        }
        this.view.requestMeasure({
          read: (view) => ({ at: view.coordsAtPos(head), box: view.scrollDOM.getBoundingClientRect(), beyond: head > view.viewport.to }),
          write: ({ at, box, beyond }) => {
            const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
            const size = 30;
            const top = at ? (head === to ? at.bottom + 4 : at.top - size - 4) : beyond ? box.bottom : box.top;
            const left = at ? at.right + 6 : box.right - size - 8;
            this.dom.style.top = `${clamp(top, box.top + 4, box.bottom - size - 4)}px`;
            this.dom.style.left = `${clamp(left, box.left + 4, box.right - size - 8)}px`;
            this.dom.hidden = false;
          },
        });
      };
      destroy() {
        this.view.scrollDOM.removeEventListener('scroll', this.place);
        this.dom.remove();
      }
    },
  );
}

/** Marks the editor while text is selected, so the active-line gray hides (styles.css). */
const selectingClass = EditorView.editorAttributes.compute(['selection'], (s): Record<string, string> =>
  s.selection.main.empty ? {} : { class: 'cm-selecting' },
);

/**
 * Highlights every line a comment covers. The exact ranges are kept as invisible marks mapped
 * through each edit (they do not grow at their edges and vanish when their text is deleted, like
 * the anchors); the line highlights are derived from them. A plain click on a highlighted line
 * reports the thread there.
 */
function commentHighlights(doc: Y.Doc, threads: AnchoredThread[], activeId: string | null, onLineClick: (threadId: string) => void) {
  const lineClass = Decoration.line({ class: 'cm-comment-line' });
  // The selected comment's lines: blue bar instead of yellow, so you can see which code it means.
  const activeLineClass = Decoration.line({ class: 'cm-comment-line cm-comment-line-active' });
  const plugin = ViewPlugin.fromClass(
    class {
      ranges: DecorationSet;
      decorations: DecorationSet;
      constructor(view: EditorView) {
        const max = view.state.doc.length;
        this.ranges = Decoration.set(
          threads
            .map((t) => ({ t, r: resolveAnchor(doc, t.anchor) }))
            .filter((x): x is { t: AnchoredThread; r: { from: number; to: number } } => x.r !== null && x.r.to <= max)
            .map(({ t, r }) => Decoration.mark({ threadId: t.id }).range(r.from, r.to)),
          true,
        );
        this.decorations = this.lines(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged) {
          this.ranges = this.ranges.map(u.changes);
          this.decorations = this.lines(u.view);
        }
      }
      lines(view: EditorView) {
        const starts = new Map<number, boolean>(); // line start -> belongs to the active thread
        for (let it = this.ranges.iter(); it.value; it.next()) {
          const doc = view.state.doc;
          const isActive = it.value.spec.threadId === activeId;
          for (let line = doc.lineAt(it.from); ; line = doc.line(line.number + 1)) {
            starts.set(line.from, (starts.get(line.from) ?? false) || isActive);
            if (line.to >= Math.max(it.from, it.to - 1) || line.number === doc.lines) break;
          }
        }
        return Decoration.set(
          [...starts.entries()].sort((a, b) => a[0] - b[0]).map(([at, isActive]) => (isActive ? activeLineClass : lineClass).range(at)),
        );
      }
      threadAt(pos: number, view: EditorView) {
        const line = view.state.doc.lineAt(pos);
        for (let it = this.ranges.iter(); it.value; it.next()) {
          if (it.from <= line.to && Math.max(it.from, it.to - 1) >= line.from) return it.value.spec.threadId as string;
        }
        return null;
      }
    },
    { decorations: (v) => v.decorations },
  );
  return [
    plugin,
    EditorView.domEventHandlers({
      click(event, view) {
        if (!view.state.selection.main.empty) return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const threadId = pos === null ? null : view.plugin(plugin)?.threadAt(pos, view);
        if (threadId) onLineClick(threadId);
        return false; // the click still places the cursor
      },
    }),
  ];
}

const lightTheme = EditorView.theme({
  '&': { backgroundColor: 'var(--card)', color: 'var(--foreground)' },
  '.cm-gutters': { backgroundColor: 'var(--card)', color: 'var(--muted-foreground)', border: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--muted)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--muted)' },
});

// Six token colors for both themes; the values come from --syn-* in styles.css.
const syntax = syntaxHighlighting(
  HighlightStyle.define([
    { tag: t.keyword, color: 'var(--syn-kw)' },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], color: 'var(--syn-fn)' },
    { tag: [t.className, t.definition(t.className), t.typeName, t.self], color: 'var(--syn-type)' },
    { tag: [t.operator, t.operatorKeyword], color: 'var(--syn-op)' },
    { tag: [t.number, t.bool, t.null], color: 'var(--syn-num)' },
    { tag: [t.string, t.special(t.string)], color: 'var(--syn-str)' },
    { tag: t.comment, color: 'var(--syn-comment)', fontStyle: 'italic' },
  ]),
);

const sizeTheme = (px: number) =>
  EditorView.theme({
    '&': { height: '100%', fontSize: `${px}px` },
    '.cm-scroller': { fontFamily: 'var(--font-mono)', fontWeight: '500', lineHeight: '1.55' },
    '.cm-content': { padding: '12px 0' },
  });

export function Editor({ provider, language, readOnly, dark, fontSize, threads = [], activeThreadId = null, onCommentedLineClick, reveal, onComment }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const theme = useRef(new Compartment());
  const size = useRef(new Compartment());
  const comments = useRef(new Compartment());
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const onLineClickRef = useRef(onCommentedLineClick);
  onLineClickRef.current = onCommentedLineClick;
  const activeRef = useRef(activeThreadId);
  activeRef.current = activeThreadId;
  const highlights = () => commentHighlights(provider.doc, threadsRef.current, activeRef.current, (id) => onLineClickRef.current?.(id));
  const onCommentRef = useRef(onComment);
  onCommentRef.current = onComment;
  const canComment = Boolean(onComment);

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: provider.getText(),
        extensions: [
          keymap.of([...yUndoManagerKeymap, indentWithTab]),
          basicSetup,
          language === 'javascript' ? javascript() : python(),
          indentUnit.of(language === 'javascript' ? '  ' : '    '),
          EditorState.readOnly.of(readOnly),
          syntax,
          selectingClass,
          theme.current.of(dark ? oneDarkTheme : lightTheme),
          size.current.of(sizeTheme(fontSize)),
          yCollab(provider.ytext, provider.awareness),
          comments.current.of(highlights()),
          canComment ? commentPencil((range) => onCommentRef.current?.(range)) : [],
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // dark / fontSize are applied by the effects below without rebuilding the view
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider, readOnly, canComment]);

  useEffect(() => {
    view.current?.dispatch({ effects: theme.current.reconfigure(dark ? oneDarkTheme : lightTheme) });
  }, [dark]);

  useEffect(() => {
    view.current?.dispatch({ effects: size.current.reconfigure(sizeTheme(fontSize)) });
  }, [fontSize]);

  const anchorKey = threads.map((t) => `${t.id}:${t.anchor}`).join('\n');
  useEffect(() => {
    view.current?.dispatch({ effects: comments.current.reconfigure(highlights()) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorKey, activeThreadId, provider]);

  useEffect(() => {
    if (!reveal || !view.current) return;
    const range = resolveAnchor(provider.doc, reveal.anchor);
    if (range) view.current.dispatch({ effects: EditorView.scrollIntoView(range.from, { y: 'center' }) });
  }, [reveal, provider]);

  return <div className="editor-host min-h-0 min-w-0 overflow-hidden rounded-xl border border-border bg-card" ref={host} />;
}
