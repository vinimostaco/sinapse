import React from "react";
import { Text } from "ink";
import { ACCENT } from "../theme.js";

export interface HelpKey {
  key: string;
  label: string;
}

/** Reused for both the contextual top bar and the persistent bottom key bar. */
export function HelpBar({ keys }: { keys: HelpKey[] }): React.ReactElement {
  return (
    <Text dimColor>
      {keys.map((k, i) => (
        <Text key={k.key}>
          {i > 0 ? "  ·  " : ""}
          <Text color={ACCENT} bold>
            {k.key}
          </Text>{" "}
          {k.label}
        </Text>
      ))}
    </Text>
  );
}
