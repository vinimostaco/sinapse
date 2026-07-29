import type { BunPlugin } from "bun";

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

const result = await Bun.build({
  entrypoints: ["./src/cli/bin.tsx"],
  target: "bun",
  compile: { outfile },
  plugins: [stubReactDevtools],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log(`binario gerado: ${outfile}`);
