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
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(cfg, null, 2)}
`, "utf8");
  return CONFIG_PATH;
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

// src/cli/config.ts
function usage() {
  console.log(
    [
      "用法: config [--effective | --enable | --disable | --classic]",
      "无参数查看配置，--effective 查看当前生效设置。",
      "--enable / --disable 启停整个插件，保留已有选项。",
      "--classic 恢复默认提醒与保护规则，不改变启停状态或日志。",
      "--hook-log / --no-hook-log 开关诊断日志。更多选项见 --help-advanced。"
    ].join("\n")
  );
}
var switches = {
  checkpoint: "checkpoint_enabled",
  prompt: "inject_efficiency_prompt",
  duplicates: "block_duplicate_reads",
  failure: "failure_enabled",
  exploration: "exploration_enabled",
  "hook-log": "hook_log"
};
var limits = {
  "--ro-limit": "ro_limit",
  "--checkpoint-turn-limit": "checkpoint_turn_limit",
  "--checkpoint-interval": "checkpoint_interval"
};
function invalid(message) {
  console.error(message);
  process.exit(2);
}
function main() {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help")) {
    usage();
    return;
  }
  if (args.length === 1 && args[0] === "--help-advanced") {
    console.log(
      [
        "--ro-limit N  设置连续只读提醒间隔",
        ...Object.keys(switches).map((key) => `--[no-]${key}`),
        "--auto-failure  启用失败提醒（同 --failure）",
        "--checkpoint-turn-limit N / --checkpoint-interval N  可选断点设置"
      ].join("\n")
    );
    return;
  }
  const cfg = args.length === 0 || args.includes("--effective") ? loadConfig() : loadStoredConfig();
  if (args.length === 1 && args[0] === "--effective") {
    console.log(
      JSON.stringify(
        {
          enabled: cfg.enabled,
          ...resolvePolicy(cfg),
          checkpoint: cfg.checkpoint_enabled
        },
        null,
        2
      )
    );
    return;
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--classic") {
      if (args.length !== 1) invalid("--classic 请单独使用");
      for (const key of ["fail_limit", ...Object.values(limits), ...Object.values(switches)]) {
        if (key !== "hook_log") cfg[key] = DEFAULT_CONFIG[key];
      }
    } else if (Object.hasOwn(limits, arg)) {
      const value = args[++i];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
        invalid(`${arg} 需要正整数`);
      cfg[limits[arg]] = Number(value);
    } else if (arg === "--auto-failure") {
      cfg.failure_enabled = true;
    } else if (arg === "--enable" || arg === "--disable") {
      cfg.enabled = arg === "--enable";
    } else {
      const match = /^--(no-)?(.+)$/.exec(arg);
      if (!match || !Object.hasOwn(switches, match[2])) invalid(`未知参数: ${arg}`);
      cfg[switches[match[2]]] = !match[1];
    }
  }
  if (args.length) console.error(`已写入 ${saveConfig(cfg)}`);
  console.log(JSON.stringify(cfg, null, 2));
}
main();
