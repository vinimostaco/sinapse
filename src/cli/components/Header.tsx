import React from "react";
import { Box, Text } from "ink";

/**
 * Small node-graph motif for the "synapse" identity. ascii-motion.app/community
 * was consulted as a style reference during planning but its gallery is a
 * client-rendered SPA we couldn't extract assets from — this is an original,
 * deliberately minimal ASCII graphic rather than a lifted asset (see research.md).
 */
export function Header(): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text color="cyan">{"    o---o       "}</Text>
      <Text color="cyan">
        {"   /     \\      "}
        <Text color="magenta" bold>
          sinapse
        </Text>
      </Text>
      <Text color="cyan">{"  o---o---o     "}</Text>
      <Text color="cyan">{"   \\     /      "}</Text>
      <Text color="cyan">{"    o---o       "}</Text>
    </Box>
  );
}
