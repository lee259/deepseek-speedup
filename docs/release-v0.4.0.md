# DeepSeek Speedup v0.4.0

给 Claude Code 中使用 DeepSeek Flash 的开发者。适合从一句业务问题开始梳理代码，尤其是已经找到关键入口却仍在重复搜索的会话。

## 安装

准备 Node.js 22.18 或更高版本，并确认 Claude Code 能调用 DeepSeek Flash。在终端任意目录执行以下命令。

```sh
claude plugin install deepseek-speedup --marketplace lee259/deepseek-speedup
```

也可下载附件 `deepseek-speedup-0.4.0.zip` 并按 [INSTALL.md](https://github.com/lee259/deepseek-speedup/blob/v0.4.0/INSTALL.md) 本地安装，两种方式任选其一。

重启 Claude Code。输入 `/deepseek-speedup:config --effective` 查看规则。安装命令在 Claude Code 2.1.358 验证，其他版本可参考包内 INSTALL.md 的两步安装方法。

## 使用与限制

- 默认使用 classic。连续五次只读探索后提醒收敛，阻止对未变文件的相同重复读取，提示连续出现的相同 Shell 错误。
- 用 `/deepseek-speedup:stats --current` 诊断当前会话。Hook 明细需先用 `/deepseek-speedup:config --hook-log` 开启本地日志。
- 排查需要深入追踪的问题时，可用 `/deepseek-speedup:config --no-exploration` 关闭探索提醒。需要停用所有干预时用 `/deepseek-speedup:config --disable`，再新开会话。
- 本地只读问答实验中，多数配对用时缩短，但首答也有遗漏。跨文件开发未发现稳定提速。请核验关键结论和测试。

从早期版本迁移时请检查旧脚本中的策略、详细提示和递归搜索选项。具体变化见仓库 CHANGELOG.md。此版本仅提供 Claude Code 插件。
