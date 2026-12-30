import { localDay } from "./stats-days.ts";
import fs from "node:fs";

function emptyLog() {
  return {
    counts: {
      active: 0,
      blocked: 0,
      reminders: 0,
      failures: 0,
      max_tool_ms: 0,
      exploration: 0 as number | null,
    },
    inactive: 0,
    durations: [] as number[],
    slowest_tool: null as string | null,
    kinds: { classic: 0, recursive: 0, failure: 0, checkpoint: 0, unknown: 0 },
  };
}

type Log = ReturnType<typeof emptyLog>;

function add(log: Log, e: Record<string, unknown>) {
  if (typeof e.dur_ms === "number" && e.dur_ms >= 0) log.durations.push(e.dur_ms);
  if (!e.active) {
    log.inactive++;
    return;
  }
  const c = log.counts;
  c.active++;
  if (e.blocked) c.blocked++;
  if (e.reminder) {
    c.reminders++;
    if (typeof e.exploration !== "boolean") c.exploration = null;
    else if (e.exploration && c.exploration !== null) c.exploration++;
    let known = false;
    for (const k of ["classic", "recursive", "failure", "checkpoint"] as const) {
      if ((Array.isArray(e.kinds) && e.kinds.includes(k)) || (k === "classic" && e.exploration === true)) {
        log.kinds[k]++;
        known = true;
      }
    }
    if (!known) log.kinds.unknown++;
  }
  if (e.hook === "PostToolUseFailure") c.failures++;
  if (typeof e.tool_ms === "number" && e.tool_ms >= c.max_tool_ms) {
    c.max_tool_ms = e.tool_ms;
    log.slowest_tool = typeof e.tool === "string" ? e.tool : null;
  }
}

// Build once per invocation. Keep only counters, never tool arguments or output.
export function indexHooks(file?: string, daily = false) {
  const logs = new Map<string, Log>();
  let unavailable: "disabled" | "unreadable" | "unmatched" = "disabled";
  if (file) {
    try {
      for (const line of fs.readFileSync(file, "utf8").split("\n")) {
        let e: Record<string, unknown>;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof e?.sid !== "string" || !e.sid) continue;
        if (daily && typeof e.ts !== "number") continue;
        const key = daily ? localDay(Number(e.ts)) + ":" + e.sid : e.sid;
        const log = logs.get(key) ?? emptyLog();
        add(log, e);
        logs.set(key, log);
      }
      unavailable = "unmatched";
    } catch {
      unavailable = "unreadable";
    }
  }
  return (sid: string, day?: string) => {
    const log = logs.get(day ? day + ":" + sid : sid);
    if (!log) return { hooks: null, hook_status: unavailable, hook_details: null };
    const { counts, durations, ...other } = log;
    durations.sort((a, b) => a - b);
    return {
      hooks: counts,
      hook_status: counts.active ? ("active" as const) : ("inactive" as const),
      hook_details: {
        ...other,
        timed: durations.length,
        total_ms: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
        p90_ms: durations[Math.ceil(durations.length * 0.9) - 1] ?? null,
      },
    };
  };
}
export function hookStats(file: string, sid: string) {
  return indexHooks(file)(sid).hooks;
}
