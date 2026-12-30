# DeepSeek Speedup

[English](README.en.md) · [更新日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [安全与隐私](SECURITY.md) · [MIT](LICENSE)

**给 DeepSeek Flash 的编程助手加几条规则，减少反复搜索和重复读取。**

DeepSeek Speedup 是为使用 Flash 的编程 Agent 开发的实验性工具。目前提供 **Claude Code** 插件，后续计划支持 **Codex** 等更多 Agent。

**v0.4.1 · Node.js ≥ 22.18 · 零第三方运行时依赖**

[一条命令安装](#一条命令安装) · [实测效果](#实测效果) · [支持的 Agent](#支持的-agent) · [更新与卸载](INSTALL.md) · [策略与限制](#策略与限制) · [评测目录](benchmarks/README.md)

## 一条命令安装

先配置好 Claude Code 使用 DeepSeek Flash。插件不提供模型或密钥。在终端任意目录执行以下命令。

```sh
claude plugin install deepseek-speedup --marketplace lee259/deepseek-speedup
```

重启 Claude Code 即可在各项目使用，无需手动克隆或构建。运行 `claude plugin list` 确认安装。旧版 CLI、从本地市场迁移及离线安装见[安装指南](INSTALL.md)。

## 为什么做 DeepSeek Speedup

把日常开发的主力模型换成 DeepSeek V4.1 Flash 后，我发现了一件挺矛盾的事。终端里的字刷得飞快，我却经常要等上一两分钟，才拿到一个能用的答案。

例如问“为什么改完配置，重启后又恢复了默认值？”模型找到读取和保存的位置后，有时还会换关键词继续搜索。反复阅读同一段代码会拖慢交付。

我希望把 **Flash 的低成本和高输出速度用在每天反复做的事上**。用低推理强度（`low`）梳理业务链路、审查一段改动，或照着项目里的现成写法补功能和测试。即使只用一两句话交代目标，也希望它能尽快找到依据、动手验证，让偶尔拖得特别长的等待少一些。

为此，插件会在连续搜索时提醒模型盘点已有证据，拦截对未变文件的重复读取，并在相同 Shell 错误连续出现时提醒排查。它不发起额外模型调用，也不切换模型或推理强度。

## 支持的 Agent

- **Claude Code（已支持）**。可以直接加载或通过本地市场安装。下文的命令和实测结果都来自 Claude Code。
- **Codex（计划中）**。尚未提供可直接安装的适配器，实际效果需要单独验证。
- **其他 Agent**。项目已提供[通用 JSON 接口](src/adapters/generic/README.md)。开发者可以把会话启动、工具调用及其结果接入同一套规则，具体对接由各 Agent 的适配器完成。

## 什么时候用

**最值得试的是只给目标、没给文件名的代码问答。** 比如“这个配置改完为什么重启又恢复了？”或“从付款到发奖，中间经过哪些校验？”先让 Flash 找出入口和关键分支，再对照源码检查它有没有漏掉异常路径。

如果已经知道要改哪个函数，插件能省下的探索时间通常有限。排查竞态、权限边界或数据丢失时，过早收敛还可能漏掉关键证据。可用 `/deepseek-speedup:config --no-exploration` 单独关闭探索提醒，或用 `DEEPSEEK_SPEEDUP_DISABLED=1 claude` 临时停用全部干预。已注入的提示仍在历史消息中，建议新开会话。

## 实测效果

在四个项目上做只读问答和小修复，另选其中一个项目做跨文件开发。三批都比较无插件与 v0.4.0 classic。以下为本机 Claude Code 使用 Flash、`low` 推理强度的结果。

| 任务 | 累计执行时间变化 | 更快的配对 | 首次通过（无插件 → classic） |
| --- | ---: | ---: | ---: |
| 缺少定位线索的只读问答 | −50.16% | 22/24 | 22/24 → 21/24 |
| 小范围修复 | −3.87% | 10/12 | 12/12 → 11/12 |
| 跨文件开发 | −0.85% | 3/6 | 5/6 → 4/6 |

时间包含模型补答或补改，排除外部验收和人工反馈等待。两组最终均通过这些任务的验收，但 **classic 在每批都多了一次返工**。只读问答的 24 对来自 8 道题各跑 3 轮，不能把这批结果当作通用提速承诺。

这批数据来自 v0.4.0，尚未在 v0.4.1 重测。[评测报告](benchmarks/README.md)包含返工案例和验收边界，可用 [42 对匿名数据](benchmarks/pairs.csv)和[复算脚本](benchmarks/verify.py)核对[逐题结果及耗时分布](benchmarks/results.md)。

## 只试一次

先确认 Claude Code 已能调用 DeepSeek Flash。插件不提供模型服务或 API 密钥。下载或克隆本项目后，在**准备修改的业务项目目录**中执行，将路径换成本地插件目录。

```bash
PLUGIN_DIR="/absolute/path/to/deepseek-speedup/plugin"
claude --plugin-dir "$PLUGIN_DIR" --effort low
```

仅本次启动加载，无需安装开发依赖 或构建。如果已通过市场安装，请直接运行 `claude --effort low`，避免重复加载。从源码使用时，也可以用 `"$PLUGIN_DIR/../scripts/launch.sh" --no-mcp` 临时关闭 MCP 并以 `low` 启动。

### 怎么确认生效？

1. 在 Claude Code 里运行 `/deepseek-speedup:config --effective`，检查 `enabled` 是否为 true、`exploration` 是否为 `classic`。已有配置优先。
2. 运行 `/deepseek-speedup:config --hook-log`，新开一个加载了插件的 Flash 会话，让模型读取一个项目文件。
3. 运行 `/deepseek-speedup:stats` 查看最近会话的 Hook 激活、提醒和拦截次数。短任务可能一次提醒也没有。检查完可用 `/deepseek-speedup:config --no-hook-log` 关闭日志。

只识别 `deepseek-flash`、`deepseek-v4-flash`、`deepseek-v4.1-flash` 及支持的供应商前缀、日期和上下文后缀。无法确认模型或缺少会话 ID 时跳过。若代理只暴露自定义别名，请先检查 Claude Code 实际记录的模型名。

## 查看会话统计

| 命令 | 查看范围 |
|---|---|
| `/deepseek-speedup:stats --today` | 今天各项目的会话、活跃时间、请求和干预 |
| `/deepseek-speedup:stats --days 7` | 最近七个自然日的每日统计，含今天 |
| `/deepseek-speedup:stats --current` | 当前会话诊断，可加 `--today` 只看今天 |

每日估算活跃时间排除超过五分钟的事件间隔，并合并重叠时段。累计请求时间保留并行会话的各自用时。全机统计包含评测会话。

运行 `/deepseek-speedup:stats -n 5` 查看最近五个会话，或用 `/deepseek-speedup:stats --session 会话ID` 定位一次任务。可以看到最慢的模型请求、首次编辑前的轮数、连续单查和工具报错。开启诊断日志后，还能区分 Hook 激活、实际提醒和拦截，查看 Hook 内部耗时与 P90。没有日志时，历史干预情况会标为未知。

[统计口径、JSON 输出和排查方法](docs/stats.md)

## 停用与迁移

- 临时跳过一次启动可运行 `DEEPSEEK_SPEEDUP_DISABLED=1 claude`。
- 持久停用用 `/deepseek-speedup:config --disable`，重新启用用 `/deepseek-speedup:config --enable`。
- 从旧版 `deepseek-tuner` 迁移时先移除旧插件。新版优先读写 `~/.deepseek-speedup/config.json`，文件不存在时回退读取旧配置。`classic` 的启动提示保留了旧名称。

## 策略与限制

新安装默认使用 `classic`。每放行第 5、10、15… 次连续的 Read、Grep 或 Glob 请求，插件就提示模型停止扩大搜索，尝试修改或交付。这条提示按次数触发，无法判断证据是否真的齐全。成功执行 Bash 或写入文件会重置计数。连续出现相同的 Shell 错误时，从第二次起提醒排查原因。插件不会硬拦截 Shell。

| Claude Code 命令 | 用途 |
| --- | --- |
| `/deepseek-speedup:config --effective` | 查看启停状态和实际规则 |
| `/deepseek-speedup:config --disable` | 停用全部干预，保留偏好 |
| `/deepseek-speedup:config --enable` | 按保存的偏好启用 |
| `/deepseek-speedup:config --classic` | 恢复默认规则，保留启停状态、日志和自定义工具及模型列表 |

v0.4.0 只保留 classic。用 `--no-exploration` 单独关闭探索提醒，`--disable` 停用整个插件。已移除详细启动提示和推理强度自动识别。旧配置中的 `off` 会迁移为独立开关，详见[进阶配置](docs/config.md)。

Bash 仅在执行结束或失败后触发 Hook。已移除递归搜索提醒，旧脚本需删除 `--recursive` 和 `--no-recursive`。

**缓存边界。** 仅当普通文件在读取前后版本一致且读取成功，后续完全相同的请求才可能被拦截。默认持续拦截，可用 `--no-duplicates` 关闭。Grep 和 Glob 仍计入探索次数，但不会因为目录时间戳未变而被阻止。失败的写操作也可能修改文件，因此会清空缓存。

## 数据与隐私

Hook 会在本机读取会话记录以识别模型和统计轮次，按会话在系统临时目录保存状态。诊断日志默认关闭。开启后向 `~/.deepseek-speedup/hooks.jsonl` 追加会话与工具调用 ID、工具名、提醒分类和耗时等元数据，不记录命令正文或工具输出。可用 `DEEPSEEK_SPEEDUP_HOOK_LOG` 指定路径，环境变量优先。日志不会自动清理，分享前请脱敏。

## 开发与验证

安装时无需构建。开发时使用 pnpm 10.34.5 和锁文件安装工具。修改源码后同步提交 `plugin/hooks/entry.mjs` 和 `plugin/bin/` 的生成文件，勿手改产物。

```bash
pnpm install --frozen-lockfile
pnpm run format
pnpm run build:hook
pnpm run check
pnpm run check:install  # 需要 Claude Code，使用临时用户目录
pnpm run package:plugin # 需要 zip，生成本地安装包和校验文件
```

详见[发布检查](docs/release.md)。命令行环境变量只在当前进程生效，修改其他选项不会保存临时覆盖值。锁持有进程退出后可自动恢复。遇到活跃锁时最多尝试约 750 毫秒，随后跳过本次处理。

想自己测效果，建议固定模型、推理强度和代码起点，先跑无插件基线，再加载插件，用相同测试验收两份补丁。超时和失败也要保留。自行调用模型评测可能产生费用，详见[实验说明](benchmarks/README.md)。

## 代码结构

[会话入口](src/core/session.ts) 负责模型识别、会话状态与事件分发。[预设](src/core/policy.ts) 把配置解析为实际开关，[工具事件处理](src/core/guard.ts) 负责按顺序调用各个机制。

| 机制 | 入口 | 职责 |
| --- | --- | --- |
| 启动提示 | [prompt.ts](src/core/prompt.ts) | 生成会话开始时的效率提示 |
| 探索提醒 | [exploration.ts](src/core/exploration.ts) | 按连续只读次数提醒 |
| 重复读取 | [duplicate.ts](src/core/duplicate.ts) | 配对工具请求和返回，核验文件版本 |
| 失败提醒 | [failure.ts](src/core/failure.ts) | 归一化错误摘要并跟踪连续失败 |
| 断点 | [checkpoint.ts](src/core/checkpoint.ts) | 按 API 轮次提醒，默认关闭 |
| 诊断 | [telemetry.ts](src/adapters/claude-code/telemetry.ts) | 直接记录事件分类，避免提示文案变化影响统计 |

接入其他 Agent 时可调用 `dispatch`，或参考 [Generic JSON 接口](src/adapters/generic/README.md)。
