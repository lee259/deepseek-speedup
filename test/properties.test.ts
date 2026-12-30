import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { DEFAULT_CONFIG as config } from "../src/core/config.ts";
import { handlePreToolUse, handlePostToolUse, extractShellErrorSig } from "../src/core/guard.ts";
import { makeSig } from "../src/core/readonly.ts";
import { resolvePolicy } from "../src/core/policy.ts";
import { resolveModel } from "../src/core/model.ts";
import { checkpointReminder } from "../src/core/checkpoint.ts";
import { emptyState } from "../src/core/state.ts";
import { byDay, analyzeJsonl } from "../src/adapters/claude-code/stats.ts";
import { localDay } from "../src/adapters/claude-code/stats-days.ts";

function home(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-properties-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function generator(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
}

test("classic follows the read counter for arbitrary mixed traces, even on failed edits", () => {
  const draw = generator(41);
  for (let n = 1; n <= 32; n++) {
    const state = emptyState();
    let reads = 0;
    for (let k = 0; k < 500; k++) {
      const op = draw(10);
      const input = {
        config: { ...config, ro_limit: n },
        state,
        toolName: op < 7 ? "Grep" : "Edit",
        toolInput: { pattern: String(draw(3)) },
      };
      const pre = handlePreToolUse(input);
      assert.equal(pre.blocked, false);
      assert.equal(Boolean(pre.nudge), op < 7 && ++reads % n === 0);
      handlePostToolUse({ ...input, failed: op === 7, interrupted: op === 8 });
      if (op === 9) reads = 0;
      assert.equal(state.ro_streak, reads);
    }
  }
  for (const ro_limit of [Infinity, NaN, 0.5, 2.5, 2 ** 54])
    assert.equal(resolvePolicy({ ...config, ro_limit }).interval, 5);
});

test("only a successful matching stable file read can block, never a directory search", (t) => {
  const root = home(t),
    file = path.join(root, "item");
  for (const toolName of ["Read", "Glob", "Grep"])
    for (let bits = 0; bits < 64; bits++) {
      fs.writeFileSync(file, "a");
      const state = emptyState(),
        input = {
          config,
          state,
          toolName,
          callId: "one",
          toolInput: { file_path: toolName === "Read" ? file : root },
        };
      if (bits & 1) handlePreToolUse(input);
      if (bits & 2) fs.appendFileSync(file, "b");
      handlePostToolUse({
        ...input,
        callId: bits & 4 ? "two" : "one",
        failed: !!(bits & 8),
        interrupted: !!(bits & 16),
      });
      if (bits & 32) handlePostToolUse({ ...input, toolName: "Edit", failed: true });
      assert.equal(handlePreToolUse(input).blocked, toolName === "Read" && bits === 1, toolName + bits);
    }
});

test("shell exit status dominates diagnostic text and failure events reset on success", () => {
  for (const field of ["exitCode", "exit_code"])
    for (const key of ["stdout", "stderr", "error", "output"])
      for (const msg of ["", "FAIL", "Error: 2 failed", "Traceback", "TypeError"]) {
        const state = emptyState(),
          input = {
            state,
            config,
            toolName: "Bash",
            toolInput: { command: "test" },
            failed: true,
            toolResponse: { [key]: msg, [field]: 1 },
          };
        assert.equal(extractShellErrorSig({ [key]: msg, [field]: 0 }), null);
        for (const failed of [true, true, false, true]) {
          const prev = state.error_streak;
          const result = handlePostToolUse({
            ...input,
            failed,
            toolResponse: { [key]: msg, [field]: Number(failed) },
          });
          assert.equal(result.contexts.length, Number(failed && Boolean(prev)));
        }
      }
});

test("argument order is irrelevant but no own JSON key disappears", () => {
  for (const key of ["__proto__", "constructor", "toString", "offset", "limit", ""]) {
    const a = { file_path: "a", [key]: 1 },
      b = { [key]: 1, file_path: "a" };
    assert.equal(makeSig("Read", a), makeSig("Read", b));
    assert.notEqual(makeSig("Read", a), makeSig("Read", { file_path: "a" }));
  }
});

test("daily activity agrees with an independent occupied-second model", (t) => {
  const root = home(t),
    draw = generator(73),
    start = new Date(2026, 0, 2, 12).getTime();
  for (let round = 0; round < 50; round++) {
    const occupied = new Set<number>();
    const files = Array.from({ length: 1 + draw(6) }, (_, i) => {
      const file = path.join(root, String(i));
      const times = Array.from({ length: 2 + draw(10) }, () => draw(1200));
      fs.writeFileSync(
        file,
        times.map((s) => JSON.stringify({ type: "user", timestamp: start + 1000 * s })).join("\n"),
      );
      for (const a of times)
        for (const b of times) if (b - a <= 300) for (let s = a; s < b; s++) occupied.add(s);
      return file;
    });
    assert.equal(byDay(files, [localDay(start)]).days[0].summary.active_s, occupied.size);
  }
});

test("stream fragments belong to their latest day independent of arrival order and anonymous IDs never collide", (t) => {
  const file = path.join(home(t), "a.jsonl"),
    midnight = new Date(2026, 2, 4).getTime();
  const days = [localDay(midnight - 1), localDay(midnight)];
  for (let n = 2; n <= 20; n++) {
    const records = Array.from({ length: n }, (_, i) => ({
      type: "assistant",
      timestamp: midnight - i,
      message: { id: "anon_1", usage: { output_tokens: n - i } },
    }));
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
    assert.deepEqual(
      byDay([file], days).days.map((d) => d.summary.api_turns),
      [0, 1],
    );
    fs.appendFileSync(file, '\n{"type":"assistant"}');
    assert.equal(analyzeJsonl(file).api_turns, 2);
    fs.appendFileSync(file, '\n{"type":"result","usage":{"output_tokens":0}}');
    assert.equal(analyzeJsonl(file).output_tokens, 0);
  }
});

test("daily CLI cache remains equivalent to uncached output through file and hook changes", (t) => {
  const root = home(t),
    dir = path.join(root, "projects", "p"),
    log = path.join(root, "hooks"),
    cache = path.join(root, ".deepseek-speedup", "stats", "daily.json");
  fs.mkdirSync(dir, { recursive: true });
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ["plugin/bin/stats.mjs", "--today", ...args], {
      encoding: "utf8",
      env: { HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: root, DEEPSEEK_SPEEDUP_HOOK_LOG: log },
    });
  const row =
    JSON.stringify({
      type: "assistant",
      timestamp: Date.now(),
      sessionId: "private-id",
      message: { id: "a" },
    }) + "\n";
  const a = path.join(dir, "a.jsonl"),
    b = path.join(dir, "b.jsonl");
  fs.writeFileSync(log, "");
  fs.writeFileSync(a, row);
  for (const change of [
    () => {},
    () => fs.appendFileSync(a, "{\n"),
    () => fs.writeFileSync(a, row),
    () => fs.writeFileSync(b, row),
    () => fs.unlinkSync(b),
    () =>
      fs.writeFileSync(
        log,
        JSON.stringify({ sid: "private-id", ts: Date.now(), active: true, reminder: true }),
      ),
    () => fs.writeFileSync(cache, "bad"),
    () => fs.writeFileSync(a, row.replace("assistant", "something")),
  ]) {
    change();
    const report = run();
    assert.equal(run(), report);
    assert.ok(!fs.readFileSync(cache, "utf8").includes("private-id"));
    fs.unlinkSync(cache);
    assert.equal(run(), report);
  }
  fs.writeFileSync(a, row);
  assert.ok(run("--json").includes("private-id"));
  assert.ok(run("-n", "1").includes("a.jsonl"));
});

test("model selection takes the first nonblank source and checkpoint spacing survives rollbacks", () => {
  const draw = generator(93);
  const state = emptyState();
  let last = 0;
  for (let i = 0; i < 1000; i++) {
    const values = Array.from({ length: 4 }, (_, n) => (draw(2) ? " model-" + n + " " : " "));
    const [event, transcript, model, env] = values;
    assert.equal(
      resolveModel({ event, transcript, state: { ...state, model }, env }),
      values.map((v) => v.trim()).find(Boolean) ?? "",
    );
    const turns = draw(200);
    const expected = turns >= 12 && (!last || turns < last || turns >= last + 40);
    assert.equal(
      Boolean(
        checkpointReminder({
          config: { ...config, checkpoint_enabled: true },
          state,
          turns,
          toolInput: {},
          toolName: "Read",
        }),
      ),
      expected,
    );
    if (expected) last = turns;
    assert.equal(state.last_checkpoint_nudge_turn ?? 0, last);
  }
});

test("temporary thresholds, including invalid prefixes, never leak into stored preferences", (t) => {
  const root = home(t);
  const cli = (args: string[], overrides: Record<string, string> = {}) =>
    execFileSync(process.execPath, ["plugin/bin/config.mjs", ...args], {
      encoding: "utf8",
      env: { HOME: root, USERPROFILE: root, ...overrides },
    });
  cli(["--ro-limit", "7"]);
  for (const prefix of ["DEEPSEEK_TUNER_", "DEEPSEEK_SPEEDUP_"])
    for (const value of ["13", "3.5", "4junk", "0", "9007199254740992"]) {
      const env = { [prefix + "RO_LIMIT"]: value };
      assert.equal(JSON.parse(cli(["--effective"], env)).interval, value === "13" ? 13 : 7);
      cli(["--hook-log"], env);
      assert.equal(JSON.parse(cli([])).ro_limit, 7);
    }
});
