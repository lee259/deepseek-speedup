import crypto from "node:crypto";
import type { JsonObject } from "./types.ts";
import type { PostToolUseInput } from "./events.ts";
import type { Policy } from "./policy.ts";
import { shellCommandOf } from "./readonly.ts";
import { signature } from "./signature.ts";

const FAIL_LINE_RE =
  /(^FAIL\b|AssertionError|TypeError|ReferenceError|SyntaxError|error TS\d+|✗|×\s+\S|\b\d+\s+failed\b|Traceback|Error:)/i;

/** Extract a normalized failure fingerprint from a shell tool response, or null if passed. */
export function extractShellErrorSig(toolResponse: unknown, _classic = false): string | null {
  const chunks: string[] = [];
  let exitCode: number | null = null;
  if (toolResponse && typeof toolResponse === "object" && !Array.isArray(toolResponse)) {
    const r = toolResponse as JsonObject;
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
  if (exitCode === 0 || (!combined && exitCode === null)) return null;

  const matched: string[] = [];
  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (FAIL_LINE_RE.test(line)) {
      // Strip volatile timings like "123ms"
      const norm = line.replace(/\b\d+(\.\d+)?(?:ms|s)\b/g, "<T>");
      matched.push(norm.slice(0, 140));
      if (matched.length >= 3) break;
    }
  }

  if (matched.length === 0 && (exitCode === null || exitCode === 0)) return null;
  if (matched.length === 0) matched.push(`exit:${exitCode}`);
  const key = matched.join("|");
  return crypto.createHash("sha1").update(key, "utf8").digest("hex").slice(0, 12);
}

export function failureReminder(input: PostToolUseInput, toolInput: JsonObject, mode: Policy["failure"]) {
  const { state, config } = input;
  const command = String(shellCommandOf(toolInput)).trim();
  const error =
    input.interrupted || mode === "off"
      ? null
      : (extractShellErrorSig(input.toolResponse) ??
        (input.failed ? signature(input.toolName, { error: input.toolResponse, command }) : null));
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

  return (
    `[deepseek-tuner 振荡提醒] 相同测试/构建报错已连续出现 ${count} 次。` +
    "请停止局部补丁式微调，先退一步重新核对完整状态流转；" +
    "若仍卡住，建议升级推理强度（high）或切换更强模型收口。"
  );
}
