import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SpeedupConfig } from "./types.ts";

export const CONFIG_PATH = path.join(os.homedir(), ".deepseek-speedup", "config.json");

const legacyPath = path.join(os.homedir(), ".deepseek-tuner", "config.json");

export function speedupEnv(key: "HOOK_LOG" | "DISABLED" | "RO_LIMIT" | "MODEL") {
  return process.env["DEEPSEEK_SPEEDUP_" + key] ?? process.env["DEEPSEEK_TUNER_" + key];
}

export const DEFAULT_CONFIG: SpeedupConfig = {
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
  bash_tools: ["Bash", "bash", "shell", "exec"],
};

export function loadStoredConfig(): SpeedupConfig {
  const cfg: SpeedupConfig = { ...DEFAULT_CONFIG };
  const source = fs.existsSync(CONFIG_PATH) ? CONFIG_PATH : legacyPath;
  if (fs.existsSync(source)) {
    try {
      const userCfg = JSON.parse(fs.readFileSync(source, "utf8"));
      if (userCfg && typeof userCfg === "object" && !Array.isArray(userCfg)) {
        for (const key of Object.keys(cfg)) if (Object.hasOwn(userCfg, key)) cfg[key] = userCfg[key];
        // Migrate switches on read. Only explicit config edits write them back.
        cfg.config_version = DEFAULT_CONFIG.config_version;
        if (userCfg.ro_strategy === "off") {
          cfg.exploration_enabled = false;
          cfg.failure_enabled = userCfg.failure_enabled === true;
        } else if (
          userCfg.failure_enabled == null ||
          (!userCfg.config_version && userCfg.ro_strategy === "classic")
        ) {
          cfg.failure_enabled = true;
        }
      }
    } catch {
      // ignore malformed config
    }
  }
  return cfg;
}

export function loadConfig(): SpeedupConfig {
  const cfg = loadStoredConfig();
  // These overrides live only for this process.
  if (speedupEnv("DISABLED") === "1") cfg.enabled = false;
  const limit = speedupEnv("RO_LIMIT");
  if (limit && /^\d+$/.test(limit) && Number.isSafeInteger(Number(limit)) && Number(limit) > 0)
    cfg.ro_limit = Number(limit);
  return cfg;
}

export function saveConfig(cfg: SpeedupConfig): string {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(cfg, null, 2)}\n`, "utf8");
  return CONFIG_PATH;
}

export function hookLogPath(cfg: SpeedupConfig) {
  return (
    speedupEnv("HOOK_LOG") ??
    (cfg.hook_log === true ? path.join(path.dirname(CONFIG_PATH), "hooks.jsonl") : undefined)
  );
}
