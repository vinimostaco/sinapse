import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import { ACCENT } from "../theme.js";

export interface MultiSelectItem<T> {
  label: string;
  value: T;
  hint?: string;
  defaultSelected?: boolean;
}

interface Props<T> {
  items: Array<MultiSelectItem<T>>;
  onSubmit: (values: T[]) => void;
  /** Rows shown at once; the list scrolls instead of printing every entry. */
  windowSize?: number;
}

/**
 * ink-select-input only does single-select — the project picker needs
 * multi-select (space to toggle, enter to confirm), so this is hand-rolled
 * rather than pulling in another dependency for one component.
 */
export function MultiSelect<T>({ items, onSubmit, windowSize = 12 }: Props<T>): React.ReactElement {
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

  // Scanning $HOME routinely finds dozens of projects; rendering all of them
  // pushed the cursor off-screen with no indication and thrashed scrollback on
  // every keypress.
  const start = Math.max(0, Math.min(cursor - Math.floor(windowSize / 2), items.length - windowSize));
  const visible = items.slice(Math.max(0, start), Math.max(0, start) + windowSize);
  const offset = Math.max(0, start);

  return (
    <Box flexDirection="column">
      {offset > 0 ? <Text dimColor>  ↑ {offset} acima</Text> : null}
      {visible.map((item, vi) => {
        const i = offset + vi;
        const isCursor = i === cursor;
        const isSelected = selected.has(i);
        return (
          <Text
            key={`${i}-${item.label}`}
            color={isCursor ? ACCENT : undefined}
            dimColor={!isCursor && !isSelected}
          >
            {isCursor ? "❯ " : "  "}
            <Text color={isSelected ? ACCENT : undefined}>{isSelected ? "◉" : "○"}</Text>
            {" "}
            {item.label}
            {item.hint ? `  ${item.hint}` : ""}
          </Text>
        );
      })}
      {offset + windowSize < items.length ? (
        <Text dimColor>  ↓ {items.length - offset - windowSize} abaixo</Text>
      ) : null}
      <Box marginTop={1} flexDirection="column">
        {warned && selected.size === 0 ? (
          <Text color="yellow">Selecione ao menos um projeto (espaco) antes de confirmar.</Text>
        ) : null}
        <Text dimColor>
          <Text color={ACCENT} bold>
            {selected.size}/{items.length}
          </Text>{" "}
          selecionado(s)  ·  <Text color={ACCENT} bold>espaco</Text> selecionar  ·{" "}
          <Text color={ACCENT} bold>a</Text> alternar tudo  ·  <Text color={ACCENT} bold>enter</Text> confirmar
        </Text>
      </Box>
    </Box>
  );
}
