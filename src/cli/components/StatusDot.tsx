import React from "react";
import { Text } from "ink";

export function StatusDot({ color }: { color: string }): React.ReactElement {
  return <Text color={color}>●</Text>;
}
