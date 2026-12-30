import type { SessionState, SpeedupConfig } from "./types.ts";

export type Reminder = "classic" | "failure" | "checkpoint";

export interface PreToolUseInput {
  onReminder?: (kind: Reminder) => void;
  config: SpeedupConfig;
  state: SessionState;
  callId?: string;
  toolName: string;
  toolInput: unknown;
  cwd?: string;
}

export interface PreToolUseResult {
  blocked: boolean;
  reason?: string;
  nudge?: string;
}

export interface PostToolUseInput extends PreToolUseInput {
  toolResponse?: unknown;
  failed?: boolean;
  interrupted?: boolean;
  /**
   * Harness 侧可提供当前会话的 API 轮数：
   * - 直接给数字：turns
   * - 或给回调，从 state 增量计算并写回（如 Claude Code 解析 transcript jsonl）
   */
  turns?: number;
  resolveTurns?: (state: SessionState) => number;
}

export interface PostToolUseResult {
  contexts: string[];
}
