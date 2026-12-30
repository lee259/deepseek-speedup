# Changelog

## 0.4.1 · 2026-12-30

- Retry session lock collisions even when the previous owner has already exited. Release the directory atomically before cleaning up the owner marker.
- Stagger retries and allow about 750 ms for contention. Hooks still skip processing on timeout.
- Test a disappearing lock and verify all 300 updates from 12 concurrent processes. No changes to classic prompts or thresholds.

## 0.4.0 · 2026-12-30

- Document single-command installation and check installation, updates and removal in an isolated Claude Code profile.

- Remove recursive search hints and Bash PreToolUse. Bash completion invalidates reads in all modes. Remove `--recursive` and `--no-recursive` from scripts. Move shell classification helpers to benchmark replay and drop `countShell` and `recursive` from effective settings.
- Remove detailed prompts, automatic effort detection and the off preset. Use `--no-exploration` to disable exploration reminders independently. Stored off settings migrate to switches. Duplicate blocking is persistent when enabled.

- Focus setup on enabling and disabling classic. Remove fixed and adaptive from the runtime and CLI. Stored values resolve to classic. Remove obsolete strategy arguments from scripts. Move individual controls to `--help-advanced`.
- Add `--classic` to explicitly restore the default rules while keeping activation, diagnostics and custom model and tool lists. The default prompt and interval are unchanged.
- Separate historical benchmark results from the new evaluation plan.

## 0.3.1 · 2026-12-29

- Install only the self-contained `plugin/` directory. The local marketplace stays at the repository root. For a direct launch, change `--plugin-dir /path/to/deepseek-speedup` to `--plugin-dir /path/to/deepseek-speedup/plugin`.
- Keep environment overrides out of saved preferences. Recover abandoned locks and bound session lock contention to approximately 100 ms. A busy hook skips its decision instead of delaying the session indefinitely.
- Add standalone config and stats bundles, an installation inventory check, isolated install tests, CI, and a locked developer toolchain.
- Preserve the 0.3.0 prompts, model selection, and exploration thresholds. Benchmark numbers in this release refer to earlier versions.

## 0.3.0

Separated the guard policies, fixed failure-event tracking and stopped using directory timestamps to block searches.
