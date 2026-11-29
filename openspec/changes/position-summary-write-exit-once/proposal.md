## Summary

`PositionSummaryStep` 對「已出清」的部位只在出清當天寫入一列，之後不再每日重寫；ETF 深潛頁改從各股最新一列讀已出清清單，並一次清除既有的重複出清列。

## Motivation

Supabase 專案在 Free 方案（500 MB 上限），2026-11-29 實測資料庫 466 MB（刪除重複索引後）。`etf_position_summary` 是持續成長的主要表之一：

- 實測（2026-11-29 查詢）全表 185,654 列、27 MB；其中 `is_active = false` 的列 70,261 筆（37.8%），只對應 1,028 組 (etf_code, stock_code)。
- 原因：`PositionSummaryStep._compute` 對近 365 天內有任何 `etf_diff_logs` 事件的每組 (ETF, 股票) 每天都輸出一列，包含早已出清的部位。出清部位的 `cost_basis`、`pnl`、`realized_pnl_pct` 不再變化，每日重寫只是複製。
- 附帶錯誤：出清列的 `exit_date` 被寫成當日 `target_date`，所以每天都在變，「已出清」Tab 顯示的出清日永遠是最新資料日，而不是實際出清日。主 spec「OUT 事件關閉記錄」要求填入實際 `exit_date`。

## Proposed Solution

1. **寫入端**（`ETF/pipeline/steps/position_summary_step.py`）：計算完成後，對 `is_active = false` 的部位，若該組 (etf_code, stock_code) 在 `target_date` 之前最新一列已經是 `is_active = false`，就不輸出該列。只有「由持有轉為出清」的那天（或從未寫過的組合）才寫出清列。`exit_date` 改為最後一筆使持股歸零的 `etf_diff_logs` 事件日期。
2. **讀取端**（`src/lib/investment/etfPageData.ts` 的 `getEtfDrilldownPageData`）：部位清單改成兩段查詢──(a) `data_date <= dataDate` 的持有中列（沿用現在的降序 + 500 列上限）；(b) `data_date` 介於 `dataDate` 前 365 天與 `dataDate` 之間的出清列；兩者依 stock_code 取 `data_date` 最新的一列合併。出清清單範圍與現在相同（近 365 天內有事件的部位）。
3. **一次性清理**：產生 SQL 檔，刪除每段出清期間除第一列以外的重複出清列，並把保留列的 `exit_date` 校正為該列 `data_date`；刪除後對 `etf_position_summary` 執行 `VACUUM FULL` 讓空間實際歸還額度。依專案慣例由使用者在 SQL Editor 執行。

## Non-Goals

- 不改變持有中（`is_active = true`）部位的每日寫入；個股損益走勢圖（`src/app/actions/investmentPnl.ts` 的 `getStockManagerPnl`）依賴每日 pnl。
- 不改 `etf_pnl_series`（每 ETF 每日一列，量小）。
- 不改現金流法的成本與損益計算公式。
- 不改 `etf_holdings_snapshot` 的保留政策。

## Alternatives Considered

- **持有中部位也改成只在股數變動時寫入，讀取時用股價重算走勢**：可再省約 60% 成長，但需改前端計算邏輯，範圍與風險較高；使用者 2026-11-29 選擇只處理出清部位。
- **定期 DELETE 舊列**：DELETE 不會縮小資料庫大小（需 VACUUM FULL），且會破壞已出清 Tab 的歷史；不採用。

## Impact

- Affected specs: etf-portfolio-analytics
- Affected code:
  - Modified: ETF/pipeline/steps/position_summary_step.py
  - Modified: src/lib/investment/etfPageData.ts
  - Modified: src/lib/investment/__tests__/etfPageData.test.ts
  - New: ETF/tests/test_position_summary_step.py
  - New: ETF/scripts/dedupe_exited_position_summary.sql
