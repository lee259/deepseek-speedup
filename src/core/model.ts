import type { SessionState, SpeedupConfig } from "./types.ts";

/**
 * Resolve the active model from harness-provided candidates.
 * Cache is empty by design: each Harness adapter supplies its own sources
 * (hook payload, transcript/log, session state, env vars).
 */
export function resolveModel(candidates: {
  event?: string;
  transcript?: string;
  state?: SessionState;
  env?: string;
}): string {
  const first = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "");
  const fromEvent = first(candidates.event);
  if (fromEvent) return fromEvent;
  const fromTranscript = first(candidates.transcript);
  if (fromTranscript) return fromTranscript;
  const fromState = first(candidates.state?.model);
  if (fromState) return fromState;
  return first(candidates.env);
}

/** Only recognized model IDs. User patterns can narrow this list. */
export function isFlashModel(model: string, cfg: SpeedupConfig): boolean {
  const id = model.trim().toLowerCase().split("/").at(-1) ?? "";
  const match = /^(deepseek-(?:v4(?:\.1)?-)?flash)(?:-\d{4,8})?(?:\[\d+[km]\])?$/.exec(id);
  return (
    !!match &&
    Array.isArray(cfg.model_patterns) &&
    cfg.model_patterns.some(
      (p) => typeof p === "string" && match[1].includes(p.trim().toLowerCase()) && !!p.trim(),
    )
  );
}

export function shouldActivateModel(model: string, cfg: SpeedupConfig): boolean {
  return cfg.enabled === true && !!model && isFlashModel(model, cfg);
}
