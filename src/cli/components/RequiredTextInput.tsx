import React, { useState } from "react";
import { Box, Text } from "ink";
import TextInput from "ink-text-input";
import { COLORS } from "../theme.js";

interface Props {
  prompt: string;
  onSubmit: (value: string) => void;
}

/**
 * Same controlled-input shape as PathInput, but refuses an empty submit —
 * needed for the relations review flow, where a rejection must always carry
 * an explanation (neither PathInput nor MultiSelect enforce a non-empty
 * free-text answer today).
 */
export function RequiredTextInput({ prompt, onSubmit }: Props): React.ReactElement {
  const [value, setValue] = useState("");
  const [warned, setWarned] = useState(false);

  return (
    <Box flexDirection="column">
      <Text color={COLORS.accent}>{prompt}</Text>
      <TextInput
        value={value}
        onChange={setValue}
        onSubmit={(v) => (v.trim() === "" ? setWarned(true) : onSubmit(v.trim()))}
      />
      {warned && value.trim() === "" ? <Text color={COLORS.warn}>Resposta obrigatoria.</Text> : null}
    </Box>
  );
}
