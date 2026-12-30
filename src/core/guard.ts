import { isReadonlyTool, isShellTool, normalizeToolInput } from "./readonly.ts";
import { resolvePolicy } from "./policy.ts";
import { readIdentity, checkDuplicate, trackRead, finishRead } from "./duplicate.ts";
import { beforeRead } from "./exploration.ts";
import { failureReminder } from "./failure.ts";
import { checkpointReminder } from "./checkpoint.ts";
import type {
  PreToolUseInput,
  PreToolUseResult,
  PostToolUseInput,
  PostToolUseResult,
  Reminder,
} from "./events.ts";

export * from "./events.ts";
export * from "./prompt.ts";
export { extractShellErrorSig } from "./failure.ts";

function classify(input: PreToolUseInput) {
  const { config, toolName } = input;
  const policy = resolvePolicy(config);
  const args = normalizeToolInput(input.toolInput, input.cwd);
  const shell = isShellTool(toolName, config);
  const read = !shell && isReadonlyTool(toolName, config);
  return { policy, args, shell, read };
}

export function handlePreToolUse(input: PreToolUseInput): PreToolUseResult {
  const { state, toolName, callId } = input;
  const { policy, args, read } = classify(input);
  if (!read) return { blocked: false };
  const id = readIdentity(toolName, args, callId, policy);
  const reason = checkDuplicate(state, id, policy.duplicate);
  if (reason) return { blocked: true, reason };
  if (id.version) trackRead(state, id);
  const nudge = beforeRead(state, policy);
  if (!nudge) return { blocked: false };
  state.nudged++;
  input.onReminder?.("classic");
  return { blocked: false, nudge };
}

export function handlePostToolUse(input: PostToolUseInput): PostToolUseResult {
  const { state, toolName, callId } = input;
  const { policy, args, shell, read } = classify(input);
  const contexts: string[] = [];
  function append(kind: Reminder, message?: string) {
    if (!message) return;
    input.onReminder?.(kind);
    contexts.push(message);
  }

  if (read) {
    const id = readIdentity(toolName, args, callId, policy);
    finishRead(state, id, !input.failed && !input.interrupted);
  } else {
    // A failed command can still have modified files. Invalidate reads without
    // losing the exploration streak or skipping failure processing.
    state.seen = {};
    state.pending = {};
    if (!input.failed && !input.interrupted) {
      state.ro_streak = 0;
    }
  }
  if (shell) append("failure", failureReminder(input, args, policy.failure));
  append("checkpoint", checkpointReminder(input));
  return { contexts };
}
