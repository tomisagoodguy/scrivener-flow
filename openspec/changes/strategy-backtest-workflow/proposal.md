## Problem

想比較各策略的長期穩定度（2018 年起的年化報酬、最大回落、夏普、對大盤），但目前只有 `strategy_trades` 近一年的逐筆紀錄，`stock_prices_daily` 只保留約 260 天。雲端 Claude 環境連不到 FinLab，也沒有 FinLab 憑證；憑證只在 GitHub Actions secrets。

## Proposed Solution

- 新增 `ETF/scripts/backtest_strategies.py`：對 `ALL_STRATEGIES` 逐一 `backtest.sim`（`resample=None`、隔日開盤成交、`upload=False`），每策略輸出 FinLab HTML 報告，另輸出 `comparison.csv` 與 `summary.md`。
- 新增 `.github/workflows/strategy_backtest.yml`：只有 `workflow_dispatch`，起始日可在觸發時填（預設 2018-01-01），用既有 FinLab secrets，結果以 `actions/upload-artifact` 上傳並寫入 run 頁面 Summary。

## Non-Goals (optional)

- 不排程、不寫資料庫、不上傳 FinLab、不改策略邏輯。
- 不含 `fund_momentum`（由 FundMomentumStep 產生，不在 `ALL_STRATEGIES`）。

## Success Criteria

- 手動觸發一次後，artifact 內有每個策略的 HTML 報告與 `comparison.csv`，Summary 顯示比較表。
- 單一策略失敗不影響其他策略。
- `ETF/tests/test_backtest_strategies.py` 通過。

## Impact

- Affected specs: 新增 `strategy-backtest-workflow`
- Affected code:
  - New: ETF/scripts/backtest_strategies.py
  - New: ETF/tests/test_backtest_strategies.py
  - New: .github/workflows/strategy_backtest.yml
  - Modified: .claude/rules/ci-cd.md
