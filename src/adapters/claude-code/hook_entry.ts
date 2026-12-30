#!/usr/bin/env node
// Claude Code hook adapter for deepseek-speedup: translates Claude hook payloads <-> core guard API.

import { hookLogPath, loadConfig, speedupEnv } from "../../core/config.ts";
import { recordHook } from "./telemetry.ts";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { dispatch } from "../../core/session.ts";
import type { Reminder } from "../../core/events.ts";
import type { JsonObject } from "../../core/types.ts";
import { detectModelFromEnv } from "./env.ts";
import { detectModelFromTranscript, updateTranscriptTurns } from "./transcript.ts";

const MODEL_EVENT_KEYS = ["model", "model_id", "modelName"] as const;

const hookStartedAt = Date.now();

function emit(obj: JsonObject): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function eventModel(event: JsonObject): string {
  for (const key of MODEL_EVENT_KEYS) {
    const val = event[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

export function main(): void {
  const hookName = process.argv[2];
  if (!hookName) process.exit(0);
  let raw = "";
  try {
    raw = fs.readFileSync(0, "utf8").trim();
  } catch {
    raw = "";
  }
  let event: JsonObject = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) event = parsed;
    } catch {
      event = {};
    }
  }

  const cfg = loadConfig();
  const sid = typeof event.session_id === "string" ? event.session_id : "";
  const toolName = typeof event.tool_name === "string" ? event.tool_name : "";
  const cwd = typeof event.cwd === "string" ? event.cwd : undefined;
  const reminders: Reminder[] = [];
  const result = dispatch({
    onReminder: (kind) => reminders.push(kind),
    hook: hookName,
    session: sid,
    resumed: event.source === "resume",
    config: cfg,
    model: eventModel(event),
    transcript: () => detectModelFromTranscript(event.transcript_path),
    env: detectModelFromEnv(),
    toolName,
    cwd,
    toolInput: event.tool_input,
    callId: typeof event.tool_use_id === "string" ? event.tool_use_id : undefined,
    toolResponse: event.error ?? event.tool_response,
    interrupted: event.is_interrupt === true,
    resolveTurns: (state) => updateTranscriptTurns(event.transcript_path, state),
  });
  const logPath = result.active ? hookLogPath(cfg) : speedupEnv("HOOK_LOG");
  recordHook(logPath, hookStartedAt, hookName, event, result, reminders);
  if (result.decision === "block") {
    emit({
      hookSpecificOutput: {
        hookEventName: hookName,
        permissionDecision: "deny",
        permissionDecisionReason: result.reason,
      },
    });
  } else if (result.context) {
    let additionalContext = result.context;
    if (reminders.includes("checkpoint"))
      additionalContext += " 可用 /deepseek-speedup:checkpoint 写入 ≤30 行 STATE.md，再按需 /clear。";
    emit({ hookSpecificOutput: { hookEventName: hookName, additionalContext } });
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
