/**
 * Single accent color reused everywhere (wordmark, borders, focus, links) —
 * matches the cyan already used before this redesign, per explicit request to
 * keep it rather than adopt the purple/magenta from the reference TUI.
 */
export const ACCENT = "cyan";

export const COLORS = {
  accent: ACCENT,
  dim: "gray",
  ok: "green",
  warn: "yellow",
  error: "red",
} as const;
