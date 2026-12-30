import type { PostToolUseInput } from "./events.ts";

export function checkpointReminder(input: PostToolUseInput) {
  const { config: cfg, state } = input;
  if (!cfg.checkpoint_enabled) return;
  const turns =
    typeof input.resolveTurns === "function"
      ? input.resolveTurns(state)
      : typeof input.turns === "number"
        ? input.turns
        : 0;
  if (turns > 0) {
    const limit = Math.max(1, Number.parseInt(String(cfg.checkpoint_turn_limit ?? 12), 10) || 12);
    const interval = Math.max(1, Number.parseInt(String(cfg.checkpoint_interval ?? 40), 10) || 40);
    const lastNudge = Number(state.last_checkpoint_nudge_turn ?? 0);
    if (turns >= limit && (!lastNudge || turns < lastNudge || turns - lastNudge >= interval)) {
      state.last_checkpoint_nudge_turn = turns;
      return (
        `[deepseek-speedup 断点提醒] 当前会话已累计 ${turns} 轮 API 往返，` +
        "若上下文较长且已到阶段边界，可记录已验证事实、失败项和下一步。"
      );
    }
  }
}
