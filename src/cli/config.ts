#!/usr/bin/env node
// CLI to inspect / update ~/.deepseek-speedup/config.json (Harness-agnostic)

import { DEFAULT_CONFIG, loadConfig, loadStoredConfig, saveConfig } from "../core/config.ts";
import { resolvePolicy } from "../core/policy.ts";

function usage(): void {
  console.log(
    [
      "用法: config [--effective | --enable | --disable | --classic]",
      "无参数查看配置，--effective 查看当前生效设置。",
      "--enable / --disable 启停整个插件，保留已有选项。",
      "--classic 恢复默认提醒与保护规则，不改变启停状态或日志。",
      "--hook-log / --no-hook-log 开关诊断日志。更多选项见 --help-advanced。",
    ].join("\n"),
  );
}

const switches = {
  checkpoint: "checkpoint_enabled",
  prompt: "inject_efficiency_prompt",
  duplicates: "block_duplicate_reads",
  failure: "failure_enabled",
  exploration: "exploration_enabled",
  "hook-log": "hook_log",
} as const;

const limits = {
  "--ro-limit": "ro_limit",
  "--checkpoint-turn-limit": "checkpoint_turn_limit",
  "--checkpoint-interval": "checkpoint_interval",
} as const;

function invalid(message: string): never {
  console.error(message);
  process.exit(2);
}

function main(): void {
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
        "--checkpoint-turn-limit N / --checkpoint-interval N  可选断点设置",
      ].join("\n"),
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
          checkpoint: cfg.checkpoint_enabled,
        },
        null,
        2,
      ),
    );
    return;
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--classic") {
      if (args.length !== 1) invalid("--classic 请单独使用");
      // Preserve enabled, logging, and custom tool/model lists.
      for (const key of ["fail_limit", ...Object.values(limits), ...Object.values(switches)]) {
        if (key !== "hook_log") cfg[key] = DEFAULT_CONFIG[key];
      }
    } else if (Object.hasOwn(limits, arg)) {
      const value = args[++i];
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
        invalid(`${arg} 需要正整数`);
      cfg[limits[arg as keyof typeof limits]] = Number(value);
    } else if (arg === "--auto-failure") {
      cfg.failure_enabled = true;
    } else if (arg === "--enable" || arg === "--disable") {
      cfg.enabled = arg === "--enable";
    } else {
      const match = /^--(no-)?(.+)$/.exec(arg);
      if (!match || !Object.hasOwn(switches, match[2])) invalid(`未知参数: ${arg}`);
      cfg[switches[match[2] as keyof typeof switches]] = !match[1];
    }
  }
  if (args.length) console.error(`已写入 ${saveConfig(cfg)}`);
  console.log(JSON.stringify(cfg, null, 2));
}

main();
