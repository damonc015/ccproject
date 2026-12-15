import { Fragment, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { CommentsPanel } from "./CommentsPanel";
import { SaveVersionButton, VersionsPanel } from "./VersionsPanel";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { IconChevronRight, IconHistory, IconMessage } from "./ui/icons";
import { Panel, ResizeHandle } from "./ui/panel";

/** Same breakpoint as the editor layout (`max-[760px]`): below it the panels stack under the editor. */
const NARROW = "(max-width: 760px)";
const MIN_PANEL = 120;
const MIN_EDITOR = 160;

function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

export type SideTab = "versions" | "comments";
type Tab = SideTab;

/**
 * Right of the editor: Versions and Comments. Both icon tabs stay in the rail on the right edge;
 * the open one is highlighted. Both start closed; at most one is open, and with both collapsed the editor takes the width.
 * Comments is omitted for viewers (and without an HTTP API).
 * On narrow screens they stack under the editor as collapsible, resizable windows, like Output.
 */
export function SidePanel(props: {
  versions: ComponentProps<typeof VersionsPanel>;
  /** Null hides the Comments panel. */
  comments: ComponentProps<typeof CommentsPanel> | null;
  /** Which panel is open (owned by the page, so the editor's comment pencil can open Comments). */
  open: Tab | null;
  onOpenChange: (open: Tab | null) => void;
}) {
  const { versions, comments, open, onOpenChange: setOpen } = props;
  const [versionsKey, setVersionsKey] = useState(0);
  const toggle = (tab: Tab) => setOpen(open === tab ? null : tab);

  const tabs: { id: Tab; title: string; icon: ReactNode }[] = [
    { id: "versions", title: "Versions", icon: <IconHistory /> },
    ...(comments
      ? [{ id: "comments" as const, title: "Comments", icon: <IconMessage /> }]
      : []),
  ];
  const active = tabs.find((t) => t.id === open);
  const narrow = useNarrow();
  const [heights, setHeights] = useState<Record<Tab, number>>({ versions: 260, comments: 300 });

  const saveButton = versions.canEdit && !versions.viewing && (
    <SaveVersionButton saveVersion={versions.saveVersion} onSaved={() => setVersionsKey((k) => k + 1)} />
  );
  const body = (tab: Tab) =>
    tab === "versions" ? <VersionsPanel key={versionsKey} {...versions} /> : <CommentsPanel {...comments!} />;

  if (narrow) {
    return (
      <>
        {tabs.map((t) => {
          const isOpen = open === t.id;
          return (
            <Fragment key={t.id}>
              {isOpen && (
                <ResizeHandle
                  label={`Resize ${t.title}`}
                  value={heights[t.id]}
                  onChange={(h) => setHeights((all) => ({ ...all, [t.id]: h }))}
                  min={MIN_PANEL}
                  max={(el) => el.parentElement!.clientHeight - MIN_EDITOR}
                  grow="up"
                />
              )}
              <Panel
                title={t.title}
                open={isOpen}
                onOpenChange={(next) => setOpen(next ? t.id : null)}
                actions={isOpen && t.id === "versions" ? saveButton : undefined}
                className="shrink-0"
                style={isOpen ? { height: heights[t.id] } : undefined}
              >
                {body(t.id)}
              </Panel>
            </Fragment>
          );
        })}
      </>
    );
  }

  return (
    <div className="flex min-h-0 shrink-0 gap-2 max-[760px]:max-h-[45%]">
      {active && (
        <section
          aria-label={active.title}
          className="flex min-h-0 w-[320px] flex-col rounded-xl border bg-card max-[760px]:w-auto max-[760px]:flex-1"
        >
          <div className="flex shrink-0 items-center gap-2 rounded-t-xl border-b bg-muted pr-2">
            <button
              type="button"
              aria-label={`Collapse ${active.title}`}
              onClick={() => toggle(active.id)}
              className="flex flex-1 cursor-pointer items-center gap-2 rounded-tl-xl px-3 py-2 text-left text-sm font-semibold text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {active.icon}
              {active.title}
              <span className="ml-auto" aria-hidden="true">
                <IconChevronRight />
              </span>
            </button>
            {active.id === "versions" && saveButton}
          </div>
          <div className="flex min-h-0 flex-1 flex-col p-3">
            {body(active.id)}
          </div>
        </section>
      )}

      <ToggleGroup
        type="single"
        orientation="vertical"
        aria-label="Side panels"
        className="flex-col"
        value={open ?? ""}
        onValueChange={(value) => setOpen((value || null) as Tab | null)}
      >
        {tabs.map((t) => (
          <ToggleGroupItem
            key={t.id}
            value={t.id}
            aria-label={t.title}
            title={t.title}
          >
            {t.icon}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
