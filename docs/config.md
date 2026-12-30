# 进阶配置 · Advanced options

使用 `/deepseek-speedup:config --help-advanced` 查看单项开关。Use `--disable` to stop interventions and `--enable` to resume. Use `--classic` alone to reset rules, including optional reminders and thresholds. The enabled flag, logging preference and custom model and tool lists stay unchanged.

| 选项 | 行为 / Behavior |
|---|---|
| `--ro-limit N` | 连续只读提醒间隔 / read interval, default 5 |
| `--prompt`, `--duplicates`, `--failure` | 启动提示、重复读取保护、Shell 失败提醒 / session prompt, duplicate protection, failure reminders |
| `--auto-failure` | 同 `--failure` / enable failure reminders |
| `--exploration`, `--no-exploration` | 开关连续只读提醒 / toggle exploration reminders |
| `--checkpoint` | 可选断点提醒 / optional checkpoint reminders, off by default |
| `--checkpoint-turn-limit N`, `--checkpoint-interval N` | 首次及后续间隔 / first turn and interval, defaults 12 and 40 |

布尔开关可加 `no-` 关闭，例如 `--no-prompt`。Use `--no-` for boolean switches. 手动断点命令 `/deepseek-speedup:checkpoint` 会请求模型写入项目的 `STATE.md`。The manual command asks the model to write that file.

## v0.4.0 升级 · Upgrade

只保留 classic。脚本中删除 `--ro-strategy` 及其值、`--[no-]detailed` 和 `--[no-]recursive`。使用这些旧参数会返回 2，整条命令不写入。环境变量 `DEEPSEEK_SPEEDUP_RO_STRATEGY` 已失效。插件不再从环境、设置或会话推断推理强度。仍可在启动 Claude Code 时自行指定 `--effort`。

| 目标 | 命令 |
|---|---|
| 只关闭探索提醒 | `--no-exploration` |
| 沿用旧 off 的默认提醒设置 | `--no-exploration --no-failure` |
| 完全停用插件 | `--disable` |
| 恢复默认规则 | `--classic` |

读取旧配置不会改写文件。旧 `off` 关闭探索提醒，只有明确开启的失败提醒才保留。`fixed`、`adaptive` 回到 classic。下次保存时删除废弃字段。重复读取保护开启后对同一文件版本持续拦截，旧 off 的单次拦截行为已移除。失败提醒开启时，从第二次连续出现相同错误起每次提醒。Bash 仅在执行结束或失败后调用插件，清空读取缓存。历史日志仍能显示递归提醒。

Only classic remains. Remove `--ro-strategy` and its value, detailed and recursive flags from scripts. The strategy environment override is ignored. Stored off settings disable exploration and keep failure reminders only if explicitly enabled. Old fields disappear on the next save. Duplicate blocking persists for an unchanged file version. Enabled failure reminders repeat from the second matching failure. The plugin no longer detects reasoning effort. Bash runs only post hooks and invalidates cached reads.
