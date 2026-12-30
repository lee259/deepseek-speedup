import { byDay } from "../src/adapters/claude-code/stats.ts";
import { recentDays } from "../src/adapters/claude-code/stats-days.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { analyzeJsonl } from "../src/adapters/claude-code/stats.ts";
import { indexHooks } from "../src/adapters/claude-code/stats-hooks.ts";

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "speedup-stats-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return (name: string, records: unknown[]) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n{");
    return file;
  };
}

test("session ID joins renamed transcripts, measured hooks and mixed reminder kinds", (t) => {
  const make = fixture(t);
  const file = make("renamed.jsonl", [{ type: "system", session_id: "abc" }]);
  const log = make("hooks", [
    { sid: "other", active: true, dur_ms: 999 },
    null,
    { sid: "abc", active: true, hook: "SessionStart", dur_ms: 1 },
    {
      sid: "abc",
      active: true,
      reminder: true,
      exploration: true,
      kinds: ["classic", "recursive"],
      dur_ms: 3,
    },
    { sid: "abc", active: true, tool: "Read", tool_ms: 43, dur_ms: 2, blocked: true },
  ]);
  const r = analyzeJsonl(file, indexHooks(log));
  assert.equal(r.hook_status, "active");
  assert.equal(r.hooks?.active, 3);
  assert.equal(r.hooks?.blocked, 1);
  assert.equal(r.hook_details?.total_ms, 6);
  assert.equal(r.hook_details?.p90_ms, 3);
  assert.equal(r.hook_details?.slowest_tool, "Read");
  assert.equal(r.hook_details?.kinds.recursive, 1);
  assert.equal(r.hooks?.exploration, 1);
  assert.equal(r.skipped_lines, 1);
});

test("inactive, unknown and partial data are distinct", (t) => {
  const log = fixture(t)("hooks", [
    { sid: "a", active: false },
    { sid: "old", active: true, reminder: true },
  ]);
  const get = indexHooks(log);
  assert.equal(get("a").hook_status, "inactive");
  assert.equal(get("none").hook_status, "unmatched");
  assert.equal(get("old").hook_details?.p90_ms, null);
  assert.equal(get("old").hook_details?.kinds.unknown, 1);
  assert.equal(indexHooks()("a").hook_status, "disabled");
  assert.equal(indexHooks(log + ".missing")("a").hook_status, "unreadable");
});

test("streamed blocks share a request, include only timed turns, separate tool errors", (t) => {
  const msg = (id: string, timestamp: number, ...names: string[]) => ({
    type: "assistant",
    sessionId: "original",
    timestamp,
    requestRef: id,
    message: {
      id,
      content: names.map((name) => ({ type: "tool_use", name, input: { command: "grep private data" } })),
    },
  });
  const file = fixture(t)("test.jsonl", [
    { type: "api-request", id: "1", timestamp: 100 },
    { ...msg("1", 200), thinkingDurationMs: 35 },
    msg("1", 600, "Bash"),
    msg("2", 700, "Bash"),
    msg("3", 750, "Read"),
    msg("4", 800, "Read", "Grep"),
    {
      type: "user",
      message: {
        content: [{ type: "tool_result", is_error: true, content: "No such tool available: private" }],
      },
    },
    { type: "api-request", id: "5", timestamp: 900 },
    msg("5", 1900, "Edit"),
    msg("6", 2000, "Write"),
  ]);
  const r = analyzeJsonl(file, indexHooks());
  assert.equal(r.session_id, "original");
  assert.equal(r.api_turns, 6);
  assert.equal(r.timed_requests, 2);
  assert.equal(r.request_s, 1.5);
  assert.equal(r.slowest_request_turn, 5);
  assert.equal(r.thinking_s, 0.035);
  assert.equal(r.thinking_reported, false);
  assert.equal(r.turns_before_edit, 4);
  assert.equal(r.bash_queries, 2);
  assert.equal(r.adjacent_bash_queries, 1);
  assert.equal(r.longest_single_query_streak, 3);
  assert.equal(r.multi_batch_turns, 1);
  assert.equal(r.tool_errors, 1);
  assert.equal(r.unavailable_tools, 1);
  assert.ok(!JSON.stringify(r).includes("private"));
});

test("bundled CLI selects one session and joins a custom log without changing config", (t) => {
  const make = fixture(t);
  const log = make("hooks", [{ sid: "target", active: true, blocked: true }]);
  make("projects/sample/other.jsonl", []);
  make("projects/sample/target.jsonl", [{ type: "user", message: { content: "private prompt" } }]);
  const result = execFileSync(
    process.execPath,
    ["plugin/bin/stats.mjs", "--json", "--session", "target", "--hook-log", log],
    { encoding: "utf8", env: { ...process.env, CLAUDE_CONFIG_DIR: path.dirname(log) } },
  );
  const rows = JSON.parse(result);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].hooks.blocked, 1);
  assert.equal(rows[0].turns_before_edit, null);
  assert.equal(rows[0].request_s, null);
  assert.ok(!result.includes("private prompt"));
});

test("daily buckets use local dates, de-duplicate overlapping activity and date-filter hooks", (t) => {
  const make = fixture(t);
  const midnight = new Date(2026, 0, 1).getTime();
  const days = recentDays(3, new Date(midnight));
  assert.deepEqual(days, ["2025-12-30", "2025-12-31", "2026-01-01"]);
  const user = (ms: number) => ({ type: "user", timestamp: midnight + ms });
  const a = make("a.jsonl", [user(-2000), user(-1000), user(0), user(10000), user(600000), user(601000)]);
  const b = make("b.jsonl", [user(5000), user(15000)]);
  const h = make("hooks", [
    { sid: "a", ts: midnight - 1, active: true, reminder: true, exploration: true },
    { sid: "a", ts: midnight, active: true, blocked: true },
    { sid: "a", active: true, blocked: true },
  ]);
  const report = byDay([a, b], days, h).days;
  assert.equal(report[0].summary.sessions, 0);
  assert.equal(report[0].summary.reminders, null);
  assert.equal(report[1].summary.reminders, 1);
  assert.equal(report[1].summary.blocked, 0);
  assert.equal(report[2].summary.blocked, 1);
  assert.equal(report[2].summary.reminders, 0);
  assert.equal(report[2].summary.active_s, 16);
  assert.equal(report[2].sessions[0].active_s, 11);
  assert.equal(report[2].sessions[0].duration_s, 601);
});

test("cross-midnight response is counted once, not overwritten by cumulative results", (t) => {
  const make = fixture(t);
  const midnight = new Date(2026, 5, 11).getTime();
  const block = (ms: number) => ({
    type: "assistant",
    timestamp: midnight + ms,
    requestRef: "q",
    message: {
      id: "r",
      usage: { output_tokens: 4, output_tokens_details: { thinking_tokens: 2 } },
      content: [],
    },
  });
  const file = make("a.jsonl", [
    { type: "api-request", id: "q", timestamp: midnight - 500 },
    block(-100),
    block(500),
    { type: "result", usage: { output_tokens: 99 }, duration_ms: 99999 },
  ]);
  const [before, after] = byDay([file], recentDays(2, new Date(midnight))).days;
  assert.equal(before.summary.api_turns, 0);
  assert.equal(after.summary.api_turns, 1);
  assert.equal(after.summary.request_s, 1);
  assert.equal(after.sessions[0].output_tokens, 4);
  assert.equal(after.sessions[0].duration_s, null);
});

test("current never falls back to a different session and days validate their range", (t) => {
  const make = fixture(t);
  const current = make("projects/demo/a.jsonl", [{ type: "user", timestamp: Date.now() }]);
  make("projects/demo/b.jsonl", []);
  const run = (id: string, ...args: string[]) =>
    execFileSync(process.execPath, ["plugin/bin/stats.mjs", "--json", "--current", ...args], {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, CLAUDE_CONFIG_DIR: path.resolve(current, "../../.."), CLAUDE_SESSION_ID: id },
    });
  assert.equal(JSON.parse(run("a", "--today")).days[0].sessions[0].file, "a.jsonl");
  assert.throws(() => run(""), /无法确定当前会话/);
  assert.throws(() => run("missing"), /未找到指定会话/);
  assert.throws(() => run("a", "--days", "0"), /天数/);
});
