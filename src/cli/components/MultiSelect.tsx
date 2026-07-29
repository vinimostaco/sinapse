import React, { useState } from "react";
import { Box, Text, useInput } from "ink";

export interface MultiSelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  defaultSelected?: boolean;
}

interface Props<T> {
  items: Array<MultiSelectItem<T>>;
  onSubmit: (values: T[]) => void;
}

/**
 * ink-select-input only does single-select — the project picker needs
 * multi-select (space to toggle, enter to confirm), so this is hand-rolled
 * rather than pulling in another dependency for one component.
 */
export function MultiSelect<T>({ items, onSubmit }: Props<T>): React.ReactElement {
  const [cursor, setCursor] = useState(0);
  const [warned, setWarned] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(items.flatMap((item, i) => (item.defaultSelected ? [i] : []))),
  );

  useInput((input, key) => {
    if (key.upArrow) setCursor((c) => Math.max(0, c - 1));
    if (key.downArrow) setCursor((c) => Math.min(items.length - 1, c + 1));
    if (input === " ") {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(cursor)) next.delete(cursor);
        else next.add(cursor);
        return next;
      });
    }
    if (input === "a") {
      setSelected((prev) => (prev.size === items.length ? new Set<number>() : new Set(items.map((_, i) => i))));
    }
    if (key.return) {
      // Submitting nothing would write an empty projects.json and every later
      // command would tell the user to run onboarding again — a loop with no
      // visible cause. Make the requirement explicit instead.
      if (selected.size === 0) {
        setWarned(true);
        return;
      }
      onSubmit(items.filter((_, i) => selected.has(i)).map((item) => item.value));
    }
  });

  return (
    <Box flexDirection="column">
      {items.map((item, i) => (
        <Text key={`${i}-${item.label}`} color={i === cursor ? "cyan" : undefined}>
          {i === cursor ? "> " : "  "}[{selected.has(i) ? "x" : " "}] {item.label}
          {item.hint ? `  ${item.hint}` : ""}
        </Text>
      ))}
      <Box marginTop={1} flexDirection="column">
        {warned && selected.size === 0 ? (
          <Text color="yellow">Selecione ao menos um projeto (espaco) antes de confirmar.</Text>
        ) : null}
        <Text dimColor>espaco: selecionar · a: alternar tudo · enter: confirmar</Text>
      </Box>
    </Box>
  );
}
