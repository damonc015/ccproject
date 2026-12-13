import { useState, type ComponentProps, type ReactNode } from "react";
import { CommentsPanel } from "./CommentsPanel";
import { SaveVersionButton, VersionsPanel } from "./VersionsPanel";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { IconChevronRight, IconHistory, IconMessage } from "./ui/icons";

export type SideTab = "versions" | "comments";
type Tab = SideTab;

/**
 * Right of the editor: Versions and Comments. Both icon tabs stay in the rail on the right edge;
 * the open one is highlighted. Both start closed; at most one is open, and with both collapsed the editor takes the width.
 * Comments is omitted for viewers (and without an HTTP API).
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
            {active.id === "versions" &&
              versions.canEdit &&
              !versions.viewing && (
                <SaveVersionButton
                  saveVersion={versions.saveVersion}
                  onSaved={() => setVersionsKey((k) => k + 1)}
                />
              )}
          </div>
          <div className="flex min-h-0 flex-1 flex-col p-3">
            {active.id === "versions" ? (
              <VersionsPanel key={versionsKey} {...versions} />
            ) : (
              <CommentsPanel {...comments!} />
            )}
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
