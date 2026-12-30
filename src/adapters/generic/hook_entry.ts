#!/usr/bin/env node
// Neutral JSON adapter: lets any Harness call deepseek-speedup over stdin/stdout without knowing Claude specifics.

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadConfig, speedupEnv } from "../../core/config.ts";
import { dispatch } from "../../core/session.ts";
import type { JsonObject } from "../../core/types.ts";

/**
 * 输入（stdin JSON）：
 * {
 *   "hook": "SessionStart" | "PreToolUse" | "PostToolUse" | "PostToolUseFailure",
 *   "session_id": "会话 ID",
 *   "model": "deepseek-flash",          // 当前模型（可省略，回退到 transcript_model / state / 环境变量）
 *   "transcript_model": "...",          // 可选，由 Harness 从对话日志解析出的最新模型
 *   "tool_name": "read_file",           // Pre/PostToolUse 必填
 *   "tool_input": { ... },              // Pre/PostToolUse 必填
 *   "cwd": "/repo",                     // 可选
 *   "tool_response": { ... } | "...",   // PostToolUse 可选（用于报错指纹）
 *   "turns": 12                         // PostToolUse 可选，当前会话累计 API 轮数
 * }
 *
 * 输出（stdout JSON）：
 * { "active": boolean, "decision"?: "allow" | "block", "reason"?: string, "context"?: string }
 */
function emit(obj: JsonObject): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function envModel(): string {
  const model = speedupEnv("MODEL")?.trim();
  if (model) return model;
  for (const key of ["DEEPSEEK_MODEL", "MODEL"]) {
    const val = (process.env[key] ?? "").trim();
    if (val) return val;
  }
  return "";
}

export function handleEvent(event: JsonObject): JsonObject {
  const hook = typeof event.hook === "string" ? event.hook : "";
  return {
    ...dispatch({
      hook,
      config: loadConfig(),
      session: typeof event.session_id === "string" && event.session_id ? "generic:" + event.session_id : "",
      model: typeof event.model === "string" ? event.model : "",
      transcript: () => (typeof event.transcript_model === "string" ? event.transcript_model : ""),
      env: envModel(),
      toolName: typeof event.tool_name === "string" ? event.tool_name : "",
      toolInput: event.tool_input,
      callId: typeof event.tool_use_id === "string" ? event.tool_use_id : undefined,
      cwd: typeof event.cwd === "string" ? event.cwd : undefined,
      toolResponse: event.error ?? event.tool_response,
      interrupted: event.is_interrupt === true,
      resolveTurns: () => (typeof event.turns === "number" ? event.turns : 0),
    }),
  };
}

function main(): void {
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
      emit({ active: false, error: "invalid JSON input" });
      return;
    }
  }
  emit(handleEvent(event));
}

const isMain =
  typeof process.argv[1] === "string" &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
