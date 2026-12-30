# 会话统计与诊断

在 Claude Code 中运行 `/deepseek-speedup:stats` 查看最近三个会话。也可在仓库根目录直接运行下列命令，不会向模型发请求。斜杠命令由 Claude Code 调用脚本并解释输出，可能产生正常模型用量。

```sh
node plugin/bin/stats.mjs -n 10
node plugin/bin/stats.mjs --session <完整会话ID>
node plugin/bin/stats.mjs "/path/to/session.jsonl" --hook-log "/path/to/hooks.jsonl" --json
```

`--session` 按文件名精确匹配。自动发现只查看 `$CLAUDE_CONFIG_DIR/projects` 下各项目的顶层会话，默认配置目录为 `~/.claude`，按文件修改时间排序。导出或改名的会话请直接给路径，可同时指定多份文件。未选日期时统计整个文件，包含续跑。

## 按天和当前会话

```text
/deepseek-speedup:stats --today
/deepseek-speedup:stats --days 7
/deepseek-speedup:stats --current
/deepseek-speedup:stats --current --today
```

- 使用本机时区，`--days N` 取含今天的最近 1 至 366 个自然日。每天按实际事件归属统计，同一会话可以跨多天。默认扫描所有项目的顶层会话，含自动化测试。指定文件或会话可缩小范围。日期模式下 `-n` 只限制每天展示的明细数量，汇总和 JSON 仍覆盖所有选中的文件。
- `--current` 使用 Claude Code 注入的 `CLAUDE_SESSION_ID`。普通终端没有这个变量时请用 `--session`。缺少 ID 或找不到对应文件会报错，不会回退到最近的其他会话。使用日期筛选时，轮次和首次编辑均从该日片段起算。
- 估算活跃秒数 `active_s` 累加相邻对话、请求或工具启动事件之间不超过 5 分钟的间隔。超过 5 分钟的整段不计，少于两个时间点时显示未知。日汇总对各会话区间取并集，重叠时段只计一次。它可能包含短暂停顿、漏掉长耗时操作，不能等同于工时。活跃期非思考速度按非思考输出量除以估算活跃秒数计算，原 JSON 的 effective_non_thinking_tps 仍按原跨度计算。
- 日期模式将同一模型响应的分块归到末块所在日，跨午夜请求的完整窗口归入该日。工具和 Hook 记录按自身时间戳归日。请求时间累计而不去重，并行工作时可能超过活跃时间。未使用可能包含跨日用量的 result 汇总。缺少时间戳的记录无法按日归类，受损行和无时间戳的相关事件数量会单列。
- 日期模式 `--json` 返回 `days[].summary` 和 `days[].sessions`，未选日期仍返回原有数组。关注 `timed_requests / api_turns` 和 `hook_sessions / sessions` 两个覆盖比例。提醒与拦截仅来自当日有日志的会话，覆盖为零时返回 null。

## 插件有没有干预

| hook_status | 可以确认的事实 |
|---|---|
| active | 有激活的 Hook 事件。只有 reminders 或 blocked 非零才表明记录到了提醒或拦截。启动提示不计入探索提醒。 |
| inactive | 匹配的记录均未激活。检查当前启停配置、模型名和会话标识。 |
| disabled | 本次统计未配置日志来源。 |
| unreadable | 指定的日志不存在或无法读取。 |
| unmatched | 日志可读，但找不到该会话。核对日志路径与开启时间。 |

最后三种状态都无法确认历史激活情况。默认日志关闭。需要时运行 `/deepseek-speedup:config --hook-log`，新开 Flash 会话完成任务后检查，再用 `/deepseek-speedup:config --no-hook-log` 关闭。stats 的 `--hook-log 文件` 只指定本次读取的文件，不修改配置。多文件统计只读一次 Hook 日志。优先用会话内容的 ID 关联，缺失时用文件名。

Hook 激活数按事件计，一次工具调用可有前后两条记录。提醒按事件计，一条事件可包含多个分类。旧日志缺失分类时显示未分类。内部累计与 P90 仅统计有 dur_ms 的事件，不含进程启动，不能从端到端时间直接扣除。最慢工具仅覆盖有记录的工具耗时。当前模型过滤和配置提示只能帮助排查，不能还原当时设置。

## 如何读耗时和查询

- `duration_s` 优先用 result 报告的时长，否则估算首尾时间戳跨度，可能包含空闲。多次 result 的导出文件沿用最后一条 result 的用量和时长。建议每次导出单独传入。
- `request_s` 按 requestRef 关联 api-request，统计请求记录到最后一个响应块的时间。用 timed_requests / api_turns 判断覆盖率。最慢轮次从 1 开始。该窗口包含网络与模型生成，可能和工具执行重叠。thinking_s 为有记录的思考计时，不能与请求时间相加。旧 JSON 用量字段保留，thinking_reported 为 false 时不要将零解读为没有思考。
- `turns_before_edit` 不含首次发出 Edit、Write 或 NotebookEdit 的那一轮，未发起为 null。无法识别 Bash 中的写入，也不代表编辑成功。
- `longest_single_query_streak` 统计连续每轮只发出一次 Read、Grep、Glob 或疑似 Bash 查询的最长轮数。Bash 按首词 ls、cat、grep、rg、sed、head、tail、find、pwd、wc 粗分，复合命令也可能命中。adjacent_bash_queries 按相邻对计。这里只做观察，不改变权限或 Hook 策略。
- `duplicate_calls` 覆盖全部同工具同参数调用，包含写入后的复查。tool_errors 来自失败的工具结果，unavailable_tools 只识别已知的工具不可用消息。工具报错与 Hook 的失败事件可能重合，不能直接相加。

统计不会输出消息和工具参数，但文件名、会话 ID、模型名和工具名可能含敏感信息，分享前请脱敏。单份会话没有无插件对照，不能据此报告节省了多少秒。

## 重复查询的本机缓存

单独使用 `--today` 或 `--days N` 查看纯文本日报时，最近一份汇总保存在 `~/.deepseek-speedup/stats/daily.json`。文件包含汇总文本和校验值，不含会话 ID、路径明文、工具参数和对话。删除它即可清空缓存。使用 `--json`、`-n`、会话选择器或显式文件路径时会直接分析日志。

每次查询仍扫描项目目录。日期、时区、会话文件清单、文件版本或 Hook 日志版本变化会使缓存失效。任何一份日志追加都会引起全量重算。文件版本依赖设备、inode、大小和修改及状态变更时间，无法区分元数据完全相同的不同内容。日志并发写入时不保证跨文件快照一致。缓存损坏或不可写时仍可直接计算。升级统计口径时，维护者需要同步修改缓存版本。
