import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const plugin = path.join(root, "plugin");
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
const pkg = read("package.json");
const marketplace = read(".claude-plugin/marketplace.json").plugins[0];
const manifest = read("plugin/.claude-plugin/plugin.json");
assert.equal(marketplace.source, "./plugin");
for (const item of [manifest, marketplace]) {
  assert.equal(item.version, pkg.version);
  assert.equal(item.name, pkg.name);
}
assert.equal(manifest.license, pkg.license);
assert.equal(manifest.hooks, "./hooks/hooks.json");
const allow = [
  ".claude-plugin/plugin.json",
  "bin/config.mjs",
  "bin/stats.mjs",
  "commands/checkpoint.md",
  "commands/config.md",
  "commands/stats.md",
  "hooks/entry.mjs",
  "hooks/hooks.json",
  "skills/execution-efficiency/SKILL.md",
  "LICENSE",
];
const files = [];
for (const file of fs.readdirSync(plugin, { recursive: true })) {
  const stat = fs.lstatSync(path.join(plugin, file));
  assert.ok(stat.isFile() || stat.isDirectory(), "Unexpected link or special file: " + file);
  if (stat.isFile()) files.push(file.split(path.sep).join("/"));
}
assert.deepEqual(files.sort(), allow.sort());
assert.equal(
  fs.readFileSync(path.join(root, "LICENSE"), "utf8"),
  fs.readFileSync(path.join(plugin, "LICENSE"), "utf8"),
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-smoke-"));
try {
  const copy = path.join(temp, "plugin with spaces");
  fs.cpSync(plugin, copy, { recursive: true });
  function run(file, ...args) {
    const result = spawnSync(process.execPath, [path.join(copy, file), ...args], {
      input: JSON.stringify({ model: "deepseek-flash", session_id: "smoke" }),
      encoding: "utf8",
      cwd: temp,
      env: { HOME: temp, USERPROFILE: temp, TMPDIR: temp, TEMP: temp, TMP: temp, PATH: process.env.PATH },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  }
  assert.match(run("hooks/entry.mjs", "SessionStart"), /deepseek-tuner 已启用/);
  assert.equal(JSON.parse(run("bin/config.mjs", "--effective")).exploration, "classic");
  assert.match(run("bin/stats.mjs", "--help"), /Usage/);
  console.log("Plugin inventory, metadata and standalone entry points OK");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
