import { useEffect, useState } from 'react';

export function relTime(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

/** Numeric date and time, e.g. 12/13/2026, 6:55 AM. Stored values stay ISO 8601 (UTC); this is display only. */
export const formatTimestamp = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

const THEME_KEY = 'ccdemo.theme';

export function useTheme() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
  }, [dark]);
  return [dark, setDark] as const;
}

// Cursor and avatar colors: each readable at 3:1 or more as a caret on both the light and dark editor.
const PRESENCE_COLORS = ['#3a6fd8', '#d0453b', '#2f8a3b', '#b04ec2', '#c26a00', '#138a9e', '#d03f7f', '#7565e0'];

/**
 * Same color for an account on every device and session.
 * ponytail: 8 colors by hash, so two people can match; pick the first color free in the room if that bites.
 */
export function presenceColor(userId: string) {
  let hash = 0;
  for (const ch of userId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return PRESENCE_COLORS[hash % PRESENCE_COLORS.length];
}
