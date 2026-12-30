// Exercise a real local marketplace without reading or mutating the user's plugin registry.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-install-"));
const config = path.join(home, ".claude");
const root = fileURLToPath(new URL("../", import.meta.url));
function cli(...args) {
  const result = spawnSync("claude", ["plugin", ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 30000,
    env: {
      PATH: process.env.PATH,
      HOME: home,
      CLAUDE_CONFIG_DIR: config,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr + result.stdout);
  return result.stdout;
}
try {
  fs.mkdirSync(config);
  cli("validate", path.join(root, "plugin"));
  cli("validate", path.join(root, ".claude-plugin/marketplace.json"));

  const { name, version } = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const cache = path.join(config, "plugins", "cache", name, name, version);
  const source = path.join(root, "plugin");
  const entries = (dir) => fs.readdirSync(dir, { recursive: true }).sort();
  const id = name + "@" + name;
  function installed() {
    return JSON.parse(cli("list", "--json")).find((plugin) => plugin.id === id && plugin.scope === "user");
  }
  function verify() {
    const current = installed();
    assert.equal(current?.enabled, true);
    assert.equal(current.version, version);
    assert.deepEqual(entries(cache), entries(source));
    for (const f of entries(source)) {
      if (fs.statSync(path.join(source, f)).isFile())
        assert.deepEqual(fs.readFileSync(path.join(cache, f)), fs.readFileSync(path.join(source, f)));
    }
  }
  function remove() {
    cli("uninstall", id, "--scope", "user");
    assert.equal(installed(), undefined);
    cli("marketplace", "remove", name);
  }
  if (cli("install", "--help").includes("--marketplace")) {
    cli("install", name, "--marketplace", "./");
    verify();
    cli("marketplace", "update", name);
    cli("update", id);
    verify();
    remove();
  } else {
    console.warn("This Claude Code build only supports the two-step installation.");
  }
  cli("marketplace", "add", "./");
  cli("install", id, "--scope", "user");
  verify();
  remove();
  console.log("Isolated Claude Code installation and removal verified.");
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
