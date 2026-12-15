import { useState, type ReactNode } from "react";
import { useAuth } from "../auth/AuthContext";
import { presenceColor } from "../util";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSwitch,
} from "./ui/dropdown-menu";
import { IconMoon, IconSun } from "./ui/icons";

interface Props {
  dark: boolean;
  onDarkChange: (dark: boolean) => void;
  /** Editor page only: code font size and its setter. */
  fontSize?: number;
  onFontSizeChange?: (px: number) => void;
  /** Editor page only: demo tools, shown in a section that starts collapsed. */
  demo?: ReactNode;
}

export const FONT_PRESETS = [
  { label: "S", px: 12 },
  { label: "M", px: 14 },
  { label: "L", px: 16 },
  { label: "XL", px: 18 },
];

/** Index of the preset closest to px (saved sizes from older builds may not be a preset). */
export const nearestPreset = (px: number) =>
  FONT_PRESETS.reduce(
    (best, p, i) =>
      Math.abs(p.px - px) < Math.abs(FONT_PRESETS[best].px - px) ? i : best,
    0,
  );

/** Rightmost header item: your initial. Opens your account, settings for this page, and Sign out. */
export function AccountMenu({
  dark,
  onDarkChange,
  fontSize,
  onFontSizeChange,
  demo,
}: Props) {
  const { user, signOut } = useAuth();
  const [demoOpen, setDemoOpen] = useState(false);
  if (!user) return null;
  return (
    <DropdownMenu
      label={`${user.name}, account menu`}
      onOpenChange={(open) => !open && setDemoOpen(false)}
      trigger={
        <span className="flex h-8 items-center gap-2 rounded-full border border-input bg-card py-1 pl-1.5 pr-3.5 transition-colors hover:bg-muted max-[760px]:pr-1.5">
          <span
            className="grid size-6 place-items-center rounded-full text-xs font-semibold text-white"
            style={{ background: presenceColor(user.userId) }}
          >
            {(user.name || user.email)[0]?.toUpperCase()}
          </span>
          <span className="text-sm font-medium max-[760px]:hidden">
            {user.name}
          </span>
        </span>
      }
    >
      <DropdownMenuLabel>
        <div className="font-semibold">{user.name}</div>
        <div className="text-[12.5px] text-muted-foreground">{user.email}</div>
      </DropdownMenuLabel>
      <DropdownMenuSeparator />

      <DropdownMenuLabel className="pb-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Settings
      </DropdownMenuLabel>
      <DropdownMenuSwitch
        checked={dark}
        onCheckedChange={onDarkChange}
        icon={dark ? <IconMoon /> : <IconSun />}
      >
        Dark mode
      </DropdownMenuSwitch>
      {fontSize !== undefined && onFontSizeChange && (
        <FontStepper px={fontSize} onChange={onFontSizeChange} />
      )}

      {demo && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem keepOpen aria-expanded={demoOpen} onSelect={() => setDemoOpen((open) => !open)}>
            Demo tools
            <span aria-hidden="true" className="ml-auto text-muted-foreground">{demoOpen ? "▾" : "▸"}</span>
          </DropdownMenuItem>
          {demoOpen && <div className="pl-2">{demo}</div>}
        </>
      )}

      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={signOut}>Sign out</DropdownMenuItem>
    </DropdownMenu>
  );
}

const stepClass =
  "size-7 justify-center border border-input p-0 text-base leading-none";

/** − [M] + : steps through FONT_PRESETS (letter only; hover shows the size); the menu stays open between clicks. */
function FontStepper({
  px,
  onChange,
}: {
  px: number;
  onChange: (px: number) => void;
}) {
  const i = nearestPreset(px);
  const preset = FONT_PRESETS[i];
  return (
    <div className="flex items-center gap-2 px-2.5 py-1 text-sm">
      Font size
      <div className="ml-auto flex items-center gap-1">
        <DropdownMenuItem
          keepOpen
          aria-label="Smaller font"
          disabled={i === 0}
          onSelect={() => onChange(FONT_PRESETS[i - 1].px)}
          className={stepClass}
        >
          −
        </DropdownMenuItem>
        <span aria-live="polite" title={`${preset.px}px`} className="w-8 text-center">
          {preset.label}
        </span>
        <DropdownMenuItem
          keepOpen
          aria-label="Larger font"
          disabled={i === FONT_PRESETS.length - 1}
          onSelect={() => onChange(FONT_PRESETS[i + 1].px)}
          className={stepClass}
        >
          +
        </DropdownMenuItem>
      </div>
    </div>
  );
}
