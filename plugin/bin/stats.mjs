#!/usr/bin/env node

// src/core/readonly.ts
function makeSig(toolName, toolInput) {
  const sorted = /* @__PURE__ */ Object.create(null);
  for (const key of Object.keys(toolInput).sort()) sorted[key] = toolInput[key];
  return `${toolName}:${JSON.stringify(sorted)}`;
}

// src/adapters/claude-code/stats-cache.ts
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
function dailyCache(days, log) {
  const file = path.join(os.homedir(), ".deepseek-speedup", "stats", "daily.json");
  const hash = createHash("sha256").update(
    JSON.stringify(["v1", days, process.env.TZ, Intl.DateTimeFormat().resolvedOptions().timeZone, log])
  );
  function include(name, stat) {
    hash.update(JSON.stringify([name, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
  }
  if (log) {
    try {
      const stat = fs.statSync(log);
      if (!stat.isFile()) return;
      const dest = fs.statSync(file, { throwIfNoEntry: false });
      if (dest && dest.dev === stat.dev && dest.ino === stat.ino) return;
      include(log, stat);
    } catch {
      return;
    }
  }
  return {
    include,
    run(compute) {
      const key = hash.digest("hex");
      const checksum = (body2) => createHash("sha256").update(key).update(body2).digest("hex");
      try {
        const [sum, body2] = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof body2 === "string" && !/[\p{Cc}\p{Cf}]/u.test(body2.replaceAll("\n", "")) && checksum(body2) === sum)
          return body2;
      } catch {
      }
      const body = compute();
      const tmp = file + "." + randomUUID();
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 448 });
        fs.writeFileSync(tmp, JSON.stringify([checksum(body), body]), { flag: "wx", mode: 384 });
        fs.renameSync(tmp, file);
      } catch {
        try {
          fs.unlinkSync(tmp);
        } catch {
        }
      }
      return body;
    }
  };
}

// src/core/config.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
var CONFIG_PATH = path2.join(os2.homedir(), ".deepseek-speedup", "config.json");
var legacyPath = path2.join(os2.homedir(), ".deepseek-tuner", "config.json");
function speedupEnv(key) {
  return process.env["DEEPSEEK_SPEEDUP_" + key] ?? process.env["DEEPSEEK_TUNER_" + key];
}
var DEFAULT_CONFIG = {
  enabled: true,
  hook_log: false,
  exploration_enabled: true,
  ro_limit: 5,
  fail_limit: 2,
  block_duplicate_reads: true,
  inject_efficiency_prompt: true,
  model_patterns: ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4.1-flash"],
  checkpoint_enabled: false,
  config_version: 4,
  failure_enabled: true,
  checkpoint_turn_limit: 12,
  checkpoint_interval: 40,
  readonly_tools: ["Read", "Glob", "Grep", "read_file", "read", "grep", "glob"],
  bash_tools: ["Bash", "bash", "shell", "exec"]
};
function loadStoredConfig() {
  const cfg = { ...DEFAULT_CONFIG };
  const source = fs2.existsSync(CONFIG_PATH) ? CONFIG_PATH : legacyPath;
  if (fs2.existsSync(source)) {
    try {
      const userCfg = JSON.parse(fs2.readFileSync(source, "utf8"));
      if (userCfg && typeof userCfg === "object" && !Array.isArray(userCfg)) {
        for (const key of Object.keys(cfg)) if (Object.hasOwn(userCfg, key)) cfg[key] = userCfg[key];
        cfg.config_version = DEFAULT_CONFIG.config_version;
        if (userCfg.ro_strategy === "off") {
          cfg.exploration_enabled = false;
          cfg.failure_enabled = userCfg.failure_enabled === true;
        } else if (userCfg.failure_enabled == null || !userCfg.config_version && userCfg.ro_strategy === "classic") {
          cfg.failure_enabled = true;
        }
      }
    } catch {
    }
  }
  return cfg;
}
function loadConfig() {
  const cfg = loadStoredConfig();
  if (speedupEnv("DISABLED") === "1") cfg.enabled = false;
  const limit = speedupEnv("RO_LIMIT");
  if (limit && /^\d+$/.test(limit) && Number.isSafeInteger(Number(limit)) && Number(limit) > 0)
    cfg.ro_limit = Number(limit);
  return cfg;
}
function hookLogPath(cfg) {
  return speedupEnv("HOOK_LOG") ?? (cfg.hook_log === true ? path2.join(path2.dirname(CONFIG_PATH), "hooks.jsonl") : void 0);
}

// src/adapters/claude-code/stats-days.ts
function localDay(ms) {
  const date = new Date(ms);
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}
function recentDays(n, now = /* @__PURE__ */ new Date()) {
  return Array.from(
    { length: n },
    (_, i) => localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i + 1 - n).getTime())
  );
}
function activeSeconds(times, intervals) {
  if (times.length < 2) return null;
  times.sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap <= 3e5) {
      total += gap;
      intervals?.push([times[i - 1], times[i]]);
    }
  }
  return total / 1e3;
}
function unionSeconds(intervals) {
  let end = -Infinity, ms = 0;
  for (const [a, b] of intervals.sort((x, y) => x[0] - y[0])) {
    ms += Math.max(0, b - Math.max(end, a));
    end = Math.max(end, b);
  }
  return ms / 1e3;
}
function dailySummary(date, sessions, intervals) {
  const sum = (fn) => Number(sessions.reduce((n, r) => n + fn(r), 0).toFixed(3));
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
    activated_sessions: logged.length ? sum((s) => s.hooks?.active ? 1 : 0) : null,
    reminders: logged.length ? sum((s) => s.hooks?.reminders ?? 0) : null,
    blocked: logged.length ? sum((s) => s.hooks?.blocked ?? 0) : null,
    intervened_sessions: logged.length ? sum((s) => s.hooks?.reminders || s.hooks?.blocked ? 1 : 0) : null
  };
}

// src/adapters/claude-code/stats-hooks.ts
import fs3 from "node:fs";
function emptyLog() {
  return {
    counts: {
      active: 0,
      blocked: 0,
      reminders: 0,
      failures: 0,
      max_tool_ms: 0,
      exploration: 0
    },
    inactive: 0,
    durations: [],
    slowest_tool: null,
    kinds: { classic: 0, recursive: 0, failure: 0, checkpoint: 0, unknown: 0 }
  };
}
function add(log, e) {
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
    for (const k of ["classic", "recursive", "failure", "checkpoint"]) {
      if (Array.isArray(e.kinds) && e.kinds.includes(k) || k === "classic" && e.exploration === true) {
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
function indexHooks(file, daily = false) {
  const logs = /* @__PURE__ */ new Map();
  let unavailable = "disabled";
  if (file) {
    try {
      for (const line of fs3.readFileSync(file, "utf8").split("\n")) {
        let e;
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
  return (sid, day) => {
    const log = logs.get(day ? day + ":" + sid : sid);
    if (!log) return { hooks: null, hook_status: unavailable, hook_details: null };
    const { counts, durations, ...other } = log;
    durations.sort((a, b) => a - b);
    return {
      hooks: counts,
      hook_status: counts.active ? "active" : "inactive",
      hook_details: {
        ...other,
        timed: durations.length,
        total_ms: durations.length ? durations.reduce((a, b) => a + b, 0) : null,
        p90_ms: durations[Math.ceil(durations.length * 0.9) - 1] ?? null
      }
    };
  };
}
function hookStats(file, sid) {
  return indexHooks(file)(sid).hooks;
}

// src/adapters/claude-code/stats-turns.ts
var edits = /* @__PURE__ */ new Set(["Edit", "Write", "NotebookEdit"]);
var reads = /* @__PURE__ */ new Set(["Read", "Grep", "Glob"]);
var lookup = /^(?:ls|cat|grep|rg|sed|head|tail|find|pwd|wc)(?:\s|$)/;
function turnStats(turns, starts) {
  let beforeEdit = null;
  let consecutive = 0, longest = 0, adjacentBash = 0, previousBash = false, queries = 0;
  let windows = 0, requestMs = 0, maxMs = 0, slowestTurn = 0;
  let index = 0;
  for (const { tools, request, end, queries: count } of turns.values()) {
    if (beforeEdit === null && tools.some((t) => edits.has(t))) beforeEdit = index;
    index++;
    queries += count;
    const single = tools.length === 1;
    const bash = single && count === 1;
    if (bash && previousBash) adjacentBash++;
    previousBash = bash;
    consecutive = single && (bash || reads.has(tools[0])) ? consecutive + 1 : 0;
    longest = Math.max(longest, consecutive);
    const start = request ? starts.get(request) : void 0;
    if (start === void 0 || end === void 0 || end < start) continue;
    windows++;
    requestMs += end - start;
    if (end - start >= maxMs) {
      maxMs = end - start;
      slowestTurn = index;
    }
  }
  return {
    turns_before_edit: beforeEdit,
    bash_queries: queries,
    adjacent_bash_queries: adjacentBash,
    longest_single_query_streak: longest,
    timed_requests: windows,
    request_s: windows ? requestMs / 1e3 : null,
    slowest_request_s: windows ? maxMs / 1e3 : null,
    slowest_request_turn: slowestTurn || null
  };
}
function isBashQuery(name, command) {
  return name === "Bash" && typeof command === "string" && lookup.test(command.trimStart());
}

// src/core/model.ts
function isFlashModel(model, cfg) {
  const id = model.trim().toLowerCase().split("/").at(-1) ?? "";
  const match = /^(deepseek-(?:v4(?:\.1)?-)?flash)(?:-\d{4,8})?(?:\[\d+[km]\])?$/.exec(id);
  return !!match && Array.isArray(cfg.model_patterns) && cfg.model_patterns.some(
    (p) => typeof p === "string" && match[1].includes(p.trim().toLowerCase()) && !!p.trim()
  );
}

// src/adapters/claude-code/stats.ts
import fs4 from "node:fs";
import os3 from "node:os";
import path3 from "node:path";
import { fileURLToPath } from "node:url";
function* readEvents(filePath) {
  const content = fs4.readFileSync(filePath, "utf8");
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    let ev;
    try {
      ev = JSON.parse(line);
      if (!ev || typeof ev.type !== "string") {
        yield null;
        continue;
      }
    } catch {
      yield null;
      continue;
    }
    const ts = typeof ev.timestamp === "string" ? Date.parse(ev.timestamp) : typeof ev.timestamp === "number" ? ev.timestamp : Number.NaN;
    yield { ev, ts };
  }
}
function analyzeJsonl(filePath, hooks = indexHooks(hookLogPath(loadConfig()))) {
  return analyzeEvents(filePath, readEvents(filePath), hooks);
}
function analyzeEvents(filePath, records, hooks, day, intervals) {
  const starts = /* @__PURE__ */ new Map();
  let sid = "", errors = 0, unavailable = 0, skipped = 0;
  let thinkingMs = null;
  const turns = /* @__PURE__ */ new Map();
  const toolCalls = [];
  const seenCalls = /* @__PURE__ */ new Set();
  let dupCalls = 0;
  let thinkChars = 0;
  let textChars = 0;
  let model = "";
  let resultEv = null;
  let firstTs = null;
  let lastTs = null;
  const times = [];
  for (const record of records) {
    if (!record) {
      skipped++;
      continue;
    }
    const { ev, ts } = record;
    const session = ev.sessionId ?? ev.session_id;
    if (typeof session === "string" && session) sid = session;
    if (Number.isFinite(ts) && (!day || localDay(ts) === day)) {
      if (["assistant", "user", "api-request", "result", "call-started"].includes(ev.type)) times.push(ts);
      if (firstTs === null || ts < firstTs) firstTs = ts;
      if (lastTs === null || ts > lastTs) lastTs = ts;
    }
    const etype = ev.type;
    if (etype === "api-request" && typeof ev.id === "string" && Number.isFinite(ts)) {
      starts.set(ev.id, ts);
    } else if (etype === "user" && Array.isArray(ev.message?.content)) {
      for (const block of ev.message.content) {
        if (block?.type === "tool_result" && block.is_error) {
          errors++;
          if (typeof block.content === "string" && block.content.includes("No such tool available"))
            unavailable++;
        }
      }
    } else if (etype === "system" && ev.subtype === "init") {
      model = ev.model || model;
    } else if (etype === "assistant") {
      const msg = ev.message || {};
      const mid = msg.id || ev.uuid || /* @__PURE__ */ Symbol();
      if (!model && msg.model) model = msg.model;
      const turn = turns.get(mid) ?? { tools: [], queries: 0, usage: {} };
      const u = msg.usage;
      if (u && Object.keys(u).length && (u.output_tokens || 0) >= (turn.usage.output_tokens || 0))
        turn.usage = u;
      turns.set(mid, turn);
      if (ev.requestRef) turn.request = ev.requestRef;
      if (Number.isFinite(ts)) turn.end = Math.max(turn.end ?? ts, ts);
      const thinking = ev.thinkingDurationMs ?? ev.thinking_duration_ms;
      if (typeof thinking === "number" && thinking >= 0) thinkingMs = (thinkingMs ?? 0) + thinking;
      if (!Array.isArray(msg.content)) continue;
      for (const blk of msg.content || []) {
        if (!blk || typeof blk !== "object") continue;
        if (blk.type === "thinking") {
          thinkChars += (blk.thinking || "").length;
        } else if (blk.type === "text") {
          textChars += (blk.text || "").length;
        } else if (blk.type === "tool_use") {
          const name = blk.name || "";
          const input = blk.input || {};
          const sig = makeSig(name, input);
          if (seenCalls.has(sig)) dupCalls++;
          seenCalls.add(sig);
          toolCalls.push(name);
          turn.tools.push(name);
          if (isBashQuery(name, input.command)) turn.queries++;
        }
      }
    } else if (etype === "result") {
      resultEv = ev;
    }
  }
  let totalOut = 0;
  let totalThinkTok = 0;
  let totalCacheRead = 0;
  let totalInput = 0;
  for (const { usage: u } of turns.values()) {
    totalOut += u.output_tokens || 0;
    totalThinkTok += u.output_tokens_details?.thinking_tokens || 0;
    totalCacheRead += u.cache_read_input_tokens || 0;
    totalInput += u.input_tokens || 0;
  }
  const apiTurns = turns.size;
  if (resultEv) {
    const u = resultEv.usage || {};
    if (u.output_tokens !== void 0) totalOut = u.output_tokens;
    if (u.output_tokens_details?.thinking_tokens !== void 0) {
      totalThinkTok = u.output_tokens_details.thinking_tokens;
    }
    if (u.cache_read_input_tokens !== void 0) totalCacheRead = u.cache_read_input_tokens;
    if (u.input_tokens !== void 0) totalInput = u.input_tokens;
  }
  const durMs = resultEv?.duration_ms;
  let durS = null;
  let durSource = null;
  if (typeof durMs === "number" && durMs > 0) {
    durS = Math.round(durMs / 1e3 * 100) / 100;
    durSource = "result";
  } else if (firstTs !== null && lastTs !== null && lastTs > firstTs) {
    durS = Math.round((lastTs - firstTs) / 1e3 * 100) / 100;
    durSource = "timestamps";
  }
  const nonThinkTok = Math.max(0, totalOut - totalThinkTok);
  const thinkRatio = totalOut > 0 ? Math.round(totalThinkTok / totalOut * 1e3) / 10 : 0;
  const effTps = durS && durS > 0 ? Math.round(nonThinkTok / durS * 10) / 10 : null;
  const toolBatches = [...turns.values()].map((t) => t.tools.length).filter((v) => v > 0);
  const multiBatchTurns = toolBatches.filter((v) => v > 1).length;
  const toolBreakdown = /* @__PURE__ */ Object.create(null);
  for (const name of toolCalls) toolBreakdown[name] = (toolBreakdown[name] || 0) + 1;
  const active = activeSeconds(times, intervals);
  const reported = typeof resultEv?.usage?.output_tokens_details?.thinking_tokens === "number" || [...turns.values()].some(({ usage: u }) => typeof u.output_tokens_details?.thinking_tokens === "number");
  return {
    ...hooks(sid || path3.basename(filePath, ".jsonl"), day),
    active_s: active,
    active_non_thinking_tps: active && reported ? Math.round(nonThinkTok / active * 10) / 10 : null,
    ...turnStats(turns, starts),
    session_id: sid || path3.basename(filePath, ".jsonl"),
    thinking_s: thinkingMs === null ? null : thinkingMs / 1e3,
    thinking_reported: reported,
    tool_errors: errors,
    unavailable_tools: unavailable,
    skipped_lines: skipped,
    file: path3.basename(filePath),
    model: model || "unknown",
    duration_s: durS,
    duration_source: durSource,
    api_turns: apiTurns,
    tool_calls: toolCalls.length,
    duplicate_calls: dupCalls,
    max_parallel_batch: toolBatches.length > 0 ? Math.max(...toolBatches) : 0,
    multi_batch_turns: multiBatchTurns,
    output_tokens: totalOut,
    thinking_tokens: totalThinkTok,
    thinking_ratio_pct: thinkRatio,
    non_thinking_tokens: nonThinkTok,
    effective_non_thinking_tps: effTps,
    cache_read_tokens: totalCacheRead,
    input_tokens: totalInput,
    thinking_chars: thinkChars,
    text_chars: textChars,
    tool_breakdown: toolBreakdown
  };
}
function findRecentSessions(limit = 5, session, include) {
  const root = path3.join(process.env.CLAUDE_CONFIG_DIR || path3.join(os3.homedir(), ".claude"), "projects");
  if (!fs4.existsSync(root)) return [];
  const files = [];
  for (const project of fs4.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = path3.join(root, project.name);
    let entries;
    try {
      entries = fs4.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(".jsonl") && (!session || entry.name === session + ".jsonl")) {
        const file = path3.join(dir, entry.name);
        const stat = fs4.statSync(file, { throwIfNoEntry: false });
        if (stat) {
          include?.(file, stat);
          files.push({ file, mtime: stat.mtimeMs });
        }
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, limit).map((x) => x.file);
}
function byDay(files, days, log) {
  const hooks = indexHooks(log, true);
  const groups = new Map(days.map((day) => [day, []]));
  const intervals = new Map(days.map((day) => [day, []]));
  let undated = 0, malformed = 0;
  for (const file of files) {
    const buckets = /* @__PURE__ */ new Map();
    const responseDays = /* @__PURE__ */ new Map();
    const requests = /* @__PURE__ */ new Map();
    const events = [];
    for (const r of readEvents(file)) {
      if (!r) {
        malformed++;
        continue;
      }
      const { ev, ts } = r;
      if (!["user", "assistant", "api-request", "call-started"].includes(ev.type)) continue;
      if (!Number.isFinite(ts)) {
        undated++;
        continue;
      }
      if (ev.type === "api-request" && ev.id) {
        requests.set(ev.id, r);
        continue;
      }
      if (ev.type === "assistant" && ev.message?.id)
        responseDays.set(ev.message.id, Math.max(ts, responseDays.get(ev.message.id) ?? -Infinity));
      events.push(r);
    }
    for (const r of events) {
      const { ev, ts } = r;
      const day = localDay(
        ev.type === "assistant" && ev.message?.id ? responseDays.get(ev.message.id) ?? ts : ts
      );
      if (!day || !groups.has(day)) continue;
      const bucket = buckets.get(day) ?? [];
      if (ev.requestRef) {
        const request = requests.get(ev.requestRef);
        if (request) {
          bucket.push(request);
          requests.delete(ev.requestRef);
        }
      }
      bucket.push(r);
      buckets.set(day, bucket);
    }
    for (const [day, records] of buckets) {
      groups.get(day)?.push(analyzeEvents(file, records, hooks, day, intervals.get(day)));
    }
  }
  return {
    undated,
    malformed,
    days: [...groups].map(([date, sessions]) => ({
      summary: dailySummary(date, sessions, intervals.get(date) ?? []),
      sessions
    }))
  };
}
function formatDaily(report, log) {
  const lines = [];
  lines.push(
    "本地日期 · 会话 · 去重活跃秒（估算） · 累计请求秒（计时轮/总轮） · 工具报错 · Hook记录会话 · 提醒/拦截"
  );
  for (const { summary: d } of report.days)
    lines.push(
      [
        d.date,
        d.sessions,
        d.active_s ?? "未知",
        (d.request_s ?? "未知") + " (" + d.timed_requests + "/" + d.api_turns + ")",
        d.tool_errors,
        d.hook_sessions,
        (d.reminders ?? "未知") + "/" + (d.blocked ?? "未知")
      ].join(" · ")
    );
  if (report.undated || report.malformed)
    lines.push("已跳过无时间戳事件 " + report.undated + " 条、损坏记录 " + report.malformed + " 行。");
  if (!log) lines.push("未配置 Hook 日志，干预情况未知。");
  return lines.join("\n");
}
function main() {
  const config = loadConfig();
  let log = hookLogPath(config);
  let session;
  let count = 0, limited = false;
  let limit = 3, json = false;
  const files = [];
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") json = true;
    else if (arg === "--today" || arg === "--days" || arg.startsWith("--days=")) {
      if (count) throw Error("日期选项只能指定一次");
      count = arg === "--today" ? 1 : Number(arg.startsWith("--days=") ? arg.slice(7) : args[++i]);
      if (!Number.isSafeInteger(count) || count < 1 || count > 366) throw Error("天数必须为 1–366 的整数");
    } else if (arg === "--current") {
      if (session) throw Error("请只选择一个会话");
      session = process.env.CLAUDE_SESSION_ID;
      if (!session || session.includes("$"))
        throw Error("无法确定当前会话，请在 Claude Code 中运行或用 --session 指定会话 ID。");
    } else if (arg === "--session") {
      if (session) throw Error("请只选择一个会话");
      session = args[++i];
      if (!session || session.startsWith("-")) throw Error("--session 需要完整会话 ID");
    } else if (arg === "--hook-log") {
      log = args[++i];
      if (!log || log.startsWith("--")) throw Error("--hook-log 需要文件路径");
    } else if (arg === "-n" || arg === "--limit" || arg.startsWith("--limit=")) {
      limited = true;
      limit = Number(arg.startsWith("--limit=") ? arg.slice(8) : args[++i]);
      if (!Number.isSafeInteger(limit) || limit < 1) throw Error("会话数量必须为正整数");
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: stats.mjs [files... | --session id | --current] [--today | --days N] [-n limit] [--hook-log file] [--json]"
      );
      return;
    } else if (arg.startsWith("-")) throw Error("未知参数 " + arg);
    else files.push(arg);
  }
  if (session && files.length) throw Error("--session 与文件路径不能同时使用");
  const dates = recentDays(count);
  const details = session || files.length || limited;
  const cache = count && !details && !json ? dailyCache(dates, log) : void 0;
  const targets = files.length ? [...new Set(files)] : findRecentSessions(count ? Infinity : limit, session, cache?.include);
  if (session && !targets.length) throw Error("未找到指定会话的本地日志。");
  if (count) {
    if (cache) {
      console.log(cache.run(() => formatDaily(byDay(targets, dates, log), log)));
      return;
    }
    const report = byDay(targets, dates, log);
    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(formatDaily(report, log));
    if (details)
      for (const { summary, sessions } of report.days) {
        if (!sessions.length) continue;
        console.log(summary.date);
        printSessions(limited ? sessions.slice(0, limit) : sessions, config, log);
      }
    return;
  }
  const hooks = indexHooks(log);
  const results = targets.map((p) => analyzeJsonl(p, hooks));
  if (json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }
  printSessions(results, config, log);
}
function printSessions(results, config, log) {
  if (!results.length) {
    console.log("未找到可分析的 Claude Code 会话日志。");
    return;
  }
  const active = results.filter((r) => r.hooks?.active);
  const affected = active.filter((r) => r.hooks && (r.hooks.reminders || r.hooks.blocked));
  console.log(
    `共 ${results.length} 个会话 · 有激活记录 ${active.length} · 有提醒或拦截 ${affected.length} · 工具报错 ${results.reduce((n, r) => n + r.tool_errors, 0)} 次`
  );
  if (!config.enabled) console.log("当前配置已停用，历史记录仍按当时事件统计。");
  if (!log) console.log("当前未开启 Hook 日志。可用 /deepseek-speedup:config --hook-log 开启后新建会话。");
  for (const r of results) {
    const h = r.hooks, d = r.hook_details;
    console.log(`
### ${r.file} (${r.model})`);
    console.log(
      `- 会话跨度 ${r.duration_s === null ? "未知" : r.duration_s + "s"}${r.duration_source === "timestamps" ? "（按时间戳估算，含空闲）" : ""} · 估算活跃 ${r.active_s === null ? "未知" : r.active_s + "s"} · 模型响应 ${r.api_turns} 轮 · 思考计时 ${r.thinking_s === null ? "未知" : r.thinking_s + "s"}`
    );
    if (r.timed_requests)
      console.log(
        `- 请求窗口合计 ${r.request_s}s（有计时 ${r.timed_requests}/${r.api_turns}）· 最慢第 ${r.slowest_request_turn} 轮 ${r.slowest_request_s}s`
      );
    console.log(
      `- 首次编辑前 ${r.turns_before_edit === null ? "未发起编辑" : r.turns_before_edit + " 轮"} · 工具 ${r.tool_calls} 次 · 同参数重复 ${r.duplicate_calls} · 同轮多调用 ${r.multi_batch_turns} 轮（最多 ${r.max_parallel_batch} 次）`
    );
    console.log(
      `- 疑似 Bash 查询 ${r.bash_queries} 次 · 相邻单条 Bash 查询 ${r.adjacent_bash_queries} 对 · 最长连续单查 ${r.longest_single_query_streak} 轮 · 工具报错 ${r.tool_errors}（不可用 ${r.unavailable_tools}）`
    );
    console.log(
      `- 输出 ${r.output_tokens} tokens · 思考 ${r.thinking_reported ? r.thinking_tokens + " (" + r.thinking_ratio_pct + "%)" : "未知"} · 活跃期非思考速度（估算） ${r.active_non_thinking_tps !== null ? r.active_non_thinking_tps + " t/s" : "未知"} · 缓存读取 ${r.cache_read_tokens}`
    );
    if (h && d) {
      console.log(
        `- Hook 激活 ${h.active} 次 · 未激活 ${d.inactive} 次 · 拦截 ${h.blocked} · 提醒 ${h.reminders}（探索 ${h.exploration ?? "未知"}、失败 ${d.kinds.failure}、递归 ${d.kinds.recursive}、断点 ${d.kinds.checkpoint}、未分类 ${d.kinds.unknown}）· 工具失败事件 ${h.failures}`
      );
      console.log(
        `- Hook 内部累计 / P90 ${d.timed ? d.total_ms + " / " + d.p90_ms + " ms" : "未知"} · 最慢工具 ${d.slowest_tool ? d.slowest_tool + " " + h.max_tool_ms + " ms" : "未知"}`
      );
    } else {
      const why = {
        disabled: "当前未启用日志",
        unreadable: "日志无法读取",
        unmatched: "日志中无此会话"
      };
      console.log(`- Hook 状态未知（${why[r.hook_status]}）`);
    }
    if (!h?.active && r.model !== "unknown" && !isFlashModel(r.model, config))
      console.log("- 会话模型与当前插件模型列表不匹配，请核对实际模型名。");
    if (r.unavailable_tools) console.log("- 有工具不可用，请检查本次工具清单。");
    if (r.longest_single_query_streak >= 3) console.log("- 存在连续单查，可检查查询间是否有依赖。");
    if (r.skipped_lines) console.log(`- 已跳过 ${r.skipped_lines} 行不完整记录。`);
  }
}
var isMain = typeof process.argv[1] === "string" && fs4.existsSync(process.argv[1]) && fs4.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
export {
  analyzeJsonl,
  byDay,
  findRecentSessions,
  hookStats
};
