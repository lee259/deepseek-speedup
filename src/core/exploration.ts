import type { Policy } from "./policy.ts";
import type { SessionState } from "./types.ts";

export function beforeRead(state: SessionState, policy: Policy) {
  if (policy.exploration !== "classic") return;
  const count = ++state.ro_streak;
  if (count % policy.interval === 0) {
    return (
      `你已连续执行 ${count} 次只读探索，当前上下文已经足够推进。` +
      "请停止继续扩大搜索，直接执行下一步具体修改或输出最终结论。"
    );
  }
}
