import { reminderHome } from "./reminder-fixture.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { statePathFor } from "../src/core/state.ts";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const GENERIC_ENTRY = path.join(SCRIPTS_DIR, "..", "src", "adapters", "generic", "hook_entry.ts");

// biome-ignore lint/suspicious/noExplicitAny: fixture exercises multiple host payload shapes
function runGeneric(event: Record<string, unknown>, envExtra?: Record<string, string>): Record<string, any> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: reminderHome, DEEPSEEK_SPEEDUP_ALL_MODELS: "0" };
  delete env.DEEPSEEK_SPEEDUP_MODEL;
  delete env.DEEPSEEK_MODEL;
  delete env.MODEL;
  if (envExtra) Object.assign(env, envExtra);
  const proc = spawnSync(process.execPath, [GENERIC_ENTRY], {
    input: JSON.stringify(event),
    encoding: "utf8",
    env,
  });
  const out = proc.stdout.trim();
  assert.ok(out, `no output; stderr=${proc.stderr}`);
  return JSON.parse(out);
}

test("generic adapter: non-flash model stays inactive", () => {
  const sid = `gen_${process.pid}_inactive`;
  try {
    const res = runGeneric({
      hook: "PreToolUse",
      session_id: sid,
      model: "claude-opus-5-6",
      tool_name: "read_file",
      tool_input: { file_path: "/tmp/x.ts" },
    });
    assert.equal(res.active, false);
  } finally {
    fs.rmSync(statePathFor("generic:" + sid), { force: true });
  }
});

test("generic adapter: duplicate read_file blocked, edit re-allows", () => {
  const sid = `gen_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deepseek_speedup_gen_"));
  const file = path.join(dir, "a.ts");
  fs.writeFileSync(file, "export const a = 1;\n");
  try {
    const pre = {
      hook: "PreToolUse",
      session_id: sid,
      model: "deepseek-flash",
      tool_name: "read_file",
      tool_input: { file_path: file },
    };
    const r1 = runGeneric(pre);
    assert.equal(r1.active, true);
    assert.equal(r1.decision, "allow");

    runGeneric({ ...pre, hook: "PostToolUse" });
    const r2 = runGeneric(pre);
    assert.equal(r2.decision, "block");
    assert.ok(r2.reason);

    const post = runGeneric({
      hook: "PostToolUse",
      session_id: sid,
      model: "deepseek-flash",
      tool_name: "write_file",
      tool_input: { file_path: file },
    });
    assert.equal(post.active, true);

    const r3 = runGeneric(pre);
    assert.equal(r3.decision, "allow");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(statePathFor("generic:" + sid), { force: true });
  }
});

test("generic adapter: classic startup prompt and checkpoint by turns", () => {
  const sid = `gen_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const start = runGeneric({
      hook: "SessionStart",
      session_id: sid,
      model: "deepseek-flash",
      effort: "medium",
    });
    assert.equal(start.active, true);
    assert.match(start.context, /deepseek-tuner 已启用/);
    assert.doesNotMatch(start.context, /effort/);

    const post = runGeneric({
      hook: "PostToolUse",
      session_id: sid,
      model: "deepseek-flash",
      tool_name: "write_file",
      tool_input: { file_path: "/tmp/none.ts" },
      turns: 12,
    });
    assert.match(post.context, /断点提醒/);

    const again = runGeneric({
      hook: "PostToolUse",
      session_id: sid,
      model: "deepseek-flash",
      tool_name: "write_file",
      tool_input: { file_path: "/tmp/none.ts" },
      turns: 12,
    });
    assert.equal(again.context, undefined);
  } finally {
    fs.rmSync(statePathFor("generic:" + sid), { force: true });
  }
});

test("generic adapter: shell thrash detection works with custom shell tool name", () => {
  const sid = `gen_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const ev = {
      hook: "PostToolUse",
      session_id: sid,
      model: "deepseek-flash",
      tool_name: "bash",
      tool_input: { command: "pnpm test" },
      tool_response: { exitCode: 1, stdout: "FAIL src/a.test.ts\nAssertionError: boom\n" },
    };
    const r1 = runGeneric(ev);
    assert.equal(r1.context, undefined);
    const r2 = runGeneric(ev);
    assert.match(r2.context, /振荡提醒/);
  } finally {
    fs.rmSync(statePathFor("generic:" + sid), { force: true });
  }
});

test("switching away from Flash disables model-less events", (t) => {
  const sid = "switch_" + process.pid;
  t.after(() => fs.rmSync(statePathFor("generic:" + sid), { force: true }));
  const e = { session_id: sid, hook: "PreToolUse", tool_name: "read_file", tool_input: { path: "a" } };
  assert.equal(runGeneric({ ...e, model: "deepseek-flash" }).active, true);
  assert.equal(runGeneric({ ...e, model: "claude" }).active, false);
  assert.equal(runGeneric(e).active, false);
});
