import React, { useState } from "react";
import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import { COLORS } from "../theme.js";

interface Props {
  projectName: string;
  onSubmit: (rules: string[]) => void;
}

/**
 * Captures zero or more short rule lines for one project, one at a time. An
 * empty Enter finishes the list — allowed on the very first line too, so
 * declaring nothing (the common case) has no friction.
 */
export function RuleListInput({ projectName, onSubmit }: Props): React.ReactElement {
  const [value, setValue] = useState("");
  const [rules, setRules] = useState<string[]>([]);

  return (
    <Box flexDirection="column">
      <Text color={COLORS.accent}>Regra principal de {projectName} (Enter vazio para terminar):</Text>
      {rules.length > 0 ? (
        <Box flexDirection="column" marginY={1}>
          {rules.map((r, i) => (
            <Text key={i} dimColor>
              {i + 1}. {r}
            </Text>
          ))}
        </Box>
      ) : null}
      <TextInput
        value={value}
        onChange={setValue}
        onSubmit={(v) => {
          const trimmed = v.trim();
          if (trimmed === "") {
            onSubmit(rules);
            return;
          }
          setRules((prev) => [...prev, trimmed]);
          setValue("");
        }}
      />
    </Box>
  );
}
