# DeepSeek Speedup

[中文](README.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

**Reduce repeated searches and redundant file reads in coding agents using DeepSeek Flash.**

DeepSeek Speedup is an experimental tool for coding agents that use Flash. **Claude Code** is supported today. **Codex** and other agents are planned.

**v0.4.1 · Node.js ≥ 22.18 · No third-party runtime dependencies**

## Install in one command

Configure Claude Code to use DeepSeek Flash, then run this from any directory.

```sh
claude plugin install deepseek-speedup --marketplace lee259/deepseek-speedup
```

Restart Claude Code and check `claude plugin list`. No manual clone or build is needed. See [installation, migration, updates and removal](INSTALL.md).

## Why build this?

When I switched to DeepSeek V4.1 Flash for everyday development, tokens flew by in the terminal. I could still wait a minute or two for a useful answer.

For example, “Why does my setting revert after restart?” Flash may find both the save and load paths and still spend several rounds repeating similar searches.

I want to put Flash’s low cost and fast output to work on tasks I do every day with `low` reasoning effort. That includes tracing a flow, reviewing a change, and following an existing pattern to add a feature and tests. A short request should be enough to get started. The goal is to reduce both typical wait times and occasional long delays while keeping essential checks.

The plugin nudges Flash to assess the evidence after repeated searches, blocks redundant reads of unchanged files and flags repeated shell failures. It adds no model calls and does not switch models or reasoning effort.

## Agent support

- **Claude Code** has an installable plugin. All commands and measurements below apply to Claude Code.
- **Codex** support is planned. There is no ready-to-install adapter or performance data yet.
- **Other agents** can integrate the shared rules through the [generic JSON interface](src/adapters/generic/README.md) by mapping session and tool events to it.

## Try without installing

If you have not installed the plugin, you can load it for one session from your project directory.

```sh
claude --plugin-dir "/absolute/path/to/deepseek-speedup/plugin" --effort low
```

Run `/deepseek-speedup:config --effective` to inspect the active settings. The default `classic` strategy nudges every five consecutive Read, Grep or Glob requests. It cannot know whether the evidence is sufficient. Successful writes and Bash calls reset the count. Identical, successfully completed file reads can be blocked until the file version changes. Search results are never blocked on the basis of a directory timestamp.

- Use `DEEPSEEK_SPEEDUP_DISABLED=1 claude` to skip interventions for one session. Start fresh to avoid carrying earlier prompts forward.
- Run `/deepseek-speedup:config --disable` to disable all interventions and `--enable` to resume with saved preferences.
- Run `/deepseek-speedup:config --classic` to restore the default rules without changing activation, logging or custom tool and model lists. Use `--no-exploration` to stop only exploration reminders. Version 0.4.0 removes strategy selection, detailed prompts and automatic effort detection.
- Use `/deepseek-speedup:config --hook-log` and `/deepseek-speedup:stats` for local diagnostics. Turn logging off with `--no-hook-log`. See [privacy](SECURITY.md) and [advanced options](docs/config.md).

Bash triggers only post hooks. Recursive search hints have been removed. Drop `--recursive` and `--no-recursive` from scripts.

Use `/deepseek-speedup:stats --today` or `--days 7` for local calendar days across projects. Estimated active time merges overlaps and excludes gaps over five minutes. Use `--current` for this session, optionally with `--today`. Use `/deepseek-speedup:stats -n 5` or `--session ID` to inspect request timing, turns before the first edit, query streaks and tool errors. Hook diagnostics distinguish activation from reminders and blocks. Missing logs leave intervention status unknown. [Metrics and JSON fields (Chinese)](docs/stats.md)

## When to try it

Try classic when you know the question but have few clues about where to look. For example, “Why does this setting revert after a restart?” Check the answer against the code, especially exceptions and fallback paths. A reminder counts tool calls and cannot tell whether Flash has gathered enough evidence.

For a known one-line fix there may be little exploration to save. When investigating races, permission checks or data loss, consider disabling exploration reminders with `/deepseek-speedup:config --no-exploration`. To skip all interventions for a session, start a fresh session with `DEEPSEEK_SPEEDUP_DISABLED=1 claude`.

## What we measured

We compared v0.4.0 classic with no plugin in local Claude Code sessions using Flash at `low` effort. The first two studies covered four projects. The third used one of those projects.

| Task | Change in total runtime | Faster pairs | First pass, baseline → classic |
| --- | ---: | ---: | ---: |
| Read-only questions with few location clues | −50.16% | 22/24 | 22/24 → 21/24 |
| Small fixes | −3.87% | 10/12 | 12/12 → 11/12 |
| Multi-file changes | −0.85% | 3/6 | 5/6 → 4/6 |

Runtime includes retries and excludes external grading and human feedback time. Both arms eventually passed all checks in these studies. **Classic needed one extra retry in each study.** The 24 read-only pairs cover eight questions repeated three times. These results do not establish a general speedup.

These v0.4.0 results have not been rerun on v0.4.1. See the [evaluation report](benchmarks/README.md) for rework and missed edge cases. Recalculate the [per-task results and timing distributions](benchmarks/results.md) from [42 anonymized pairs](benchmarks/pairs.csv) with the [offline script](benchmarks/verify.py).
