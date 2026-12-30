#!/usr/bin/env node
// Claude Code session jsonl stats: latency, thinking ratio, tool stats (grouped by message.id).

import { makeSig } from "../../core/readonly.ts";
import { dailyCache } from "./stats-cache.ts";
import { hookLogPath, loadConfig } from "../../core/config.ts";
import { indexHooks } from "./stats-hooks.ts";
import { turnStats, isBashQuery, type Turn } from "./stats-turns.ts";
import { isFlashModel } from "../../core/model.ts";
export { hookStats } from "./stats-hooks.ts";
import { type Interval, activeSeconds, dailySummary, localDay, recentDays } from "./stats-days.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Usage = {
  output_tokens?: number;
  input_tokens?: number;
  cache_read_input_tokens?: number;
  output_tokens_details?: { thinking_tokens?: number };
};
type Message = {
  id?: string;
  model?: string;
  usage?: Usage;
  content?: Array<{
    type: string;
    name?: string;
    is_error?: boolean;
    content?: unknown;
    thinking?: string;
    text?: string;
    input?: Record<string, unknown>;
  }>;
};
type TranscriptEvent = {
  type: string;
  id?: string;
  sessionId?: string;
  session_id?: string;
  requestRef?: string;
  thinkingDurationMs?: number;
  thinking_duration_ms?: number;
  subtype?: string;
  uuid?: string;
  timestamp?: string | number;
  model?: string;
  message?: Message;
  usage?: Usage;
  duration_ms?: number;
};

export type DurationSource = "result" | "timestamps";

export type SessionStats = ReturnType<ReturnType<typeof indexHooks>> &
  ReturnType<typeof turnStats> & {
    active_s: number | null;
    active_non_thinking_tps: number | null;
    session_id: string;
    thinking_s: number | null;
    tool_errors: number;
    unavailable_tools: number;
    skipped_lines: number;
    thinking_reported: boolean;
    file: string;
    model: string;
    duration_s: number | null;
    duration_source: DurationSource | null;
    api_turns: number;
    tool_calls: number;
    duplicate_calls: number;
    max_parallel_batch: number;
    multi_batch_turns: number;
    output_tokens: number;
    thinking_tokens: number;
    thinking_ratio_pct: number;
    non_thinking_tokens: number;
    effective_non_thinking_tps: number | null;
    cache_read_tokens: number;
    input_tokens: number;
    thinking_chars: number;
    text_chars: number;
    tool_breakdown: Record<string, number>;
  };

type RecordLine = { ev: TranscriptEvent; ts: number };
function* readEvents(filePath: string): Generator<RecordLine | null> {
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    let ev: TranscriptEvent;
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

    const ts =
      typeof ev.timestamp === "string"
        ? Date.parse(ev.timestamp)
        : typeof ev.timestamp === "number"
          ? ev.timestamp
          : Number.NaN;
    yield { ev, ts };
  }
}

export function analyzeJsonl(filePath: string, hooks = indexHooks(hookLogPath(loadConfig()))): SessionStats {
  return analyzeEvents(filePath, readEvents(filePath), hooks);
}

function analyzeEvents(
  filePath: string,
  records: Iterable<RecordLine | null>,
  hooks: ReturnType<typeof indexHooks>,
  day?: string,
  intervals?: Interval[],
): SessionStats {
  const starts = new Map<string, number>();
  let sid = "",
    errors = 0,
    unavailable = 0,
    skipped = 0;
  let thinkingMs: number | null = null;
  const turns = new Map<string | symbol, Turn & { usage: Usage }>();
  const toolCalls: string[] = [];
  const seenCalls = new Set<string>();
  let dupCalls = 0;
  let thinkChars = 0;
  let textChars = 0;
  let model = "";
  let resultEv: TranscriptEvent | null = null;
  let firstTs: number | null = null;
  let lastTs: number | null = null;

  const times: number[] = [];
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
      const msg: Message = ev.message || {};
      const mid = msg.id || ev.uuid || Symbol();
      if (!model && msg.model) model = msg.model;
      const turn: Turn & { usage: Usage } = turns.get(mid) ?? { tools: [], queries: 0, usage: {} };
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
    const u: Usage = resultEv.usage || {};
    if (u.output_tokens !== undefined) totalOut = u.output_tokens;
    if (u.output_tokens_details?.thinking_tokens !== undefined) {
      totalThinkTok = u.output_tokens_details.thinking_tokens;
    }
    if (u.cache_read_input_tokens !== undefined) totalCacheRead = u.cache_read_input_tokens;
    if (u.input_tokens !== undefined) totalInput = u.input_tokens;
  }

  const durMs: unknown = resultEv?.duration_ms;
  let durS: number | null = null;
  let durSource: DurationSource | null = null;
  if (typeof durMs === "number" && durMs > 0) {
    durS = Math.round((durMs / 1000) * 100) / 100;
    durSource = "result";
  } else if (firstTs !== null && lastTs !== null && lastTs > firstTs) {
    // Sessions that timed out / were interrupted have no `result` event: fall back to first..last timestamp
    durS = Math.round(((lastTs - firstTs) / 1000) * 100) / 100;
    durSource = "timestamps";
  }
  const nonThinkTok = Math.max(0, totalOut - totalThinkTok);
  const thinkRatio = totalOut > 0 ? Math.round((totalThinkTok / totalOut) * 1000) / 10 : 0;
  const effTps = durS && durS > 0 ? Math.round((nonThinkTok / durS) * 10) / 10 : null;
  const toolBatches = [...turns.values()].map((t) => t.tools.length).filter((v) => v > 0);
  const multiBatchTurns = toolBatches.filter((v) => v > 1).length;

  const toolBreakdown: Record<string, number> = Object.create(null);
  for (const name of toolCalls) toolBreakdown[name] = (toolBreakdown[name] || 0) + 1;

  const active = activeSeconds(times, intervals);
  const reported =
    typeof resultEv?.usage?.output_tokens_details?.thinking_tokens === "number" ||
    [...turns.values()].some(({ usage: u }) => typeof u.output_tokens_details?.thinking_tokens === "number");
  return {
    ...hooks(sid || path.basename(filePath, ".jsonl"), day),
    active_s: active,
    active_non_thinking_tps: active && reported ? Math.round((nonThinkTok / active) * 10) / 10 : null,
    ...turnStats(turns, starts),
    session_id: sid || path.basename(filePath, ".jsonl"),
    thinking_s: thinkingMs === null ? null : thinkingMs / 1000,
    thinking_reported: reported,
    tool_errors: errors,
    unavailable_tools: unavailable,
    skipped_lines: skipped,
    file: path.basename(filePath),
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
    tool_breakdown: toolBreakdown,
  };
}

export function findRecentSessions(
  limit = 5,
  session?: string,
  include?: (file: string, stat: fs.Stats) => void,
): string[] {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
  if (!fs.existsSync(root)) return [];
  const files: { file: string; mtime: number }[] = [];
  for (const project of fs.readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const dir = path.join(root, project.name);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (
        entry.isFile() &&
        entry.name.endsWith(".jsonl") &&
        (!session || entry.name === session + ".jsonl")
      ) {
        const file = path.join(dir, entry.name);
        const stat = fs.statSync(file, { throwIfNoEntry: false });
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

export function byDay(files: string[], days: string[], log?: string) {
  const hooks = indexHooks(log, true);
  const groups = new Map(days.map((day) => [day, [] as SessionStats[]]));
  const intervals = new Map(days.map((day) => [day, [] as Interval[]]));
  let undated = 0,
    malformed = 0;
  for (const file of files) {
    const buckets = new Map<string, RecordLine[]>();
    const responseDays = new Map<string, number>();
    const requests = new Map<string, RecordLine>();
    const events: RecordLine[] = [];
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
        ev.type === "assistant" && ev.message?.id ? (responseDays.get(ev.message.id) ?? ts) : ts,
      );
      if (!day || !groups.has(day)) continue;
      const bucket = buckets.get(day) ?? [];
      if (ev.requestRef) {
        const request = requests.get(ev.requestRef);
        if (request) {
          // Keep the full request duration but do not move the day's first event before midnight.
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
      sessions,
    })),
  };
}

function formatDaily(report: ReturnType<typeof byDay>, log?: string) {
  const lines: string[] = [];
  lines.push(
    "本地日期 · 会话 · 去重活跃秒（估算） · 累计请求秒（计时轮/总轮） · 工具报错 · Hook记录会话 · 提醒/拦截",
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
        (d.reminders ?? "未知") + "/" + (d.blocked ?? "未知"),
      ].join(" · "),
    );
  if (report.undated || report.malformed)
    lines.push("已跳过无时间戳事件 " + report.undated + " 条、损坏记录 " + report.malformed + " 行。");
  if (!log) lines.push("未配置 Hook 日志，干预情况未知。");
  return lines.join("\n");
}

function main(): void {
  const config = loadConfig();
  let log = hookLogPath(config);
  let session: string | undefined;
  let count = 0,
    limited = false;
  let limit = 3,
    json = false;
  const files: string[] = [];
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
        "Usage: stats.mjs [files... | --session id | --current] [--today | --days N] [-n limit] [--hook-log file] [--json]",
      );
      return;
    } else if (arg.startsWith("-")) throw Error("未知参数 " + arg);
    else files.push(arg);
  }
  if (session && files.length) throw Error("--session 与文件路径不能同时使用");
  const dates = recentDays(count);
  const details = session || files.length || limited;
  const cache = count && !details && !json ? dailyCache(dates, log) : undefined;
  const targets = files.length
    ? [...new Set(files)]
    : findRecentSessions(count ? Infinity : limit, session, cache?.include);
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
function printSessions(results: SessionStats[], config: ReturnType<typeof loadConfig>, log?: string) {
  if (!results.length) {
    console.log("未找到可分析的 Claude Code 会话日志。");
    return;
  }
  const active = results.filter((r) => r.hooks?.active);
  const affected = active.filter((r) => r.hooks && (r.hooks.reminders || r.hooks.blocked));
  console.log(
    `共 ${results.length} 个会话 · 有激活记录 ${active.length} · 有提醒或拦截 ${affected.length} · 工具报错 ${results.reduce((n, r) => n + r.tool_errors, 0)} 次`,
  );
  if (!config.enabled) console.log("当前配置已停用，历史记录仍按当时事件统计。");
  if (!log) console.log("当前未开启 Hook 日志。可用 /deepseek-speedup:config --hook-log 开启后新建会话。");
  for (const r of results) {
    const h = r.hooks,
      d = r.hook_details;
    console.log(`
### ${r.file} (${r.model})`);
    console.log(
      `- 会话跨度 ${r.duration_s === null ? "未知" : r.duration_s + "s"}${r.duration_source === "timestamps" ? "（按时间戳估算，含空闲）" : ""} · 估算活跃 ${r.active_s === null ? "未知" : r.active_s + "s"} · 模型响应 ${r.api_turns} 轮 · 思考计时 ${r.thinking_s === null ? "未知" : r.thinking_s + "s"}`,
    );
    if (r.timed_requests)
      console.log(
        `- 请求窗口合计 ${r.request_s}s（有计时 ${r.timed_requests}/${r.api_turns}）· 最慢第 ${r.slowest_request_turn} 轮 ${r.slowest_request_s}s`,
      );
    console.log(
      `- 首次编辑前 ${r.turns_before_edit === null ? "未发起编辑" : r.turns_before_edit + " 轮"} · 工具 ${r.tool_calls} 次 · 同参数重复 ${r.duplicate_calls} · 同轮多调用 ${r.multi_batch_turns} 轮（最多 ${r.max_parallel_batch} 次）`,
    );
    console.log(
      `- 疑似 Bash 查询 ${r.bash_queries} 次 · 相邻单条 Bash 查询 ${r.adjacent_bash_queries} 对 · 最长连续单查 ${r.longest_single_query_streak} 轮 · 工具报错 ${r.tool_errors}（不可用 ${r.unavailable_tools}）`,
    );
    console.log(
      `- 输出 ${r.output_tokens} tokens · 思考 ${r.thinking_reported ? r.thinking_tokens + " (" + r.thinking_ratio_pct + "%)" : "未知"} · 活跃期非思考速度（估算） ${r.active_non_thinking_tps !== null ? r.active_non_thinking_tps + " t/s" : "未知"} · 缓存读取 ${r.cache_read_tokens}`,
    );
    if (h && d) {
      console.log(
        `- Hook 激活 ${h.active} 次 · 未激活 ${d.inactive} 次 · 拦截 ${h.blocked} · 提醒 ${h.reminders}（探索 ${h.exploration ?? "未知"}、失败 ${d.kinds.failure}、递归 ${d.kinds.recursive}、断点 ${d.kinds.checkpoint}、未分类 ${d.kinds.unknown}）· 工具失败事件 ${h.failures}`,
      );
      console.log(
        `- Hook 内部累计 / P90 ${d.timed ? d.total_ms + " / " + d.p90_ms + " ms" : "未知"} · 最慢工具 ${d.slowest_tool ? d.slowest_tool + " " + h.max_tool_ms + " ms" : "未知"}`,
      );
    } else {
      const why = {
        disabled: "当前未启用日志",
        unreadable: "日志无法读取",
        unmatched: "日志中无此会话",
      } as const;
      console.log(`- Hook 状态未知（${why[r.hook_status]}）`);
    }
    if (!h?.active && r.model !== "unknown" && !isFlashModel(r.model, config))
      console.log("- 会话模型与当前插件模型列表不匹配，请核对实际模型名。");
    if (r.unavailable_tools) console.log("- 有工具不可用，请检查本次工具清单。");
    if (r.longest_single_query_streak >= 3) console.log("- 存在连续单查，可检查查询间是否有依赖。");
    if (r.skipped_lines) console.log(`- 已跳过 ${r.skipped_lines} 行不完整记录。`);
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  fs.existsSync(process.argv[1]) &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
