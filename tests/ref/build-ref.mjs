// Compiles the TypeScript worker (as it was before the Rust port) into tests/ref/worker.mjs,
// with its internals exported for record.mjs. Run: node tests/ref/build-ref.mjs
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const ts = readFileSync(join(here, "worker.ts"), "utf8");
const result = await build({
  stdin: { contents: ts, loader: "ts", sourcefile: "worker.ts" },
  write: false, format: "esm", target: "es2022", charset: "utf8",
});
writeFileSync(join(here, "worker.mjs"), result.outputFiles[0].text +
  "\n// Added for recording only: the internals the Rust port is compared against\n" +
  "export { CONFIG, HttpUtils, Bing, Apod, SOURCES, clip, imageUrl };\n");
