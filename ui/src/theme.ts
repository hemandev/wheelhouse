// Colours of the UI. Tones carry meaning (ok, warn, fail…); backgrounds give the screen its structure. The app paints
// its own background so it looks the same in any terminal theme.

import type { Bg, Tone } from "./text.ts"

export const PALETTE = {
  bg: "#16161e",
  surface: "#1f2335",
  raised: "#24283b",
  selection: "#2d3f76",
  border: "#3b4261",
  borderFocus: "#7aa2f7",
  text: "#c0caf5",
  muted: "#7c83ad",
  faint: "#545c7e",
  accent: "#7aa2f7",
  teal: "#73daca",
  green: "#9ece6a",
  yellow: "#e0af68",
  red: "#f7768e",
  purple: "#bb9af7",
  ink: "#16161e",
}

export const TONE: Record<Tone, string> = {
  normal: PALETTE.text,
  dim: PALETTE.muted,
  faint: PALETTE.faint,
  ok: PALETTE.green,
  info: PALETTE.accent,
  warn: PALETTE.yellow,
  fail: PALETTE.red,
  accent: PALETTE.teal,
  title: "#e4e8ff",
  purple: PALETTE.purple,
  ink: PALETTE.ink,
}

export const BG: Record<Bg, string> = {
  selection: PALETTE.selection,
  surface: PALETTE.surface,
  raised: PALETTE.raised,
  accent: PALETTE.accent,
  ok: PALETTE.green,
  warn: PALETTE.yellow,
  fail: PALETTE.red,
}
