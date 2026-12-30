import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  DEFAULT_CONFIG,
  buildSessionStartContext,
  emptyState,
  handlePostToolUse,
  handlePreToolUse,
} from "../src/index.ts";
import { resolvePolicy } from "../src/core/policy.ts";
import { recordHook } from "../src/adapters/claude-code/telemetry.ts";

test("exploration is independent of prompt, duplicate and failure switches", () => {
  for (let mask = 0; mask < 16; mask++) {
    const config = {
      ...DEFAULT_CONFIG,
      exploration_enabled: !!(mask & 1),
      inject_efficiency_prompt: !!(mask & 2),
      block_duplicate_reads: !!(mask & 4),
      failure_enabled: !!(mask & 8),
      ro_limit: 1,
    };
    const policy = resolvePolicy(config);
    assert.equal(Boolean(buildSessionStartContext({ config })), !!(mask & 2));
    assert.equal(policy.duplicate, mask & 4 ? "persistent" : "off");
    assert.equal(policy.failure, mask & 8 ? "repeated" : "off");
    assert.equal(
      Boolean(handlePreToolUse({ state: emptyState(), config, toolName: "Grep", toolInput: {} }).nudge),
      !!(mask & 1),
    );
  }
});

test("external nested mutations never cause stale search denials", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-search-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "nested"));
  for (const toolName of ["Grep", "Glob"]) {
    const args = {
      state: emptyState(),
      config: DEFAULT_CONFIG,
      toolName,
      toolInput: { path: dir, pattern: "abc" },
    };
    assert.equal(handlePreToolUse(args).blocked, false);
    handlePostToolUse(args);
    fs.writeFileSync(path.join(dir, "nested", toolName), "abc");
    assert.equal(handlePreToolUse(args).blocked, false);
  }
});

test("failed Bash invalidates potentially stale reads but preserves exploration progress", () => {
  const state = emptyState();
  const read = {
    state,
    config: DEFAULT_CONFIG,
    toolName: "Read",
    toolInput: { file_path: import.meta.filename },
  };
  handlePreToolUse(read);
  handlePostToolUse(read);
  assert.equal(handlePreToolUse(read).blocked, true);
  const bash = { state, config: DEFAULT_CONFIG, toolName: "Bash", toolInput: { command: "test" } };
  handlePostToolUse({ ...bash, failed: true, toolResponse: "FAIL test" });
  assert.equal(state.ro_streak, 1);
  assert.equal(handlePreToolUse(read).blocked, false);
  handlePostToolUse({ ...bash, toolResponse: { exitCode: 0, stdout: "Error: example" } });
  assert.equal(state.ro_streak, 0);
  assert.equal(state.error_streak, undefined);
});

test("telemetry depends on typed events and excludes raw input and output", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-log-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "log");
  const event = { session_id: "test", tool_name: "Read", tool_input: "private", tool_response: "private" };
  recordHook(file, Date.now(), "PreToolUse", event, { active: true, context: "private" }, ["classic"]);
  const raw = fs.readFileSync(file, "utf8");
  assert.equal(raw.includes("private"), false);
  assert.equal(JSON.parse(raw).exploration, true);
  assert.deepEqual(JSON.parse(raw).kinds, ["classic"]);
  assert.doesNotThrow(() => recordHook(dir, Date.now(), "PreToolUse", event, { active: true }, []));
});
