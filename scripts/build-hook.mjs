import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const entries = {
  "hooks/entry.mjs": "src/adapters/claude-code/hook_entry.ts",
  "bin/config.mjs": "src/cli/config.ts",
  "bin/stats.mjs": "src/adapters/claude-code/stats.ts",
};
for (const [name, source] of Object.entries(entries)) {
  const target = new URL("../plugin/" + name, import.meta.url);
  const result = await build({
    absWorkingDir: root,
    entryPoints: [source],
    write: false,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    charset: "utf8",
  });
  const data = result.outputFiles[0].contents;
  if (!process.argv.includes("--check")) writeFileSync(target, data);
  else if (!readFileSync(target).equals(data)) {
    console.error(`plugin/${name} 已过期，请执行 pnpm run build:hook`);
    process.exitCode = 1;
  }
}
