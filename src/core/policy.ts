import type { SpeedupConfig } from "./types.ts";

export function resolvePolicy(cfg: SpeedupConfig) {
  return {
    prompt: cfg.inject_efficiency_prompt ? "legacy" : "off",
    duplicate: cfg.block_duplicate_reads ? "persistent" : "off",
    failure: cfg.failure_enabled ? "repeated" : "off",
    exploration: cfg.exploration_enabled ? "classic" : "off",
    interval: Number.isSafeInteger(cfg.ro_limit) && cfg.ro_limit > 0 ? cfg.ro_limit : 5,
  } as const;
}
export type Policy = ReturnType<typeof resolvePolicy>;
