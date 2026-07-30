import React from "react";
import { Text } from "ink";
import { ACCENT } from "../theme.js";

/**
 * Hardcoded rather than generated at runtime via `cfonts`. cfonts loads its
 * font data with `require(\`../fonts/${font}.json\`)` — a dynamically
 * constructed path — which Bun's bundler cannot trace statically. It works
 * fine under `bun run dev` (real node_modules on disk) but silently fails
 * inside `bun build --compile` (no fonts directory in the bunfs virtual
 * filesystem), and cfonts swallows the error and returns `false`, so the
 * compiled binary showed plain "SINAPSE" text with no banner at all. Since
 * the wordmark is always this one fixed string, hardcoding the glyphs —
 * generated once via cfonts' "block" font — removes the runtime dependency
 * entirely instead of working around a bundler limitation on every build.
 */
const SINAPSE_GLYPHS = [
  " ███████╗ ██╗ ███╗   ██╗  █████╗  ██████╗  ███████╗ ███████╗",
  " ██╔════╝ ██║ ████╗  ██║ ██╔══██╗ ██╔══██╗ ██╔════╝ ██╔════╝",
  " ███████╗ ██║ ██╔██╗ ██║ ███████║ ██████╔╝ ███████╗ █████╗  ",
  " ╚════██║ ██║ ██║╚██╗██║ ██╔══██║ ██╔═══╝  ╚════██║ ██╔══╝  ",
  " ███████║ ██║ ██║ ╚████║ ██║  ██║ ██║      ███████║ ███████╗",
  " ╚══════╝ ╚═╝ ╚═╝  ╚═══╝ ╚═╝  ╚═╝ ╚═╝      ╚══════╝ ╚══════╝",
];

export function Wordmark(): React.ReactElement {
  return (
    <>
      {SINAPSE_GLYPHS.map((line, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <Text key={i} color={ACCENT}>
          {line}
        </Text>
      ))}
    </>
  );
}
