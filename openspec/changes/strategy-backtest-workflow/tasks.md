## 1. 回測腳本

- [x] 1.1 先寫測試：stub 策略與 sim，斷言每策略輸出 HTML、comparison.csv 依夏普排序、持倉從起始日切、sim 參數 `upload=False`/`resample=None`/`trade_at_price='open'`、單一策略失敗不影響其他。驗證：`uv run pytest ETF/tests/test_backtest_strategies.py`。
- [x] 1.2 [after: 1.1] 實作 `ETF/scripts/backtest_strategies.py`。驗證：測試通過，把 `upload` 改成 True 時測試失敗；`ruff check` 無錯誤。

## 2. Workflow

- [x] 2.1 [after: 1.2] 新增 `.github/workflows/strategy_backtest.yml`（只 workflow_dispatch、既有 FinLab secrets、upload-artifact、timeout 90 分鐘），在 `.claude/rules/ci-cd.md` 加一列。驗證：YAML 可解析。
- [ ] 2.2 [after: 2.1] 合併後手動觸發一次，確認 artifact 與 Summary，記錄執行時間。
