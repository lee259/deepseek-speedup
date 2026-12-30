import { buildSessionStartContext, handlePostToolUse, handlePreToolUse } from "./guard.ts";
import { resolveModel, shouldActivateModel } from "./model.ts";
import { emptyState, withSession } from "./state.ts";
import type { SessionState, SpeedupConfig } from "./types.ts";

interface Event {
  onReminder?: (kind: import("./events.ts").Reminder) => void;
  hook: string;
  session: string;
  resumed?: boolean;
  config: SpeedupConfig;
  model?: string;
  transcript?: () => string;
  env?: string;
  toolName: string;
  toolInput: unknown;
  callId?: string;
  cwd?: string;
  toolResponse?: unknown;
  interrupted?: boolean;
  resolveTurns?: (state: SessionState) => number;
}

export type Result = {
  active: boolean;
  decision?: "allow" | "block";
  reason?: string;
  context?: string;
};

export function dispatch(input: Event): Result {
  const { hook, config, session } = input;
  const skip = { active: false };
  if (!config.enabled || !session.trim()) return skip;
  if (!["SessionStart", "PreToolUse", "PostToolUse", "PostToolUseFailure"].includes(hook)) return skip;
  if (hook !== "SessionStart" && !input.toolName) return skip;
  return (
    withSession<Result>(session, (state) => {
      const start = hook === "SessionStart";
      const model = resolveModel({
        event: input.model,
        transcript: input.model?.trim() || start ? undefined : input.transcript?.(),
        state: start ? undefined : state,
        env: input.env,
      });
      if (start || model !== state.model) {
        // Never reuse read approvals or in-flight calls across a resume.
        const checkpoint =
          start && input.resumed && model === state.model ? state.last_checkpoint_nudge_turn : undefined;
        for (const key of Object.keys(state)) delete state[key];
        Object.assign(state, emptyState(), { model });
        if (checkpoint) state.last_checkpoint_nudge_turn = checkpoint;
      }
      if (!shouldActivateModel(model, config)) return skip;
      if (start) {
        const context = buildSessionStartContext({ config });
        return { active: true, context: context ?? undefined };
      }
      if (hook === "PreToolUse") {
        const r = handlePreToolUse({ ...input, state });
        return { active: true, decision: r.blocked ? "block" : "allow", reason: r.reason, context: r.nudge };
      }
      const r = handlePostToolUse({ ...input, state, failed: hook === "PostToolUseFailure" });
      return { active: true, context: r.contexts.join("\n") || undefined };
    }) ?? skip
  );
}
