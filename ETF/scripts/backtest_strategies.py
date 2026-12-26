"""用 FinLab 長期回測 ALL_STRATEGIES 並輸出比較表（手動觸發用，只讀）。

每個策略各輸出一份 FinLab HTML 報告，另輸出 comparison.csv 與 summary.md。
不寫資料庫、不上傳 FinLab（sim 一律 upload=False）。

用法：
    uv run python ETF/scripts/backtest_strategies.py --start 2018-01-01 --out backtest-output
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
from collections.abc import Callable, Iterable
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

logging.basicConfig(level=logging.INFO, format="[%(levelname)s] %(name)s — %(message)s")
logger = logging.getLogger("backtest_strategies")

# 與 strategy_trades 計價一致：訊號日隔日開盤成交；台股手續費與證交稅（不打折）
FEE_RATIO = 1.425 / 1000
TAX_RATIO = 3 / 1000

COLUMNS = [
    "strategy", "start", "end", "cagr", "max_drawdown", "daily_sharpe",
    "win_ratio", "m12_win_rate", "alpha", "beta", "last_1y", "last_3m",
    "rolling12m_worst",
]


def _period_return(creturn: pd.Series, days: int) -> float | None:
    """最近 days 個交易日的報酬；資料不足回傳 None。"""
    s = pd.Series(creturn).dropna()
    if len(s) <= days:
        return None
    return float(s.iloc[-1] / s.iloc[-1 - days] - 1)


def summarize(strategy_id: str, report) -> dict:
    """把 FinLab report 整理成比較表的一列。"""
    stats = report.get_stats()
    metrics = report.get_metrics()
    creturn = pd.Series(report.creturn).dropna()
    rolling12 = (creturn / creturn.shift(252) - 1).dropna()
    profit = metrics.get("profitability", {})
    winrate = metrics.get("winrate", {})
    return {
        "strategy": strategy_id,
        "start": stats.get("start"),
        "end": stats.get("end"),
        "cagr": stats.get("cagr"),
        "max_drawdown": stats.get("max_drawdown"),
        "daily_sharpe": stats.get("daily_sharpe"),
        "win_ratio": stats.get("win_ratio"),
        "m12_win_rate": winrate.get("m12WinRate"),
        "alpha": profit.get("alpha"),
        "beta": profit.get("beta"),
        "last_1y": _period_return(creturn, 252),
        "last_3m": _period_return(creturn, 63),
        "rolling12m_worst": float(rolling12.min()) if len(rolling12) else None,
    }


def run_all(
    strategies: Iterable,
    start: str,
    out_dir: Path,
    sim: Callable,
    cache=None,
) -> pd.DataFrame:
    """逐一回測；單一策略失敗只記錄，不中斷其他策略。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    for strategy in strategies:
        sid = strategy.strategy_id
        try:
            positions = strategy.get_positions(cache=cache)
            if positions is None or positions.empty:
                logger.warning("[%s] 沒有持倉，跳過", sid)
                continue
            positions = positions.loc[start:]
            if positions.empty:
                logger.warning("[%s] %s 之後沒有持倉，跳過", sid, start)
                continue
            # 持倉已對齊策略自己的換股日（多數為營收公布日），不再 resample
            report = sim(
                positions, resample=None, trade_at_price="open", name=sid,
                upload=False, fee_ratio=FEE_RATIO, tax_ratio=TAX_RATIO,
            )
            report.to_html(str(out_dir / f"{sid}.html"), title=getattr(strategy, "description", sid))
            rows.append(summarize(sid, report))
            logger.info("[%s] 完成", sid)
        except Exception as e:  # noqa: BLE001 — 單一策略失敗不影響其他
            logger.error("[%s] 回測失敗: %s", sid, e)

    df = pd.DataFrame(rows, columns=COLUMNS)
    if not df.empty:
        df = df.sort_values("daily_sharpe", ascending=False, na_position="last")
    df.to_csv(out_dir / "comparison.csv", index=False)
    (out_dir / "summary.md").write_text(to_markdown(df, start), encoding="utf-8")
    return df


def _fmt(v, pct: bool) -> str:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return "—"
    return f"{v * 100:.1f}%" if pct else f"{v:.2f}"


def to_markdown(df: pd.DataFrame, start: str) -> str:
    """產生 GitHub Actions run 頁面可直接看的比較表。"""
    header = (
        f"## 策略回測比較（{start} 起，依夏普值排序）\n\n"
        "| 策略 | 年化報酬 | 最大回落 | 夏普 | 勝率 | 12 個月勝率 | 近 1 年 | 近 3 個月 | 最差滾動 12 個月 |\n"
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n"
    )
    lines = [
        f"| {r.strategy} | {_fmt(r.cagr, True)} | {_fmt(r.max_drawdown, True)} | "
        f"{_fmt(r.daily_sharpe, False)} | {_fmt(r.win_ratio, True)} | {_fmt(r.m12_win_rate, True)} | "
        f"{_fmt(r.last_1y, True)} | {_fmt(r.last_3m, True)} | {_fmt(r.rolling12m_worst, True)} |"
        for r in df.itertuples()
    ]
    return header + "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", default="2018-01-01", help="回測起始日 YYYY-MM-DD")
    parser.add_argument("--out", default="backtest-output", help="輸出資料夾")
    args = parser.parse_args(argv)
    start = pd.Timestamp(args.start).strftime("%Y-%m-%d")  # 格式錯誤直接報錯

    import finlab
    from ETF.strategies import ALL_STRATEGIES
    from ETF.strategies.shared_cache import StrategyDataCache
    from finlab import backtest

    finlab.login()
    df = run_all(ALL_STRATEGIES, start, Path(args.out), backtest.sim, cache=StrategyDataCache())

    summary_path = os.getenv("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as f:
            f.write(to_markdown(df, start))
    print(to_markdown(df, start))
    return 0 if not df.empty else 1


if __name__ == "__main__":
    raise SystemExit(main())
