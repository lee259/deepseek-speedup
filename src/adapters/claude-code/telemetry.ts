import fs from "node:fs";
import type { Reminder } from "../../core/events.ts";
import type { Result } from "../../core/session.ts";
import type { JsonObject } from "../../core/types.ts";

export function recordHook(
  logPath: string | undefined,
  started: number,
  hook: string,
  event: JsonObject,
  result: Result,
  kinds: Reminder[],
) {
  if (!logPath) return;
  const ts = Date.now();
  const record = {
    ts,
    dur_ms: ts - started,
    ppid: process.ppid,
    hook,
    sid: typeof event.session_id === "string" ? event.session_id : "",
    tool: typeof event.tool_name === "string" ? event.tool_name : "",
    callId: typeof event.tool_use_id === "string" ? event.tool_use_id : undefined,
    tool_ms: typeof event.duration_ms === "number" ? event.duration_ms : undefined,
    active: result.active,
    blocked: result.decision === "block",
    kinds,
    reminder: kinds.length > 0,
    exploration: kinds.includes("classic"),
  };
  try {
    fs.appendFileSync(logPath, JSON.stringify(record) + "\n", { mode: 0o600 });
  } catch {
    // Optional diagnostics must not change tool decisions.
  }
}
