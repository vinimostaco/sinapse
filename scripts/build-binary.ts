import type { BunPlugin } from "bun";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Ink statically imports react-devtools-core but only calls into it when
 * DEV=true. Bundling the real package would bloat the binary for a code path a
 * shipped CLI never takes, and `--external` just moves the failure to runtime
 * ("Cannot find package 'react-devtools-core' from '/$bunfs/root/...'"), so
 * resolve it to an inert stub instead.
 */
const stubReactDevtools: BunPlugin = {
  name: "stub-react-devtools-core",
  setup(build) {
    build.onResolve({ filter: /^react-devtools-core$/ }, () => ({
      path: "react-devtools-core",
      namespace: "stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export function connectToDevTools() {}\nexport default { connectToDevTools };",
      loader: "js",
    }));
  },
};

const outfile = process.argv[2] ?? "./dist/sinapse";
// Bun's --target for --compile, e.g. "bun-darwin-arm64" or "bun-windows-x64".
// Omitted compiles for the host, same as before this flag existed.
const target = process.argv[3];

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "sinapse-build-"));
try {
  const bundleResult = await Bun.build({
    entrypoints: ["./src/cli/bin.tsx"],
    target: "bun",
    outdir: tmpDir,
    naming: "bundle.js",
    plugins: [stubReactDevtools],
  });

  if (!bundleResult.success) {
    for (const log of bundleResult.logs) console.error(log);
    process.exit(1);
  }

  // Bun.build's JS-API `compile` option silently falls back to a plain bundle
  // instead of writing a standalone binary on this Bun version — the CLI's
  // `--compile` flag is the path that actually produces one, so bundle above
  // (to apply the plugin) and then compile the already-bundled entry here.
  await fs.mkdir(path.dirname(outfile), { recursive: true });
  const compileArgs = ["bun", "build", path.join(tmpDir, "bundle.js"), "--compile", "--outfile", outfile];
  if (target) compileArgs.push(`--target=${target}`);
  const compile = Bun.spawn(compileArgs, {
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await compile.exited;
  if (exitCode !== 0) process.exit(exitCode);
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}

console.log(`binario gerado: ${outfile}`);
