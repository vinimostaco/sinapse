import React, { useEffect, useRef, useState } from "react";
import { Box, Text, useInput } from "ink";
import { App } from "./App.js";
import { Header } from "./components/Header.js";
import { SynapseAnimation } from "./components/SynapseAnimation.js";

const SPLASH_MS = 1700;
// Guards against a stray stdin event right at mount (observed under a pty with
// no real keyboard attached, e.g. a spawned/piped terminal) being misread as a
// "skip" keypress — no human can react that fast anyway, so this costs nothing
// for real usage.
const SKIP_GRACE_MS = 300;

/**
 * `sinapse` with no arguments is already a deliberate, low-frequency action
 * (unlike `scan`/`daemon status`, which run often and must stay instant), so
 * a brief branded moment before the wizard costs nothing — as long as it's
 * short and any key skips it straight to onboarding.
 */
export function Bootstrap(): React.ReactElement {
  const [showSplash, setShowSplash] = useState(true);
  const mountedAt = useRef(performance.now());

  useEffect(() => {
    const t = setTimeout(() => setShowSplash(false), SPLASH_MS);
    return () => clearTimeout(t);
  }, []);

  useInput(() => {
    if (showSplash && performance.now() - mountedAt.current >= SKIP_GRACE_MS) {
      setShowSplash(false);
    }
  });

  if (!showSplash) return <App />;

  const width = Math.min(64, Math.max(40, (process.stdout.columns || 80) - 8));

  return (
    <Box flexDirection="column">
      <Header />
      <Box marginTop={1}>
        <SynapseAnimation width={width} height={9} />
      </Box>
      <Box marginTop={1}>
        <Text dimColor>pressione qualquer tecla para continuar</Text>
      </Box>
    </Box>
  );
}
