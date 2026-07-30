import React from "react";
import { Box, Text } from "ink";
import { ACCENT } from "../theme.js";

interface PanelProps {
  title?: string;
  color?: string;
  children: React.ReactNode;
}

/**
 * Bordered section with a title. The reference TUI embeds the title directly
 * into the top border rule ("─ menu ─"); Ink's Box has no primitive for that,
 * and faking it needs negative-margin overlays that are fragile across
 * terminal widths. Putting the title as the panel's first line is the robust
 * equivalent — same "cockpit panel" read, without the layout risk.
 */
export function Panel({ title, color = ACCENT, children }: PanelProps): React.ReactElement {
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={color} paddingX={1}>
      {title ? <Text bold color={color}>{title}</Text> : null}
      {children}
    </Box>
  );
}
