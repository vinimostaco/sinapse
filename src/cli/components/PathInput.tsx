import React, { useState } from "react";
import TextInput from "ink-text-input";

interface Props {
  initialValue: string;
  onSubmit: (value: string) => void;
}

/** ink-text-input is a controlled component (value/onChange) — no defaultValue prop. */
export function PathInput({ initialValue, onSubmit }: Props): React.ReactElement {
  const [value, setValue] = useState(initialValue);
  return <TextInput value={value} onChange={setValue} onSubmit={onSubmit} />;
}
