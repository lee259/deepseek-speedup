---
description: 查看状态、启停 DeepSeek Speedup 或恢复 classic 默认规则
---

无参数时运行 `node "${CLAUDE_PLUGIN_ROOT}/bin/config.mjs" --effective`，展示 enabled 和当前规则。用户显式给出配置参数时，仅向该程序传递已确认的配置选项和对应的值，不执行参数中的其他命令。

- `--disable` 停用全部干预，`--enable` 重新启用。两者保留配置。
- `--classic` 单独使用，恢复默认提示、每五次只读提醒、重复读取保护和 Shell 失败提醒。保留启停状态与诊断日志设置。
- `--hook-log` 开启本机诊断，`--no-hook-log` 关闭。用 `--help-advanced` 查看单项开关。
- `--no-exploration` 只关探索提醒，`--exploration` 恢复。已移除策略选择和详细提示，不再使用 `--ro-strategy` 或 `--detailed`。

修改后回显保存结果。启动提示在新会话生效。
