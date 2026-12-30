import type { SessionStats } from "./stats.ts";

export function localDay(ms: number) {
  const date = new Date(ms);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

export function recentDays(n: number, now = new Date()) {
  return Array.from({ length: n }, (_, i) =>
    localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i + 1 - n).getTime()),
  );
}

// Only short gaps between observable events contribute. Never count overnight idle time as work.
export type Interval = [number, number];
export function activeSeconds(times: number[], intervals?: Interval[]) {
  if (times.length < 2) return null;
  times.sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap <= 300_000) {
      total += gap;
      intervals?.push([times[i - 1], times[i]]);
    }
  }
  return total / 1000;
}

function unionSeconds(intervals: Interval[]) {
  let end = -Infinity,
    ms = 0;
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    ms += Math.max(0, b - Math.max(end, a));
    end = Math.max(end, b);
  }
  return ms / 1000;
}
export function dailySummary(date: string, sessions: SessionStats[], intervals: Interval[]) {
  const sum = (fn: (s: SessionStats) => number) => Number(sessions.reduce((n, r) => n + fn(r), 0).toFixed(3));
  const logged = sessions.filter((s) => s.hooks);
  const timed = sum((s) => s.timed_requests);
  const active = sessions.filter((s) => s.active_s !== null);
  return {
    date,
    sessions: sessions.length,
    active_samples: active.length,
    active_s: active.length ? unionSeconds(intervals) : null,
    request_s: timed ? sum((s) => s.request_s ?? 0) : null,
    timed_requests: timed,
    api_turns: sum((s) => s.api_turns),
    tool_calls: sum((s) => s.tool_calls),
    tool_errors: sum((s) => s.tool_errors),
    hook_sessions: logged.length,
    activated_sessions: logged.length ? sum((s) => (s.hooks?.active ? 1 : 0)) : null,
    reminders: logged.length ? sum((s) => s.hooks?.reminders ?? 0) : null,
    blocked: logged.length ? sum((s) => s.hooks?.blocked ?? 0) : null,
    intervened_sessions: logged.length ? sum((s) => (s.hooks?.reminders || s.hooks?.blocked ? 1 : 0)) : null,
  };
}
