import React from "react";
import { Box, Text } from "ink";
import { Wordmark } from "./Wordmark.js";
import { ACCENT } from "../theme.js";

interface HeaderProps {
  /** Breadcrumb-style status line under the wordmark, e.g. "vault ~/SinapseVault · 3 projetos". */
  subtitle?: string;
}

export function Header({ subtitle }: HeaderProps): React.ReactElement {
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Wordmark />
      {subtitle ? (
        <Text dimColor>
          <Text color={ACCENT}>{"● "}</Text>
          {subtitle}
        </Text>
      ) : null}
    </Box>
  );
}
