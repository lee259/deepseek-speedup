import { reminderHome } from "./reminder-fixture.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { statePathFor } from "../src/core/state.ts";
import { analyzeJsonl, hookStats } from "../src/adapters/claude-code/stats.ts";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK_ENTRY =
  process.env.SPEEDUP_TEST_SOURCE === "1"
    ? path.join(SCRIPTS_DIR, "..", "src", "adapters", "claude-code", "hook_entry.ts")
    : path.join(SCRIPTS_DIR, "..", "plugin", "hooks", "entry.mjs");

const MODEL_ENV_KEYS = [
  "ANTHROPIC_MODEL",
  "CLAUDE_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL",
  "ANTHROPIC_DEFAULT_OPUS_MODEL",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "CLAUDE_EFFORT",
  "DEEPSEEK_SPEEDUP_RO_STRATEGY",
];

// biome-ignore lint/suspicious/noExplicitAny: fixture exercises multiple host payload shapes
type HookOut = Record<string, any> | null;

function runHook(
  hookName: string,
  payload: Record<string, unknown>,
  envExtra?: Record<string, string>,
): { code: number; out: HookOut } {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: reminderHome, DEEPSEEK_SPEEDUP_ALL_MODELS: "0" };
  for (const key of MODEL_ENV_KEYS) delete env[key];
  if (envExtra) Object.assign(env, envExtra);
  const proc = spawnSync(process.execPath, [HOOK_ENTRY, hookName], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
  assert.equal(proc.status, 0, proc.stderr);
  const out = proc.stdout.trim();
  return { code: proc.status ?? 1, out: out ? JSON.parse(out) : null };
}

type Ctx = {
  sid: string;
  tmpDir: string;
  tmpFile: string;
  extraFiles: string[];
};

function setup(): Ctx {
  const sid = `test_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deepseek_speedup_test_"));
  const tmpFile = path.join(tmpDir, "sample.ts");
  fs.writeFileSync(tmpFile, "export const x = 1;\n");
  return { sid, tmpDir, tmpFile, extraFiles: [] };
}

function cleanup(ctx: Ctx): void {
  for (const f of [ctx.tmpDir, ...ctx.extraFiles, statePathFor(ctx.sid)]) {
    fs.rmSync(f, { recursive: true, force: true });
  }
}

function makeTranscript(ctx: Ctx, models: string[]): string {
  const p = path.join(ctx.tmpDir, `transcript_${Math.random().toString(36).slice(2, 8)}.jsonl`);
  const lines = models.map((model, i) =>
    JSON.stringify({
      type: "assistant",
      message: { id: `msg_${i}`, model, content: [{ type: "text", text: "ok" }] },
    }),
  );
  fs.writeFileSync(p, `${lines.join("\n")}\n`);
  ctx.extraFiles.push(p);
  return p;
}

test("duplicate read blocked then allowed after edit", () => {
  const ctx = setup();
  try {
    const evRead = {
      session_id: ctx.sid,
      model: "provider/deepseek-flash[1m]",
      tool_name: "Read",
      tool_input: { file_path: ctx.tmpFile },
    };
    const r1 = runHook("PreToolUse", evRead);
    assert.equal(r1.code, 0);
    assert.equal(r1.out, null);

    assert.equal(runHook("PreToolUse", evRead).out, null);
    runHook("PostToolUse", evRead);
    const r2 = runHook("PreToolUse", evRead);
    assert.equal(r2.code, 0);
    assert.ok(r2.out);
    assert.equal(r2.out.hookSpecificOutput.permissionDecision, "deny");

    runHook("PostToolUse", {
      session_id: ctx.sid,
      model: "provider/deepseek-flash[1m]",
      tool_name: "Edit",
      tool_input: { file_path: ctx.tmpFile },
    });

    const r3 = runHook("PreToolUse", evRead);
    assert.equal(r3.code, 0);
    assert.equal(r3.out, null);
  } finally {
    cleanup(ctx);
  }
});

test("readonly streak triggers nudge", () => {
  const ctx = setup();
  try {
    for (let i = 1; i <= 5; i++) {
      const r = runHook(
        "PreToolUse",
        {
          session_id: ctx.sid,
          model: "deepseek-flash",
          tool_name: "Grep",
          tool_input: { pattern: `sym_${i}` },
        },
        { DEEPSEEK_SPEEDUP_RO_LIMIT: "5" },
      );
      assert.equal(r.code, 0);
      if (i < 5) {
        assert.equal(r.out, null);
      } else {
        assert.ok(r.out);
        assert.match(r.out.hookSpecificOutput.additionalContext, /5 次只读探索/);
      }
    }
  } finally {
    cleanup(ctx);
  }
});

test("non-deepseek model skipped", () => {
  const ctx = setup();
  try {
    const ev = {
      session_id: ctx.sid,
      model: "claude-opus-5-6",
      tool_name: "Read",
      tool_input: { file_path: ctx.tmpFile },
    };
    runHook("PreToolUse", ev);
    const r2 = runHook("PreToolUse", ev);
    assert.equal(r2.code, 0);
    assert.equal(r2.out, null);
  } finally {
    cleanup(ctx);
  }
});

test("flash-only activation", () => {
  const ctx = setup();
  const extraSids: string[] = [];
  try {
    const activeModels = ["provider/deepseek-flash[1m]", "openrouter/deepseek/deepseek-v4.1-flash-1214"];
    const inactiveModels = [
      "deepseek-v4-pro",
      "deepseek-r1",
      "deepseek-reasoner",
      "gemini-3.8-flash",
      "claude-sonnet-5-5",
    ];
    activeModels.forEach((model, idx) => {
      const sid = `${ctx.sid}_a${idx}`;
      extraSids.push(statePathFor(sid));
      const ev = { session_id: sid, model, tool_name: "Read", tool_input: { file_path: ctx.tmpFile } };
      runHook("PreToolUse", ev);
      runHook("PostToolUse", ev);
      const r = runHook("PreToolUse", ev);
      assert.ok(r.out, `${model} should activate`);
      assert.equal(r.out.hookSpecificOutput.permissionDecision, "deny");
    });
    inactiveModels.forEach((model, idx) => {
      const sid = `${ctx.sid}_i${idx}`;
      extraSids.push(statePathFor(sid));
      const ev = { session_id: sid, model, tool_name: "Read", tool_input: { file_path: ctx.tmpFile } };
      runHook("PreToolUse", ev);
      runHook("PostToolUse", ev);
      const r = runHook("PreToolUse", ev);
      assert.equal(r.out, null, `${model} must NOT activate`);
    });
  } finally {
    for (const p of extraSids) fs.rmSync(p, { force: true });
    cleanup(ctx);
  }
});

test("unknown model fails closed", () => {
  const ctx = setup();
  try {
    const ev = { session_id: ctx.sid, tool_name: "Read", tool_input: { file_path: ctx.tmpFile } };
    assert.equal(runHook("PreToolUse", ev).out, null);
    assert.equal(runHook("PreToolUse", ev).out, null);
    assert.equal(runHook("SessionStart", { session_id: ctx.sid }).out, null);
  } finally {
    cleanup(ctx);
  }
});

test("session start persists model for later hooks", () => {
  const ctx = setup();
  try {
    const start = runHook("SessionStart", { session_id: ctx.sid, model: "provider/deepseek-flash[1m]" });
    assert.ok(start.out);
    assert.match(start.out.hookSpecificOutput.additionalContext, /deepseek-tuner 已启用/);

    const ev = { session_id: ctx.sid, tool_name: "Read", tool_input: { file_path: ctx.tmpFile } };
    assert.equal(runHook("PreToolUse", ev).out, null);
    runHook("PostToolUse", ev);
    const r2 = runHook("PreToolUse", ev);
    assert.ok(r2.out);
    assert.equal(r2.out.hookSpecificOutput.permissionDecision, "deny");
  } finally {
    cleanup(ctx);
  }
});

test("transcript model detection follows model switch", () => {
  const ctx = setup();
  try {
    const transcript = makeTranscript(ctx, ["claude-opus-5-6"]);
    const ev = {
      session_id: ctx.sid,
      transcript_path: transcript,
      tool_name: "Read",
      tool_input: { file_path: ctx.tmpFile },
    };
    runHook("PreToolUse", ev);
    assert.equal(runHook("PreToolUse", ev).out, null, "claude transcript must not activate");

    fs.appendFileSync(
      transcript,
      `${JSON.stringify({
        type: "assistant",
        message: { id: "msg_switched", model: "openrouter/deepseek/deepseek-v4.1-flash-1214" },
      })}\n`,
    );
    runHook("PreToolUse", ev);
    runHook("PostToolUse", ev);
    const r2 = runHook("PreToolUse", ev);
    assert.ok(r2.out);
    assert.equal(r2.out.hookSpecificOutput.permissionDecision, "deny");
  } finally {
    cleanup(ctx);
  }
});

test("legacy detailed and effort inputs cannot change the classic prompt", () => {
  const ctx = setup();
  try {
    const dir = path.join(ctx.tmpDir, ".deepseek-speedup");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ detailed_enabled: true }));
    const event = { session_id: ctx.sid, model: "deepseek-flash" };
    const start = (effort: string) =>
      runHook("SessionStart", event, { HOME: ctx.tmpDir, CLAUDE_EFFORT: effort }).out?.hookSpecificOutput
        .additionalContext;
    assert.equal(start("low"), start("high"));
    assert.match(start("medium"), /deepseek-tuner 已启用/);
    assert.doesNotMatch(start("medium"), /effort|推理强度|\n/);
  } finally {
    cleanup(ctx);
  }
});

test("edit-test thrashing triggers escalation hint", () => {
  const ctx = setup();
  try {
    const failEv = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Bash",
      tool_input: { command: "npx vitest run" },
      tool_response: {
        exitCode: 1,
        stdout: "FAIL src/foo.test.ts\nAssertionError: expected true to be false\n",
      },
    };
    const r1 = runHook("PostToolUse", failEv);
    assert.equal(r1.code, 0);
    assert.equal(r1.out, null);

    const r2 = runHook("PostToolUse", failEv);
    assert.equal(r2.code, 0);
    assert.ok(r2.out);
    assert.match(r2.out.hookSpecificOutput.additionalContext, /振荡提醒/);

    const passEv = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Bash",
      tool_input: { command: "npx vitest run" },
      tool_response: { exitCode: 0, stdout: "Tests  10 passed (10)\n" },
    };
    const r3 = runHook("PostToolUse", passEv);
    assert.equal(r3.code, 0);
    assert.equal(r3.out, null);
  } finally {
    cleanup(ctx);
  }
});

test("classic restarts the countdown after any successful Bash command", () => {
  const ctx = setup();
  try {
    const env = { DEEPSEEK_SPEEDUP_RO_LIMIT: "4" };
    const base = { session_id: ctx.sid, model: "deepseek-flash" };
    function grep(i: number) {
      return runHook("PreToolUse", { ...base, tool_name: "Grep", tool_input: { pattern: `p${i}` } }, env).out;
    }
    for (const command of ["ls -la", "pnpm build"]) {
      assert.equal(grep(1), null);
      assert.equal(grep(2), null);
      runHook("PostToolUse", { ...base, tool_name: "Bash", tool_input: { command } }, env);
      for (let i = 3; i <= 5; i++) assert.equal(grep(i), null);
      assert.match(grep(6)?.hookSpecificOutput.additionalContext, /4 次只读探索/);
    }
  } finally {
    cleanup(ctx);
  }
});

test("readonly bash remains retryable after edit", () => {
  const ctx = setup();
  try {
    const ev = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Bash",
      tool_input: { command: "git status" },
    };
    assert.equal(runHook("PreToolUse", ev).out, null);
    runHook("PostToolUse", ev);
    runHook("PostToolUse", { ...ev, tool_name: "Edit", tool_input: { file_path: ctx.tmpFile } });
    const r2 = runHook("PreToolUse", ev);
    assert.equal(r2.out, null);
  } finally {
    cleanup(ctx);
  }
});

test("grep without path invalidated after edit", () => {
  const ctx = setup();
  try {
    const evGrep = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Grep",
      tool_input: { pattern: "export const" },
    };
    assert.equal(runHook("PreToolUse", evGrep).out, null);
    runHook("PostToolUse", {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Edit",
      tool_input: { file_path: ctx.tmpFile },
    });
    assert.equal(runHook("PreToolUse", evGrep).out, null, "path-less Grep must be re-allowed after an edit");
  } finally {
    cleanup(ctx);
  }
});

test("checkpoint reminder at turn limit", () => {
  const ctx = setup();
  try {
    const transcript = makeTranscript(ctx, Array(12).fill("deepseek-flash"));
    const evEdit = {
      session_id: ctx.sid,
      transcript_path: transcript,
      tool_name: "Edit",
      tool_input: { file_path: ctx.tmpFile },
    };
    const r1 = runHook("PostToolUse", evEdit);
    assert.ok(r1.out);
    const msg = r1.out.hookSpecificOutput.additionalContext;
    assert.match(msg, /断点提醒/);
    assert.match(msg, /12 轮/);
    assert.match(msg, /STATE\.md/);

    assert.equal(runHook("PostToolUse", evEdit).out, null);
  } finally {
    cleanup(ctx);
  }
});

test("stats analyzer", () => {
  const ctx = setup();
  const sample = path.join(ctx.tmpDir, "sample.jsonl");
  const lines = [
    JSON.stringify({ type: "system", subtype: "init", model: "provider/deepseek-flash[1m]" }),
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "thinking", thinking: "abc".repeat(100) },
          { type: "tool_use", name: "Read", input: { file_path: "a.ts" } },
        ],
      },
    }),
    JSON.stringify({
      type: "result",
      duration_ms: 10000,
      num_turns: 2,
      usage: {
        output_tokens: 1000,
        output_tokens_details: { thinking_tokens: 800 },
        cache_read_input_tokens: 5000,
        input_tokens: 1000,
      },
    }),
  ];
  fs.writeFileSync(sample, lines.join("\n"));
  try {
    const res = analyzeJsonl(sample);
    assert.equal(res.duration_s, 10.0);
    assert.equal(res.duration_source, "result");
    assert.equal(res.thinking_ratio_pct, 80.0);
    assert.equal(res.effective_non_thinking_tps, 20.0);
    assert.equal(res.max_parallel_batch, 1);
  } finally {
    cleanup(ctx);
  }
});

test("stats analyzer: no result event falls back to event timestamps", () => {
  const ctx = setup();
  const sample = path.join(ctx.tmpDir, "timedout.jsonl");
  const lines = [
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-25T08:00:00.000Z",
      message: { role: "user", content: "review this module" },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-25T08:02:30.000Z",
      message: {
        id: "msg_1",
        model: "provider/deepseek-flash[1m]",
        usage: { output_tokens: 900, output_tokens_details: { thinking_tokens: 600 } },
        content: [{ type: "thinking", thinking: "abc".repeat(50) }],
      },
    }),
  ];
  fs.writeFileSync(sample, lines.join("\n"));
  try {
    const res = analyzeJsonl(sample);
    assert.equal(res.duration_s, 150);
    assert.equal(res.duration_source, "timestamps");
    assert.equal(res.thinking_ratio_pct, 66.7);
    assert.equal(res.effective_non_thinking_tps, 2);
  } finally {
    cleanup(ctx);
  }
});

test("failed reads and concurrent edits do not create a cache hit", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const ev = {
    session_id: ctx.sid,
    model: "deepseek-flash",
    tool_name: "Read",
    tool_input: { file_path: ctx.tmpFile },
  };
  runHook("PreToolUse", ev);
  runHook("PostToolUseFailure", { ...ev, error: "read failed" });
  assert.equal(runHook("PreToolUse", ev).out, null);
  fs.appendFileSync(ctx.tmpFile, "changed");
  runHook("PostToolUse", ev);
  assert.equal(runHook("PreToolUse", ev).out, null);
});

test("failure hook reports repeated errors and read-only checkpoints", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const ev = {
    session_id: ctx.sid,
    model: "deepseek-flash",
    tool_name: "Bash",
    tool_input: { command: "pnpm test" },
    error: "Exit code 1\nFAIL example",
  };
  runHook("PostToolUseFailure", ev);
  const r = runHook("PostToolUseFailure", ev).out?.hookSpecificOutput;
  assert.equal(r.hookEventName, "PostToolUseFailure");
  assert.match(r.additionalContext, /振荡提醒/);
  const transcript_path = makeTranscript(ctx, Array(12).fill(ev.model));
  assert.match(
    runHook("PostToolUse", { ...ev, tool_name: "Read", transcript_path }).out?.hookSpecificOutput
      .additionalContext,
    /断点提醒/,
  );
});

test("parallel pre hooks preserve all distinct calls", async (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const { spawn } = await import("node:child_process");
  await Promise.all(
    Array.from(
      { length: 12 },
      (_, i) =>
        new Promise<void>((resolve, reject) => {
          const child = spawn(process.execPath, [HOOK_ENTRY, "PreToolUse"], {
            env: { ...process.env, HOME: ctx.tmpDir, DEEPSEEK_SPEEDUP_DISABLED: "0" },
          });
          child.on("close", (code) => (code === 0 ? resolve() : reject(Error(String(code)))));
          child.stdin.end(
            JSON.stringify({
              session_id: ctx.sid,
              model: "deepseek-flash",
              tool_name: "Grep",
              tool_input: { pattern: String(i) },
            }),
          );
        }),
    ),
  );
  assert.equal(JSON.parse(fs.readFileSync(statePathFor(ctx.sid), "utf8")).ro_streak, 12);
});

test("log stats join by session, skip partial records", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  fs.writeFileSync(
    ctx.tmpFile,
    [
      JSON.stringify({ sid: "x", active: true, tool_ms: 70 }),
      JSON.stringify({ sid: ctx.sid, active: true, blocked: true }),
      JSON.stringify({ sid: ctx.sid, active: true, hook: "PostToolUseFailure", reminder: true, tool_ms: 15 }),
      "{",
    ].join("\n"),
  );
  assert.deepEqual(hookStats(ctx.tmpFile, ctx.sid), {
    active: 2,
    blocked: 1,
    reminders: 1,
    exploration: null,
    failures: 1,
    max_tool_ms: 15,
  });
  assert.equal(hookStats(ctx.tmpFile, "absent"), null);
  fs.writeFileSync(
    ctx.tmpFile,
    JSON.stringify({ sid: ctx.sid, active: true, reminder: true, exploration: true }),
  );
  assert.equal(hookStats(ctx.tmpFile, ctx.sid)?.exploration, 1);
});

test("symlink entry and stale model transition", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const alias = path.join(ctx.tmpDir, "alias.ts");
  fs.symlinkSync(HOOK_ENTRY, alias);
  const e = {
    session_id: ctx.sid,
    model: "deepseek-flash",
    tool_name: "Read",
    tool_input: { file_path: ctx.tmpFile },
  };
  const start = spawnSync(process.execPath, [alias, "SessionStart"], {
    input: JSON.stringify(e),
    encoding: "utf8",
  });
  assert.match(start.stdout, /执行效率约束/);
  runHook("PreToolUse", e);
  runHook("PostToolUse", e);
  runHook("PreToolUse", { ...e, model: "claude" });
  assert.equal(
    runHook("PreToolUse", { ...e, model: undefined }, { ANTHROPIC_MODEL: "deepseek-flash" }).out,
    null,
  );
  assert.equal(JSON.parse(fs.readFileSync(statePathFor(ctx.sid), "utf8")).model, "claude");
});

test("configured defaults alone cannot turn on a new session", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const env = { ANTHROPIC_DEFAULT_SONNET_MODEL: "deepseek-flash", DEEPSEEK_SPEEDUP_ALL_MODELS: "1" };
  assert.equal(runHook("SessionStart", { session_id: ctx.sid }, env).out, null);
});

test("Speedup reads legacy settings, writes only the new path, and prioritizes new overrides", (t) => {
  const ctx = setup();
  t.after(() => cleanup(ctx));
  const legacy = path.join(ctx.tmpDir, ".deepseek-tuner");
  fs.mkdirSync(legacy);
  const oldFile = path.join(legacy, "config.json");
  fs.writeFileSync(oldFile, '{"ro_limit":9}');
  const config = path.resolve("src/cli/config.ts");
  const run = (args: string[], vars: Record<string, string> = {}) => {
    const p = spawnSync(process.execPath, [config, ...args], {
      encoding: "utf8",
      env: { HOME: ctx.tmpDir, ...vars },
    });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout).ro_limit;
  };
  assert.equal(run([]), 9);
  assert.equal(run(["--ro-limit", "7"]), 7);
  assert.equal(run([]), 7);
  assert.equal(JSON.parse(fs.readFileSync(oldFile, "utf8")).ro_limit, 9);
  assert.equal(run([], { DEEPSEEK_TUNER_RO_LIMIT: "4" }), 4);
  assert.equal(run([], { DEEPSEEK_TUNER_RO_LIMIT: "4", DEEPSEEK_SPEEDUP_RO_LIMIT: "6" }), 6);
});

test("removed strategy override leaves classic reminders on PreToolUse", () => {
  const ctx = setup();
  try {
    const env = {
      HOME: ctx.tmpDir,
      DEEPSEEK_SPEEDUP_RO_STRATEGY: "adaptive",
      DEEPSEEK_SPEEDUP_RO_LIMIT: "5",
    };
    for (let i = 0; i < 5; i++) {
      const event = {
        session_id: ctx.sid,
        model: "provider/deepseek-flash",
        tool_name: "Grep",
        tool_use_id: String(i),
        tool_input: { pattern: String(i) },
      };
      const pre = runHook("PreToolUse", event, env).out;
      if (i < 4) assert.equal(pre, null);
      else assert.match(pre?.hookSpecificOutput.additionalContext, /连续执行 5 次/);
      assert.equal(runHook("PostToolUse", { ...event, tool_response: { filenames: [] } }, env).out, null);
    }
  } finally {
    cleanup(ctx);
  }
});

test("strategy CLI validates and persists only supported modes", () => {
  const ctx = setup();
  try {
    const run = (args: string[]) =>
      spawnSync(process.execPath, [path.join(SCRIPTS_DIR, "../src/cli/config.ts"), ...args], {
        encoding: "utf8",
        env: { HOME: ctx.tmpDir },
      });
    assert.equal(JSON.parse(run([]).stdout).exploration_enabled, true);
    const effective = () => JSON.parse(run(["--effective"]).stdout);
    assert.equal(effective().failure, "repeated");
    assert.equal(effective().interval, 5);
    assert.equal(run(["--no-prompt", "--ro-limit", "5x"]).status, 2);
    assert.equal(effective().prompt, "legacy");
    assert.equal(run(["--ro-limit", "--disable"]).status, 2);
    assert.equal(effective().enabled, true);
    for (const flag of ["checkpoint", "failure", "exploration"]) {
      const key = flag + "_enabled";
      assert.equal(JSON.parse(run([]).stdout)[key], flag !== "checkpoint");
      assert.equal(run(["--" + flag]).status, 0);
      assert.equal(JSON.parse(run([]).stdout)[key], true);
      assert.equal(run(["--no-" + flag]).status, 0);
      assert.equal(JSON.parse(run([]).stdout)[key], false);
    }
    assert.doesNotMatch(run(["--help"]).stdout, /fixed|adaptive|checkpoint/);
    assert.match(run(["--help-advanced"]).stdout, /checkpoint/);
    for (const arg of ["--recursive", "--no-recursive", "--detailed", "--no-detailed"])
      assert.equal(run([arg]).status, 2);
    for (const mode of ["fixed", "adaptive", "classic", "off"]) {
      assert.equal(run(["--disable", "--ro-strategy", mode]).status, 2);
      assert.equal(effective().enabled, true);
    }
  } finally {
    cleanup(ctx);
  }
});

test("private local hook log records typed interventions without command text", () => {
  const ctx = setup();
  try {
    const dir = path.join(ctx.tmpDir, ".deepseek-speedup");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "config.json"), '{"hook_log":true,"ro_limit":1,"ro_strategy":"classic"}');
    runHook(
      "PreToolUse",
      {
        session_id: ctx.sid,
        model: "deepseek-flash",
        tool_name: "Grep",
        tool_use_id: "call_test",
        tool_input: { pattern: "privateTerm" },
      },
      { HOME: ctx.tmpDir },
    );
    const file = path.join(dir, "hooks.jsonl");
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(fs.statSync(file).mode & 0o077, 0);
    assert.ok(!raw.includes("privateTerm"));
    assert.deepEqual(JSON.parse(raw).kinds, ["classic"]);
    assert.equal(JSON.parse(raw).callId, "call_test");
    assert.equal(hookStats(file, ctx.sid)?.reminders, 1);
  } finally {
    cleanup(ctx);
  }
});

test("all installed Claude events use the tested prebuilt entry", () => {
  const { hooks } = JSON.parse(
    fs.readFileSync(new URL("../plugin/hooks/hooks.json", import.meta.url), "utf8"),
  );
  assert.equal(hooks.PreToolUse[0].matcher, "^(Read|Grep|Glob)$");
  for (const name of ["PostToolUse", "PostToolUseFailure"])
    assert.match("Bash", new RegExp(hooks[name][0].matcher));
  for (const event of ["SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: expanded by the host
    assert.equal(hooks[event][0].hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/hooks/entry.mjs" ' + event);
  }
});

test("model lookup skips partial and unrelated events at either end of a long tail", () => {
  const ctx = setup();
  try {
    const transcript = makeTranscript(ctx, ["claude-opus-5-6"]);
    fs.appendFileSync(
      transcript,
      JSON.stringify({ padding: "x".repeat(300000) }) +
        '\n{"type":"assistant","message":{"model":"deepseek-flash"}}\n' +
        '{"type":"user"}\nnull\n{"type":"assistant","message":{}}\n{"partial":',
    );
    const r = runHook(
      "PreToolUse",
      {
        session_id: ctx.sid,
        transcript_path: transcript,
        tool_name: "Grep",
        tool_input: { pattern: "test" },
      },
      { HOME: reminderHome, DEEPSEEK_SPEEDUP_RO_LIMIT: "1" },
    );
    assert.match(r.out?.hookSpecificOutput.additionalContext, /连续执行/);
  } finally {
    cleanup(ctx);
  }
});

test("resume preserves only checkpoint cooldown for the same model", () => {
  const ctx = setup();
  try {
    const model = "deepseek-flash";
    const base = { session_id: ctx.sid, model };
    const read = {
      ...base,
      transcript_path: makeTranscript(ctx, Array(12).fill(model)),
      tool_name: "Read",
      tool_input: { file_path: ctx.tmpFile },
    };
    const env = { HOME: reminderHome };
    const post = (turns: number) =>
      runHook(
        "PostToolUse",
        {
          ...read,
          transcript_path: makeTranscript(ctx, Array(turns).fill(model)),
        },
        env,
      ).out?.hookSpecificOutput.additionalContext;
    runHook("PreToolUse", read, env);
    assert.match(post(12), /断点提醒/);
    runHook("SessionStart", { ...base, source: "resume" }, env);
    assert.equal(runHook("PreToolUse", read, env).out, null);
    assert.equal(post(51), undefined);
    assert.match(post(52), /断点提醒/);
    runHook("SessionStart", { ...base, source: "resume", model: "deepseek-v4-flash" }, env);
    assert.equal(
      JSON.parse(fs.readFileSync(statePathFor(ctx.sid), "utf8")).last_checkpoint_nudge_turn,
      undefined,
    );
    assert.match(post(55), /断点提醒/);
    runHook("SessionStart", { ...base, source: "clear" }, env);
    assert.match(post(56), /断点提醒/);
  } finally {
    cleanup(ctx);
  }
});

test("old off setting disables exploration and failure but now uses persistent duplicates", () => {
  const ctx = setup();
  try {
    const env = { HOME: ctx.tmpDir };
    const dir = path.join(ctx.tmpDir, ".deepseek-speedup");
    fs.mkdirSync(dir);
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({ ro_strategy: "off", failure_enabled: null }),
    );
    for (let i = 0; i < 6; i++)
      assert.equal(
        runHook(
          "PreToolUse",
          { session_id: ctx.sid, model: "deepseek-flash", tool_name: "Grep", tool_input: { pattern: "x" } },
          env,
        ).out,
        null,
      );
    const base = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      transcript_path: makeTranscript(ctx, Array(14).fill("deepseek-flash")),
    };
    const brief = runHook("SessionStart", base, env).out?.hookSpecificOutput.additionalContext;
    assert.match(brief, /优先采用最简单可行方案/);
    assert.doesNotMatch(brief, /effort 提醒|按输入独立推导/);
    for (let i = 0; i < 6; i++) {
      const event = { ...base, tool_name: "Bash", tool_input: { command: "grep -R x ." } };
      assert.equal(runHook("PreToolUse", event, env).out, null);
      assert.equal(runHook("PostToolUseFailure", { ...event, error: "same error" }, env).out, null);
    }
    const read = { ...base, tool_name: "Read", tool_input: { file_path: ctx.tmpFile } };
    assert.equal(runHook("PreToolUse", read, env).out, null);
    assert.equal(runHook("PostToolUse", read, env).out, null);
    assert.equal(runHook("PreToolUse", read, env).out?.hookSpecificOutput.permissionDecision, "deny");
    assert.equal(runHook("PreToolUse", read, env).out?.hookSpecificOutput.permissionDecision, "deny");
  } finally {
    cleanup(ctx);
  }
});

test("classic counts only Read/Glob/Grep, blocks repeats and resets after Bash", () => {
  const ctx = setup();
  try {
    const env = { HOME: ctx.tmpDir };
    const base = { session_id: ctx.sid, model: "deepseek-flash" };
    const call = (hook: string, tool: string, input: object, output = "") =>
      runHook(hook, { ...base, tool_name: tool, tool_input: input, tool_response: output }, env).out
        ?.hookSpecificOutput;
    assert.match(
      runHook("SessionStart", base, env).out?.hookSpecificOutput.additionalContext,
      /deepseek-tuner 已启用/,
    );
    const read = { file_path: ctx.tmpFile };
    assert.equal(call("PreToolUse", "Read", read), undefined);
    call("PostToolUse", "Read", read);
    assert.equal(call("PreToolUse", "Read", read).permissionDecision, "deny");
    fs.appendFileSync(ctx.tmpFile, "// changed\n");
    assert.equal(call("PreToolUse", "Read", read), undefined);
    call("PostToolUse", "Read", read);
    for (let n = 3; n <= 10; n++) {
      const tool = n % 2 ? "Grep" : "Glob";
      const input = { pattern: String(n) };
      const result = call("PreToolUse", tool, input);
      assert.equal(
        result?.additionalContext,
        n % 5
          ? undefined
          : `你已连续执行 ${n} 次只读探索，当前上下文已经足够推进。请停止继续扩大搜索，直接执行下一步具体修改或输出最终结论。`,
      );
      call("PostToolUse", tool, input);
    }
    assert.equal(call("PreToolUse", "Grep", { pattern: "3" }), undefined);
    call("PostToolUse", "Bash", { command: "ls" });
    assert.equal(call("PreToolUse", "Grep", { pattern: "3" }), undefined);
    assert.equal(JSON.parse(fs.readFileSync(statePathFor(ctx.sid), "utf8")).ro_streak, 1);
    for (let n = 1; n <= 3; n++) {
      const response = call("PostToolUse", "Bash", { command: "test" + n }, "FAIL suite " + n + "ms");
      if (n === 1) assert.equal(response, undefined);
      else assert.match(response.additionalContext, new RegExp("连续出现 " + n + " 次"));
    }
  } finally {
    cleanup(ctx);
  }
});

test("classic counts actual PostToolUseFailure events and respects interrupts and opt-out", () => {
  const ctx = setup();
  try {
    const env = { HOME: ctx.tmpDir };
    const base = {
      session_id: ctx.sid,
      model: "deepseek-flash",
      tool_name: "Bash",
      tool_input: { command: "npm test" },
      error: "Error: suite failed",
    };
    const fail = (is_interrupt = false) =>
      runHook("PostToolUseFailure", { ...base, is_interrupt }, env).out?.hookSpecificOutput;
    assert.equal(fail(), undefined);
    assert.match(fail().additionalContext, /连续出现 2 次/);
    assert.match(fail().additionalContext, /连续出现 3 次/);
    assert.equal(fail(true), undefined);
    assert.equal(fail(), undefined);

    const config = path.join(ctx.tmpDir, ".deepseek-speedup", "config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ ro_strategy: "classic", failure_enabled: false }));
    assert.match(fail().additionalContext, /连续出现 2 次/);
    const cli = (...args: string[]) => {
      const r = spawnSync(process.execPath, [path.join(SCRIPTS_DIR, "../src/cli/config.ts"), ...args], {
        encoding: "utf8",
        env,
      });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(fs.readFileSync(config, "utf8"));
    };
    const disabled = cli("--no-failure", "--no-prompt", "--no-duplicates");
    assert.equal(disabled.failure_enabled, false);
    assert.equal(disabled.block_duplicate_reads, false);
    assert.equal(disabled.inject_efficiency_prompt, false);
    assert.equal(fail(), undefined);
    assert.equal(fail(), undefined);
    assert.equal(cli("--auto-failure", "--prompt", "--duplicates").failure_enabled, true);
    assert.equal(fail(), undefined);
    assert.match(fail().additionalContext, /连续出现 2 次/);
  } finally {
    cleanup(ctx);
  }
});
