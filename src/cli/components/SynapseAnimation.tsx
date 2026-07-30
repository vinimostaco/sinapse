import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Text } from "ink";
import { ACCENT, COLORS } from "../theme.js";

interface Props {
  width?: number;
  height?: number;
  tickMs?: number;
}

interface Neuron {
  x: number;
  y: number;
  pace: boolean;
  brightness: number;
  nextAutoFireAt: number;
  lastFiredAt: number;
}

interface Edge {
  a: number;
  b: number;
  points: Array<{ x: number; y: number }>;
  cooldownUntil: number;
}

interface Pulse {
  edge: number;
  forward: boolean;
  t: number;
  speed: number;
  hops: number;
}

// Fractional (0..1) layout — asymmetric on purpose, not a lattice.
const NEURON_DEFS: Array<{ x: number; y: number; pace: boolean }> = [
  { x: 0.1, y: 0.35, pace: true },
  { x: 0.32, y: 0.12, pace: false },
  { x: 0.28, y: 0.62, pace: false },
  { x: 0.58, y: 0.4, pace: true },
  { x: 0.82, y: 0.2, pace: false },
  { x: 0.72, y: 0.72, pace: false },
];
const EDGE_DEFS: Array<[number, number]> = [
  [0, 1],
  [0, 2],
  [1, 2],
  [1, 3],
  [2, 3],
  [3, 4],
  [3, 5],
  [4, 5],
];

const EDGE_COOLDOWN_MS = 320;
const FIRE_COOLDOWN_MS = 220;
const MAX_HOPS = 3;
// Terminal character cells are roughly twice as tall as they are wide, so
// laying the network out across the FULL cols x rows box (cols is usually
// far bigger than rows, to fill terminal width) drew it squashed into a wide
// flat strip. Confining it to a centered sub-region whose column count is
// ~2x its row count keeps the network visually proportioned, with the
// leftover columns as padding either side.
const CHAR_ASPECT = 2;

function buildNetwork(cols: number, rows: number): { neurons: Neuron[]; edges: Edge[] } {
  const usableCols = Math.max(1, Math.min(cols, Math.round(rows * CHAR_ASPECT)));
  const xOffset = (cols - usableCols) / 2;

  const neurons: Neuron[] = NEURON_DEFS.map((d) => ({
    x: xOffset + d.x * (usableCols - 1),
    y: d.y * (rows - 1),
    pace: d.pace,
    brightness: 0.1 + Math.random() * 0.05,
    nextAutoFireAt: performance.now() + 150 + Math.random() * 700,
    lastFiredAt: -Infinity,
  }));

  const edges: Edge[] = EDGE_DEFS.map(([ai, bi]) => {
    const a = neurons[ai];
    const b = neurons[bi];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(3, Math.round(dist / 1.4));
    const points = Array.from({ length: steps + 1 }, (_, s) => {
      const t = s / steps;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    });
    return { a: ai, b: bi, points, cooldownUntil: 0 };
  });

  return { neurons, edges };
}

function fire(neurons: Neuron[], edges: Edge[], pulses: Pulse[], i: number, hops: number, now: number): void {
  const n = neurons[i];
  if (now - n.lastFiredAt < FIRE_COOLDOWN_MS) return;
  n.lastFiredAt = now;
  n.brightness = 1;
  if (hops >= MAX_HOPS) return;

  edges.forEach((e, ei) => {
    if (e.a !== i && e.b !== i) return;
    if (now < e.cooldownUntil) return;
    if (Math.random() > 0.75) return; // cascades vary rather than always fully saturating
    e.cooldownUntil = now + EDGE_COOLDOWN_MS;
    pulses.push({ edge: ei, forward: e.a === i, t: 0, speed: 1.1 + Math.random() * 0.6, hops: hops + 1 });
  });
}

function pointAt(edge: Edge, t: number): { x: number; y: number } {
  const f = t * (edge.points.length - 1);
  const i = Math.max(0, Math.min(edge.points.length - 2, Math.floor(f)));
  const frac = f - i;
  const a = edge.points[i];
  const b = edge.points[i + 1];
  return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac };
}

type CellKind = "empty" | "dim" | "mid" | "bright" | "flash";
const KIND_COLOR: Record<Exclude<CellKind, "empty">, string> = {
  dim: COLORS.dim,
  mid: ACCENT,
  bright: ACCENT,
  flash: "white",
};

/**
 * Terminal adaptation of the standalone web piece: same neuron/edge/pulse
 * model, but rendered as a character grid (no canvas, no glow) and reduced to
 * the single accent the rest of the CLI commits to — the web version's warm
 * second channel was a one-off editorial risk, not this product's palette.
 */
export function SynapseAnimation({ width = 56, height = 10, tickMs = 90 }: Props): React.ReactElement {
  const cols = width;
  const rows = height;
  const state = useRef(buildNetwork(cols, rows));
  const pulses = useRef<Pulse[]>([]);
  const lastT = useRef<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      const now = performance.now();
      const dt = lastT.current === null ? 0 : Math.min(0.15, (now - lastT.current) / 1000);
      lastT.current = now;
      const { neurons, edges } = state.current;

      neurons.forEach((n, i) => {
        if (n.pace && now >= n.nextAutoFireAt) {
          fire(neurons, edges, pulses.current, i, 0, now);
          n.nextAutoFireAt = now + 700 + Math.random() * 1100;
        }
        n.brightness = Math.max(0.1, n.brightness - dt * 1.8);
      });

      for (let i = pulses.current.length - 1; i >= 0; i--) {
        const p = pulses.current[i];
        p.t += p.speed * dt;
        if (p.t >= 1) {
          const e = edges[p.edge];
          fire(neurons, edges, pulses.current, p.forward ? e.b : e.a, p.hops, now);
          pulses.current.splice(i, 1);
        }
      }

      setTick((t) => t + 1);
    }, tickMs);
    return () => clearInterval(id);
  }, [tickMs]);

  const rowsOut = useMemo(() => {
    const { neurons, edges } = state.current;
    const chars: string[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => " "));
    const kinds: CellKind[][] = Array.from({ length: rows }, () => Array.from({ length: cols }, () => "empty" as CellKind));

    const put = (x: number, y: number, ch: string, kind: CellKind) => {
      const gx = Math.round(x);
      const gy = Math.round(y);
      if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return;
      chars[gy][gx] = ch;
      kinds[gy][gx] = kind;
    };

    edges.forEach((e) => {
      for (let i = 1; i < e.points.length - 1; i++) put(e.points[i].x, e.points[i].y, "·", "dim");
    });
    pulses.current.forEach((p) => {
      const e = edges[p.edge];
      const pos = pointAt(e, p.forward ? p.t : 1 - p.t);
      put(pos.x, pos.y, "*", "flash");
    });
    neurons.forEach((n) => {
      const glyph = n.brightness > 0.66 ? "@" : n.brightness > 0.33 ? "O" : "o";
      const kind: CellKind = n.brightness > 0.66 ? "flash" : n.brightness > 0.33 ? "bright" : "mid";
      put(n.x, n.y, glyph, kind);
    });

    // Group each row into contiguous same-kind runs so we emit a handful of
    // <Text> spans per row instead of one per character.
    return chars.map((row, y) => {
      const runs: Array<{ text: string; kind: CellKind }> = [];
      let current: { text: string; kind: CellKind } | null = null;
      row.forEach((ch, x) => {
        const kind = kinds[y][x];
        if (current && current.kind === kind) current.text += ch;
        else {
          current = { text: ch, kind };
          runs.push(current);
        }
      });
      return runs;
    });
    // `tick` is otherwise unused here — it exists only to force this memo to
    // recompute every frame. Without it, cols/rows never change after mount,
    // so the grid froze on its very first frame despite the interval driving
    // re-renders (state.current/pulses.current mutated, but nothing read them
    // again).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols, rows, tick]);

  return (
    // Ink's Box defaults to flexDirection "row", and callers of this
    // component don't all set "column" on their wrapper — without this own
    // column Box, the per-row <Text> siblings below got laid out side by
    // side instead of stacked, so the whole grid rendered as one long line.
    <Box flexDirection="column">
      {rowsOut.map((runs, y) => (
        // eslint-disable-next-line react/no-array-index-key
        <Text key={y}>
          {runs.map((run, i) =>
            run.kind === "empty" ? (
              // eslint-disable-next-line react/no-array-index-key
              <Text key={i}>{run.text}</Text>
            ) : (
              // eslint-disable-next-line react/no-array-index-key
              <Text key={i} color={KIND_COLOR[run.kind]} dimColor={run.kind === "dim"}>
                {run.text}
              </Text>
            ),
          )}
        </Text>
      ))}
    </Box>
  );
}
