"""Rebuild the public tables using only Python 3.9+ and the adjacent numeric CSV."""

import argparse
import csv
import re
from pathlib import Path
from statistics import median, quantiles

ROOT = Path(__file__).resolve().parent
GROUPS = {1: ("只读问答", 8, 3), 2: ("小修复", 4, 3), 3: ("跨文件开发", 3, 2)}
ARMS = {"base": "无插件", "classic": "classic"}
FIELDS = ["group", "case", "round"] + [
    f"{arm}_{field}"
    for arm in ARMS
    for field in ("first_cs", "retry_cs", "first_ok", "final_ok")
]


def load():
    expected = {
        (group, case, trial)
        for group, (_, cases, rounds) in GROUPS.items()
        for case in range(1, cases + 1)
        for trial in range(1, rounds + 1)
    }
    rows = []
    with (ROOT / "pairs.csv").open(encoding="ascii", newline="") as source:
        reader = csv.reader(source, quoting=csv.QUOTE_NONE)
        if next(reader, None) != FIELDS:
            raise ValueError("Unexpected columns")
        for line, cells in enumerate(reader, 2):
            if len(cells) != len(FIELDS) or not all(
                re.fullmatch("0|[1-9][0-9]{0,4}", c) for c in cells
            ):
                raise ValueError(f"Invalid numeric row at line {line}")
            row = dict(zip(FIELDS, map(int, cells)))
            key = row["group"], row["case"], row["round"]
            if key not in expected:
                raise ValueError(f"Duplicate or unknown pair at line {line}")
            expected.remove(key)
            for arm in ARMS:
                first, retry = row[arm + "_first_cs"], row[arm + "_retry_cs"]
                if (
                    not first
                    or row[arm + "_first_ok"] != int(retry == 0)
                    or row[arm + "_final_ok"] != 1
                ):
                    raise ValueError(f"Inconsistent acceptance data at line {line}")
                row[arm] = first + retry
            rows.append(row)
    if expected:
        raise ValueError("Missing pairs")
    return rows


def change(rows):
    return sum(r["classic"] for r in rows) / sum(r["base"] for r in rows) - 1


def render(rows):
    lines = [
        "# v0.4.0 配对明细",
        "",
        "[评测方法](README.md) · [数据](pairs.csv) · [复算](verify.py)",
        "",
        "时间均为秒。变化为 classic 相对无插件的累计用时变化，负值表示更快。",
    ]
    for group, (name, cases, rounds) in GROUPS.items():
        items = [r for r in rows if r["group"] == group]
        ratios = [r["classic"] / r["base"] for r in items]
        dropped = [
            change([r for r in items if r["case"] != i]) for i in range(1, cases + 1)
        ]
        lines.extend(
            [
                "",
                f"## {group} · {name}",
                "",
                (
                    f"累计变化 {change(items):+.2%}，{sum(v < 1 for v in ratios)}/{len(items)} 对更快，"
                    f"配对耗时比中位数 {median(ratios):.3f}。逐次去掉一道题的所有轮次后，"
                    f"累计变化介于 {min(dropped):+.2%} 和 {max(dropped):+.2%} 之间。"
                ),
                "",
                "| 组别 | 首次通过 | 最终通过 | 首次耗时合计 | 返工合计 | 交付合计 | P25 | 中位数 | P75 | 最长 |",
                "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
            ]
        )
        for arm, label in ARMS.items():
            times = [r[arm] for r in items]
            q = quantiles(times, n=4, method="inclusive")
            first, final, initial, retries = [
                sum(r[f"{arm}_{field}"] for r in items)
                for field in ("first_ok", "final_ok", "first_cs", "retry_cs")
            ]
            secs = [initial, retries, sum(times), *q, max(times)]
            lines.append(
                f"| {label} | {first}/{len(items)} | {final}/{len(items)} | "
                + " | ".join(f"{v / 100:.2f}" for v in secs)
                + " |"
            )
        lines.extend(
            [
                "",
                "| 匿名题号 | 无插件各轮 | classic 各轮 | 累计变化 |",
                "|---|---:|---:|---:|",
            ]
        )
        for case in range(1, cases + 1):
            subset = sorted(
                (r for r in items if r["case"] == case), key=lambda r: r["round"]
            )
            cells = [" / ".join(f"{r[arm] / 100:.2f}" for r in subset) for arm in ARMS]
            lines.append(
                f"| {group}-{case} | {cells[0]} | {cells[1]} | {change(subset):+.2%} |"
            )
        changes = [
            change([r for r in items if r["round"] == i]) for i in range(1, rounds + 1)
        ]
        lines.extend(
            ["", "分轮累计变化为 " + "、".join(f"{x:+.2%}" for x in changes) + "。"]
        )
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check", action="store_true", help="Compare against results.md"
    )
    args = parser.parse_args()
    report = render(load())
    if args.check:
        if report != (ROOT / "results.md").read_text(encoding="utf-8"):
            raise SystemExit("Tables differ from results.md")
        print("OK: 42 pairs, 15 tasks, results.md matches")
    else:
        print(report, end="")
