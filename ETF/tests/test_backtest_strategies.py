"""Tests for ETF/scripts/backtest_strategies.py.

Spec: openspec/changes/strategy-backtest-workflow/specs/strategy-backtest-workflow/spec.md
Tests never call FinLab: strategies and sim are stubs.
"""

from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
from ETF.scripts import backtest_strategies as bt

DATES = pd.bdate_range("2017-06-01", periods=600)


class FakeReport:
    def __init__(self, sharpe: float):
        self.sharpe = sharpe
        self.creturn = pd.Series(np.linspace(1.0, 2.0, len(DATES)), index=DATES)
        self.html_paths: list[str] = []

    def get_stats(self):
        return {"start": "2018-01-02", "end": "2019-06-28", "cagr": 0.2,
                "max_drawdown": -0.3, "daily_sharpe": self.sharpe, "win_ratio": 0.5}

    def get_metrics(self):
        return {"profitability": {"alpha": 0.1, "beta": 0.8}, "winrate": {"m12WinRate": 0.7}}

    def to_html(self, path, title=None):
        Path(path).write_text("<html></html>", encoding="utf-8")


def _strategy(sid, positions=None, error=None):
    def get_positions(cache=None):
        if error:
            raise error
        return positions
    return SimpleNamespace(strategy_id=sid, description=sid, get_positions=get_positions)


def _positions():
    return pd.DataFrame({"2330": True, "2317": False}, index=DATES)


def test_run_all_writes_reports_and_sorted_table(tmp_path):
    sharpe = {"a": 0.5, "b": 1.5}
    calls = []

    def fake_sim(position, **kwargs):
        calls.append((kwargs["name"], position.index[0], kwargs))
        return FakeReport(sharpe[kwargs["name"]])

    df = bt.run_all([_strategy("a", _positions()), _strategy("b", _positions())],
                    "2018-01-01", tmp_path, fake_sim)

    assert list(df["strategy"]) == ["b", "a"]
    assert (tmp_path / "a.html").exists() and (tmp_path / "b.html").exists()
    assert (tmp_path / "comparison.csv").exists()
    assert "| b |" in (tmp_path / "summary.md").read_text(encoding="utf-8")
    for _, first_date, kwargs in calls:
        assert first_date >= pd.Timestamp("2018-01-01")
        assert kwargs["upload"] is False
        assert kwargs["resample"] is None
        assert kwargs["trade_at_price"] == "open"


def test_one_failing_strategy_does_not_stop_others(tmp_path):
    df = bt.run_all(
        [_strategy("bad", error=RuntimeError("boom")), _strategy("empty", pd.DataFrame()),
         _strategy("ok", _positions())],
        "2018-01-01", tmp_path, lambda position, **kw: FakeReport(1.0),
    )
    assert list(df["strategy"]) == ["ok"]


def test_summarize_period_returns():
    row = bt.summarize("x", FakeReport(1.0))
    assert row["alpha"] == 0.1 and row["m12_win_rate"] == 0.7
    assert row["last_1y"] > 0 and row["last_3m"] > 0
    assert row["rolling12m_worst"] is not None


def test_markdown_handles_missing_values():
    df = pd.DataFrame([{c: None for c in bt.COLUMNS} | {"strategy": "x"}], columns=bt.COLUMNS)
    assert "| x | — |" in bt.to_markdown(df, "2018-01-01")
