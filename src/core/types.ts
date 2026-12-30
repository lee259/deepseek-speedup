export type JsonObject = Record<string, unknown>;

export type SpeedupConfig = {
  enabled: boolean;
  exploration_enabled: boolean;
  ro_limit: number;
  fail_limit: number;
  block_duplicate_reads: boolean;
  inject_efficiency_prompt: boolean;
  /** 仅对 DeepSeek Flash 系列生效：模型名需同时命中 pattern 且包含 "flash" */
  model_patterns: string[];
  checkpoint_enabled: boolean;
  failure_enabled: boolean;
  config_version?: number;
  checkpoint_turn_limit: number;
  checkpoint_interval: number;
  /** Harness 中表示只读文件/搜索工具的工具名（多 Harness 适配可改） */
  readonly_tools: string[];
  /** Harness 中表示 Shell 执行的工具名（多 Harness 适配可改） */
  bash_tools: string[];
  [key: string]: unknown;
};

export type SessionState = {
  model?: string;
  seen: Record<string, string>;
  pending?: Record<string, string>;
  ro_streak: number;
  blocked: number;
  nudged: number;
  last_error_sig?: string;
  error_streak?: number;
  transcript_offset?: number;
  turn_ids?: string[];
  last_checkpoint_nudge_turn?: number;
  [key: string]: unknown;
};

/** @deprecated Use SpeedupConfig. */
export type TunerConfig = SpeedupConfig;
