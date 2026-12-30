#!/usr/bin/env node

// src/core/config.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var CONFIG_PATH = path.join(os.homedir(), ".deepseek-speedup", "config.json");
var legacyPath = path.join(os.homedir(), ".deepseek-tuner", "config.json");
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
  const source = fs.existsSync(CONFIG_PATH) ? CONFIG_PATH : legacyPath;
  if (fs.existsSync(source)) {
    try {
      const userCfg = JSON.parse(fs.readFileSync(source, "utf8"));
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
  return speedupEnv("HOOK_LOG") ?? (cfg.hook_log === true ? path.join(path.dirname(CONFIG_PATH), "hooks.jsonl") : void 0);
}

// src/adapters/claude-code/telemetry.ts
import fs2 from "node:fs";
function recordHook(logPath, started, hook, event, result, kinds) {
  if (!logPath) return;
  const ts = Date.now();
  const record = {
    ts,
    dur_ms: ts - started,
    ppid: process.ppid,
    hook,
    sid: typeof event.session_id === "string" ? event.session_id : "",
    tool: typeof event.tool_name === "string" ? event.tool_name : "",
    callId: typeof event.tool_use_id === "string" ? event.tool_use_id : void 0,
    tool_ms: typeof event.duration_ms === "number" ? event.duration_ms : void 0,
    active: result.active,
    blocked: result.decision === "block",
    kinds,
    reminder: kinds.length > 0,
    exploration: kinds.includes("classic")
  };
  try {
    fs2.appendFileSync(logPath, JSON.stringify(record) + "\n", { mode: 384 });
  } catch {
  }
}

// src/adapters/claude-code/hook_entry.ts
import fs6 from "node:fs";
import { fileURLToPath } from "node:url";

// src/core/readonly.ts
import fs3 from "node:fs";
import path2 from "node:path";
var PATH_KEYS = ["file_path", "path", "notebook_path"];
function makeSig(toolName, toolInput) {
  const sorted = /* @__PURE__ */ Object.create(null);
  for (const key of Object.keys(toolInput).sort()) sorted[key] = toolInput[key];
  return `${toolName}:${JSON.stringify(sorted)}`;
}
function normalizeToolInput(toolInput, cwd) {
  if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) return {};
  const out = { ...toolInput };
  const base = typeof cwd === "string" && cwd ? cwd : process.cwd();
  for (const k of PATH_KEYS) {
    const v = out[k];
    if (typeof v === "string" && v.trim()) {
      out[k] = path2.isAbsolute(v) ? path2.normalize(v) : path2.normalize(path2.join(base, v));
    }
  }
  return out;
}
function extractFilePath(toolInput) {
  for (const k of PATH_KEYS) {
    const v = toolInput[k];
    if (typeof v === "string" && v.trim()) return path2.resolve(v);
  }
  return "";
}
function toolNameList(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  return value.filter((v) => typeof v === "string" && v.length > 0);
}
function isShellTool(toolName, cfg) {
  return toolNameList(cfg.bash_tools, ["Bash"]).includes(toolName);
}
function isReadonlyTool(toolName, cfg) {
  return toolNameList(cfg.readonly_tools, ["Read", "Glob", "Grep"]).includes(toolName);
}
function shellCommandOf(toolInput) {
  for (const key of ["command", "cmd", "script"]) {
    if (typeof toolInput[key] === "string") return toolInput[key];
  }
  return "";
}
function readVersion(tool, input) {
  if (!["Read", "read", "read_file"].includes(tool)) return;
  try {
    const stat = fs3.statSync(extractFilePath(input), { bigint: true });
    if (stat.isFile()) return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  } catch {
  }
}

// src/core/policy.ts
function resolvePolicy(cfg) {
  return {
    prompt: cfg.inject_efficiency_prompt ? "legacy" : "off",
    duplicate: cfg.block_duplicate_reads ? "persistent" : "off",
    failure: cfg.failure_enabled ? "repeated" : "off",
    exploration: cfg.exploration_enabled ? "classic" : "off",
    interval: Number.isSafeInteger(cfg.ro_limit) && cfg.ro_limit > 0 ? cfg.ro_limit : 5
  };
}

// src/core/signature.ts
import crypto from "node:crypto";
function signature(tool, args) {
  return crypto.createHash("sha256").update(makeSig(tool, args)).digest("hex");
}

// src/core/duplicate.ts
function readIdentity(tool, args, callId, policy) {
  const sig = signature(tool, args);
  const version = policy.duplicate === "off" ? void 0 : readVersion(tool, args);
  return { sig, version, key: callId || sig };
}
function checkDuplicate(state, id, mode) {
  if (!id.version || state.seen[id.sig] !== id.version || mode === "off") return;
  state.blocked++;
  return "相同只读操作已执行过且文件未变更，请不要重复读取，直接基于已有上下文推进下一步。";
}
function trackRead(state, { key, sig, version }) {
  state.pending ??= {};
  const pending = state.pending;
  pending[key] = sig + (version ?? "");
  const keys = Object.keys(pending);
  if (keys.length > 128) delete pending[keys[0]];
}
function finishRead(state, { key, sig, version }, success) {
  const matched = state.pending?.[key] === sig + (version ?? "");
  if (state.pending) delete state.pending[key];
  if (!success) delete state.seen[sig];
  else if (matched && version) state.seen[sig] = version;
  return matched && success;
}

// src/core/exploration.ts
function beforeRead(state, policy) {
  if (policy.exploration !== "classic") return;
  const count = ++state.ro_streak;
  if (count % policy.interval === 0) {
    return `你已连续执行 ${count} 次只读探索，当前上下文已经足够推进。请停止继续扩大搜索，直接执行下一步具体修改或输出最终结论。`;
  }
}

// src/core/failure.ts
import crypto2 from "node:crypto";
var FAIL_LINE_RE = /(^FAIL\b|AssertionError|TypeError|ReferenceError|SyntaxError|error TS\d+|✗|×\s+\S|\b\d+\s+failed\b|Traceback|Error:)/i;
function extractShellErrorSig(toolResponse, _classic = false) {
  const chunks = [];
  let exitCode = null;
  if (toolResponse && typeof toolResponse === "object" && !Array.isArray(toolResponse)) {
    const r = toolResponse;
    const code = r.exitCode ?? r.exit_code;
    if (typeof code === "number") exitCode = code;
    for (const k of ["stderr", "stdout", "output", "error"]) {
      const v = r[k];
      if (typeof v === "string" && v.trim()) chunks.push(v);
    }
  } else if (typeof toolResponse === "string" && toolResponse.trim()) {
    chunks.push(toolResponse);
  }
  const combined = chunks.join("\n");
  if (exitCode === 0 || !combined && exitCode === null) return null;
  const matched = [];
  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (FAIL_LINE_RE.test(line)) {
      const norm = line.replace(/\b\d+(\.\d+)?(?:ms|s)\b/g, "<T>");
      matched.push(norm.slice(0, 140));
      if (matched.length >= 3) break;
    }
  }
  if (matched.length === 0 && (exitCode === null || exitCode === 0)) return null;
  if (matched.length === 0) matched.push(`exit:${exitCode}`);
  const key = matched.join("|");
  return crypto2.createHash("sha1").update(key, "utf8").digest("hex").slice(0, 12);
}
function failureReminder(input, toolInput, mode) {
  const { state, config } = input;
  const command = String(shellCommandOf(toolInput)).trim();
  const error = input.interrupted || mode === "off" ? null : extractShellErrorSig(input.toolResponse) ?? (input.failed ? signature(input.toolName, { error: input.toolResponse, command }) : null);
  if (!error) {
    delete state.last_error_sig;
    delete state.error_streak;
    return;
  }
  const key = error;
  const count = state.last_error_sig === key ? (state.error_streak ?? 1) + 1 : 1;
  state.last_error_sig = key;
  state.error_streak = count;
  const limit = Math.max(2, Number(config.fail_limit) || 2);
  if (count < limit) return;
  return `[deepseek-tuner 振荡提醒] 相同测试/构建报错已连续出现 ${count} 次。请停止局部补丁式微调，先退一步重新核对完整状态流转；若仍卡住，建议升级推理强度（high）或切换更强模型收口。`;
}

// src/core/checkpoint.ts
function checkpointReminder(input) {
  const { config: cfg, state } = input;
  if (!cfg.checkpoint_enabled) return;
  const turns = typeof input.resolveTurns === "function" ? input.resolveTurns(state) : typeof input.turns === "number" ? input.turns : 0;
  if (turns > 0) {
    const limit = Math.max(1, Number.parseInt(String(cfg.checkpoint_turn_limit ?? 12), 10) || 12);
    const interval = Math.max(1, Number.parseInt(String(cfg.checkpoint_interval ?? 40), 10) || 40);
    const lastNudge = Number(state.last_checkpoint_nudge_turn ?? 0);
    if (turns >= limit && (!lastNudge || turns < lastNudge || turns - lastNudge >= interval)) {
      state.last_checkpoint_nudge_turn = turns;
      return `[deepseek-speedup 断点提醒] 当前会话已累计 ${turns} 轮 API 往返，若上下文较长且已到阶段边界，可记录已验证事实、失败项和下一步。`;
    }
  }
}

// src/core/prompt.ts
var EFFICIENCY_BRIEF = "[deepseek-tuner 已启用] 执行效率约束：优先采用最简单可行方案；拿到足够证据后立刻动手，避免翻看无关文件；状态未变时不要重复执行相同只读调用；独立只读操作尽量合并；满足验收条件后立即收敛并停止探索。";
function buildSessionStartContext({ config }) {
  return config.inject_efficiency_prompt ? EFFICIENCY_BRIEF : null;
}

// src/core/guard.ts
function classify(input) {
  const { config, toolName } = input;
  const policy = resolvePolicy(config);
  const args = normalizeToolInput(input.toolInput, input.cwd);
  const shell = isShellTool(toolName, config);
  const read = !shell && isReadonlyTool(toolName, config);
  return { policy, args, shell, read };
}
function handlePreToolUse(input) {
  const { state, toolName, callId } = input;
  const { policy, args, read } = classify(input);
  if (!read) return { blocked: false };
  const id = readIdentity(toolName, args, callId, policy);
  const reason = checkDuplicate(state, id, policy.duplicate);
  if (reason) return { blocked: true, reason };
  if (id.version) trackRead(state, id);
  const nudge = beforeRead(state, policy);
  if (!nudge) return { blocked: false };
  state.nudged++;
  input.onReminder?.("classic");
  return { blocked: false, nudge };
}
function handlePostToolUse(input) {
  const { state, toolName, callId } = input;
  const { policy, args, shell, read } = classify(input);
  const contexts = [];
  function append(kind, message) {
    if (!message) return;
    input.onReminder?.(kind);
    contexts.push(message);
  }
  if (read) {
    const id = readIdentity(toolName, args, callId, policy);
    finishRead(state, id, !input.failed && !input.interrupted);
  } else {
    state.seen = {};
    state.pending = {};
    if (!input.failed && !input.interrupted) {
      state.ro_streak = 0;
    }
  }
  if (shell) append("failure", failureReminder(input, args, policy.failure));
  append("checkpoint", checkpointReminder(input));
  return { contexts };
}

// src/core/model.ts
function resolveModel(candidates) {
  const first = (v) => typeof v === "string" && v.trim() ? v.trim() : "";
  const fromEvent = first(candidates.event);
  if (fromEvent) return fromEvent;
  const fromTranscript = first(candidates.transcript);
  if (fromTranscript) return fromTranscript;
  const fromState = first(candidates.state?.model);
  if (fromState) return fromState;
  return first(candidates.env);
}
function isFlashModel(model, cfg) {
  const id = model.trim().toLowerCase().split("/").at(-1) ?? "";
  const match = /^(deepseek-(?:v4(?:\.1)?-)?flash)(?:-\d{4,8})?(?:\[\d+[km]\])?$/.exec(id);
  return !!match && Array.isArray(cfg.model_patterns) && cfg.model_patterns.some(
    (p) => typeof p === "string" && match[1].includes(p.trim().toLowerCase()) && !!p.trim()
  );
}
function shouldActivateModel(model, cfg) {
  return cfg.enabled === true && !!model && isFlashModel(model, cfg);
}

// src/core/state.ts
import { createHash, randomUUID } from "node:crypto";
import fs4 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";
function statePathFor(sessionId) {
  const safeSid = createHash("sha256").update(sessionId).digest("hex");
  return path3.join(os2.tmpdir(), `deepseek_speedup_${safeSid}.json`);
}
function emptyState() {
  return { seen: {}, ro_streak: 0, blocked: 0, nudged: 0 };
}
function loadState(sessionId) {
  const p = statePathFor(sessionId);
  if (fs4.existsSync(p)) {
    try {
      const data = JSON.parse(fs4.readFileSync(p, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        return { ...emptyState(), ...data };
      }
    } catch {
    }
  }
  return emptyState();
}
function saveState(sessionId, state) {
  const target = statePathFor(sessionId);
  const temp = target + "." + randomUUID();
  fs4.writeFileSync(temp, JSON.stringify(state), { mode: 384, flag: "wx" });
  fs4.renameSync(temp, target);
}
function recover(lock) {
  try {
    const files = fs4.readdirSync(lock);
    if (files.length === 0) {
      if (Date.now() - fs4.statSync(lock).mtimeMs < 5e3) return false;
    } else {
      const owner = /^(\d+)-[0-9a-f-]{36}$/.exec(files[0]);
      if (files.length !== 1 || !owner) return false;
      try {
        process.kill(Number(owner[1]), 0);
        return false;
      } catch (error) {
        if (error.code !== "ESRCH") return false;
      }
      fs4.unlinkSync(path3.join(lock, files[0]));
    }
    fs4.rmdirSync(lock);
    return true;
  } catch {
    return false;
  }
}
function acquire(lock) {
  const token = process.pid + "-" + randomUUID();
  const staging = lock + "." + token;
  const deadline = performance.now() + 750;
  try {
    fs4.mkdirSync(staging, { mode: 448 });
    fs4.writeFileSync(path3.join(staging, token), "", { flag: "wx", mode: 384 });
    const wait = new Int32Array(new SharedArrayBuffer(4));
    do {
      if (!fs4.existsSync(lock) || recover(lock)) {
        try {
          fs4.renameSync(staging, lock);
          return token;
        } catch (error) {
          const code = error.code;
          if (code !== "ENOTEMPTY" && code !== "EEXIST") return;
        }
      }
      Atomics.wait(wait, 0, 0, 1 + Math.floor(Math.random() * 5));
    } while (performance.now() < deadline);
  } catch {
  } finally {
    if (fs4.existsSync(staging)) fs4.rmSync(staging, { recursive: true, force: true });
  }
}
function withSession(sid, run) {
  const lock = statePathFor(sid) + ".lock";
  const token = acquire(lock);
  if (!token) return;
  try {
    const state = loadState(sid);
    const before = JSON.stringify(state);
    const result = run(state);
    if (JSON.stringify(state) !== before) saveState(sid, state);
    return result;
  } finally {
    const released = lock + "." + token;
    fs4.renameSync(lock, released);
    fs4.unlinkSync(path3.join(released, token));
    fs4.rmdirSync(released);
  }
}

// src/core/session.ts
function dispatch(input) {
  const { hook, config, session } = input;
  const skip = { active: false };
  if (!config.enabled || !session.trim()) return skip;
  if (!["SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure"].includes(hook)) return skip;
  if (hook !== "SessionStart" && !input.toolName) return skip;
  return withSession(session, (state) => {
    const start = hook === "SessionStart";
    const model = resolveModel({
      event: input.model,
      transcript: input.model?.trim() || start ? void 0 : input.transcript?.(),
      state: start ? void 0 : state,
      env: input.env
    });
    if (start || model !== state.model) {
      const checkpoint = start && input.resumed && model === state.model ? state.last_checkpoint_nudge_turn : void 0;
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, emptyState(), { model });
      if (checkpoint) state.last_checkpoint_nudge_turn = checkpoint;
    }
    if (!shouldActivateModel(model, config)) return skip;
    if (start) {
      const context = buildSessionStartContext({ config });
      return { active: true, context: context ?? void 0 };
    }
    if (hook === "PreToolUse") {
      const r2 = handlePreToolUse({ ...input, state });
      return { active: true, decision: r2.blocked ? "block" : "allow", reason: r2.reason, context: r2.nudge };
    }
    const r = handlePostToolUse({ ...input, state, failed: hook === "PostToolUseFailure" });
    return { active: true, context: r.contexts.join("\n") || void 0 };
  }) ?? skip;
}

// src/adapters/claude-code/env.ts
var CLAUDE_MODEL_ENV_KEYS = ["ANTHROPIC_MODEL", "CLAUDE_MODEL"];
function detectModelFromEnv() {
  for (const key of CLAUDE_MODEL_ENV_KEYS) {
    const val = (process.env[key] ?? "").trim();
    if (val) return val;
  }
  return "";
}

// src/adapters/claude-code/transcript.ts
import fs5 from "node:fs";
function* readTailEvents(filePath, tailBytes) {
  let stat;
  try {
    stat = fs5.statSync(filePath);
    if (!stat.isFile()) return;
  } catch {
    return;
  }
  const offset = Math.max(0, stat.size - tailBytes);
  let data;
  try {
    const fd = fs5.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(stat.size - offset);
      fs5.readSync(fd, buf, 0, buf.length, offset);
      data = buf.toString("utf8");
    } finally {
      fs5.closeSync(fd);
    }
  } catch {
    return;
  }
  let lines = data.split("\n");
  if (offset > 0 && lines.length > 0) {
    lines = lines.slice(1);
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      if (ev && typeof ev === "object" && !Array.isArray(ev)) yield ev;
    } catch {
    }
  }
}
function detectModelFromTranscript(transcriptPath) {
  if (typeof transcriptPath !== "string" || !transcriptPath) return "";
  for (const ev of readTailEvents(transcriptPath, 256 * 1024)) {
    if (ev.type !== "assistant" || !ev.message || typeof ev.message !== "object") continue;
    const model = ev.message.model;
    if (typeof model === "string" && model.trim()) return model.trim();
  }
  return "";
}
function updateTranscriptTurns(transcriptPath, state) {
  state.turn_ids ??= [];
  const ids = state.turn_ids;
  if (typeof transcriptPath !== "string" || !transcriptPath) return ids.length;
  let size;
  try {
    size = fs5.statSync(transcriptPath).size;
  } catch {
    return ids.length;
  }
  let offset = Number(state.transcript_offset ?? 0);
  if (size < offset) {
    offset = 0;
    state.turn_ids = [];
  }
  if (size === offset) return (state.turn_ids ?? []).length;
  let chunk;
  try {
    const fd = fs5.openSync(transcriptPath, "r");
    try {
      chunk = Buffer.alloc(size - offset);
      fs5.readSync(fd, chunk, 0, chunk.length, offset);
    } finally {
      fs5.closeSync(fd);
    }
  } catch {
    return (state.turn_ids ?? []).length;
  }
  const lastNl = chunk.lastIndexOf(10);
  if (lastNl === -1) return (state.turn_ids ?? []).length;
  const consumed = chunk.subarray(0, lastNl + 1);
  state.transcript_offset = offset + consumed.length;
  state.turn_ids ??= [];
  const currentIds = state.turn_ids;
  const seen = new Set(currentIds);
  for (const raw of consumed.toString("utf8").split("\n")) {
    if (!raw.trim()) continue;
    let ev;
    try {
      ev = JSON.parse(raw);
    } catch {
      continue;
    }
    if (ev.type === "assistant" && ev.message && typeof ev.message === "object") {
      const mid = ev.message.id;
      if (typeof mid === "string" && mid && !seen.has(mid)) {
        seen.add(mid);
        currentIds.push(mid);
      }
    }
  }
  return currentIds.length;
}

// src/adapters/claude-code/hook_entry.ts
var MODEL_EVENT_KEYS = ["model", "model_id", "modelName"];
var hookStartedAt = Date.now();
function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}
`);
}
function eventModel(event) {
  for (const key of MODEL_EVENT_KEYS) {
    const val = event[key];
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}
function main() {
  const hookName = process.argv[2];
  if (!hookName) process.exit(0);
  let raw = "";
  try {
    raw = fs6.readFileSync(0, "utf8").trim();
  } catch {
    raw = "";
  }
  let event = {};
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
  const cwd = typeof event.cwd === "string" ? event.cwd : void 0;
  const reminders = [];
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
    callId: typeof event.tool_use_id === "string" ? event.tool_use_id : void 0,
    toolResponse: event.error ?? event.tool_response,
    interrupted: event.is_interrupt === true,
    resolveTurns: (state) => updateTranscriptTurns(event.transcript_path, state)
  });
  const logPath = result.active ? hookLogPath(cfg) : speedupEnv("HOOK_LOG");
  recordHook(logPath, hookStartedAt, hookName, event, result, reminders);
  if (result.decision === "block") {
    emit({
      hookSpecificOutput: {
        hookEventName: hookName,
        permissionDecision: "deny",
        permissionDecisionReason: result.reason
      }
    });
  } else if (result.context) {
    let additionalContext = result.context;
    if (reminders.includes("checkpoint"))
      additionalContext += " 可用 /deepseek-speedup:checkpoint 写入 ≤30 行 STATE.md，再按需 /clear。";
    emit({ hookSpecificOutput: { hookEventName: hookName, additionalContext } });
  }
}
var isMain = typeof process.argv[1] === "string" && fs6.existsSync(process.argv[1]) && fs6.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
export {
  main
};
