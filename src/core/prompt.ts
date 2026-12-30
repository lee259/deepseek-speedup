import type { SpeedupConfig } from "./types.ts";

export const EFFICIENCY_BRIEF =
  "[deepseek-tuner 已启用] 执行效率约束：优先采用最简单可行方案；拿到足够证据后立刻动手，避免翻看无关文件；" +
  "状态未变时不要重复执行相同只读调用；独立只读操作尽量合并；满足验收条件后立即收敛并停止探索。";

export function buildSessionStartContext({ config }: { config: SpeedupConfig }): string | null {
  return config.inject_efficiency_prompt ? EFFICIENCY_BRIEF : null;
}
