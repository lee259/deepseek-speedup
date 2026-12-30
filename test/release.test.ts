import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { spawnSync, execFileSync } from "node:child_process";
import { loadState, statePathFor, withSession } from "../src/core/state.ts";

function fixture(t: TestContext) {
  const id = randomUUID();
  const file = statePathFor(id);
  const lock = file + ".lock";
  t.after(() => {
    fs.rmSync(file, { force: true });
    fs.rmSync(lock, { force: true, recursive: true });
  });
  return { id, lock };
}

test("recover the lock of a terminated hook without losing prior state", (t) => {
  const { id, lock } = fixture(t);
  withSession(id, (state) => {
    state.ro_streak = 3;
  });
  const child = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    `
    import {withSession} from "./src/core/state.ts";
    withSession("${id}",()=>process.exit(17));
  `,
  ]);
  assert.equal(child.status, 17);
  assert.ok(fs.existsSync(lock));
  withSession(id, (state) => {
    state.ro_streak++;
  });
  assert.equal(loadState(id).ro_streak, 4);
  assert.ok(!fs.existsSync(lock));
});

test("reclaim an old ownerless lock, never a live one", (t) => {
  const { id, lock } = fixture(t);
  fs.mkdirSync(lock);
  fs.utimesSync(lock, 1, 1);
  const result = withSession(id, () => {
    fs.utimesSync(lock, 1, 1);
    const start = performance.now();
    assert.equal(
      withSession(id, () => true),
      undefined,
    );
    assert.ok(performance.now() - start < 1000);
    return true;
  });
  assert.equal(result, true);
  assert.throws(
    () =>
      withSession(id, () => {
        throw Error("fixture");
      }),
    /fixture/,
  );
  assert.equal(
    withSession(id, () => 42),
    42,
  );
});

test("editing config does not persist temporary or legacy environment overrides", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-config-"));
  t.after(() => fs.rmSync(home, { force: true, recursive: true }));
  const cli = (args: string[], env: Record<string, string> = {}) => {
    const child = spawnSync(process.execPath, ["plugin/bin/config.mjs", ...args], {
      encoding: "utf8",
      env: { HOME: home, USERPROFILE: home, ...env },
    });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  };
  const env = {
    DEEPSEEK_SPEEDUP_DISABLED: "1",
    DEEPSEEK_SPEEDUP_RO_STRATEGY: "off",
    DEEPSEEK_TUNER_RO_LIMIT: "9",
  };
  cli(["--ro-limit", "7"]);
  assert.equal(cli(["--effective"], env).enabled, false);
  assert.equal(cli([], env).ro_limit, 9);
  cli(["--hook-log"], env);
  const cfg = cli([]);
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.exploration_enabled, true);
  assert.equal(cfg.ro_limit, 7);
  assert.equal(cfg.hook_log, true);
});

test("classic explicitly restores defaults without re-enabling the plugin or changing logging", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-reset-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["plugin/bin/config.mjs", ...args], {
      encoding: "utf8",
      env: { HOME: home, USERPROFILE: home, DEEPSEEK_SPEEDUP_RO_LIMIT: "12" },
    });
  const old = run(
    "--disable",
    "--hook-log",
    "--no-exploration",
    "--no-duplicates",
    "--no-prompt",
    "--no-failure",
    "--checkpoint",
    "--ro-limit",
    "8",
  );
  assert.equal(old.status, 0);
  assert.equal(run("--classic", "--enable").status, 2);
  assert.equal(JSON.parse(run().stdout).exploration_enabled, false);
  const cfg = JSON.parse(run("--classic").stdout);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.hook_log, true);
  assert.equal(cfg.exploration_enabled, true);
  assert.equal(cfg.ro_limit, 5);
  assert.equal(cfg.block_duplicate_reads, true);
  assert.equal(cfg.inject_efficiency_prompt, true);
  assert.equal(cfg.failure_enabled, true);
  assert.equal(cfg.checkpoint_enabled, false);
});

test("removed strategies migrate to switches without rewriting preferences on read", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-retired-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, ".deepseek-speedup");
  fs.mkdirSync(dir);
  const file = path.join(dir, "config.json");
  for (const strategy of ["adaptive", "fixed", "off", "classic"]) {
    const saved = JSON.stringify({ ro_strategy: strategy, enabled: false, ro_limit: 9, hook_log: true });
    fs.writeFileSync(file, saved);
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["plugin/bin/config.mjs", ...args], {
        encoding: "utf8",
        env: { HOME: home, USERPROFILE: home },
      });
    const cfg = JSON.parse(run("--effective").stdout);
    assert.equal(cfg.exploration, strategy === "off" ? "off" : "classic");
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.interval, 9);
    assert.equal(run("--ro-strategy", strategy).status, 2);
    assert.equal(fs.readFileSync(file, "utf8"), saved);
    const updated = JSON.parse(run("--enable").stdout);
    assert.equal(updated.exploration_enabled, strategy !== "off");
    assert.equal(updated.failure_enabled, strategy !== "off");
    assert.ok(!("ro_strategy" in updated));
    assert.ok(!("detailed_enabled" in updated));
    assert.equal(updated.hook_log, true);
  }
});

test("off migration preserves explicit failure opt-in and drops retired fields on save", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-switches-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, ".deepseek-speedup");
  fs.mkdirSync(dir);
  const file = path.join(dir, "config.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      config_version: 3,
      ro_strategy: "off",
      failure_enabled: true,
      detailed_enabled: true,
      block_duplicate_reads: false,
    }),
  );
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(process.execPath, ["plugin/bin/config.mjs", ...args], {
        encoding: "utf8",
        env: { HOME: home, USERPROFILE: home, DEEPSEEK_SPEEDUP_RO_STRATEGY: "off" },
      }),
    );
  const cfg = run("--enable");
  assert.equal(cfg.exploration_enabled, false);
  assert.equal(cfg.failure_enabled, true);
  assert.equal(cfg.block_duplicate_reads, false);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /ro_strategy|detailed_enabled/);
  run("--exploration");
  assert.equal(run("--effective").exploration, "classic");
});
