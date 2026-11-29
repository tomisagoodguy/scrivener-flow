## Context

`PositionSummaryStep`（`ETF/pipeline/steps/position_summary_step.py`）每日以 `etf_diff_logs` 近 365 天（`MAX_HISTORY_DAYS`）事件，用現金流法算出每組 (etf_code, stock_code) 的部位，`_compute` 對每一組都輸出一列，`_upsert_positions` 以 `(etf_code, stock_code, data_date)` upsert 進 `etf_position_summary`。

現況問題（2026-11-29 實測）：

- 已出清組合每天重寫一列：70,261 / 185,654 列（37.8%）是 `is_active = false`，只對應 1,028 組。
- 出清列 `exit_date` 被設為 `target_date`，每天變動，不是實際出清日。

讀取端：

- `getEtfDrilldownPageData`（`src/lib/investment/etfPageData.ts`）查 `data_date <= dataDate` 降序 500 列，依 stock_code 取第一列，得到「目前持股」與「已出清」兩個 Tab 的資料（`PositionsTab.tsx` 依 `is_active` 分流）。它之所以能看到所有出清部位，正是因為出清列每天重寫、總是出現在最新日期。
- `getStockManagerPnl`（`src/app/actions/investmentPnl.ts`）只取 `is_active = true` 的最新列，走勢圖讀全部歷史 pnl；本變更不影響它（出清期間的列本來就是常數）。
- `ETF/backfill_position_summary.py` 依日期遞增呼叫 `PositionSummaryStep._run`，必須與新邏輯相容。

## Goals / Non-Goals

**Goals:**

- 出清部位每段出清期間只存一列（轉為出清的那天）。
- `exit_date` 為實際出清日。
- ETF 深潛頁「已出清」Tab 顯示的股票集合與現在相同（近 365 天內有事件的出清部位）。
- 一次性清除既有重複出清列並歸還空間。

**Non-Goals:**

- 持有中部位的每日寫入不變。
- `etf_pnl_series`、現金流法公式、`getStockManagerPnl` 不變。
- 不新增 DB 欄位或 schema migration。

## Decisions

### 決策 1：寫入前比對前一列狀態決定是否略過出清列

`_run` 在計算前多查一次每組 (etf_code, stock_code) 於 `data_date < target_date` 的最新一列 `is_active`（`SELECT DISTINCT ON (etf_code, stock_code) ... ORDER BY etf_code, stock_code, data_date DESC`，走主鍵索引）。`_compute` 產出的出清部位，若前一列存在且 `is_active = false`，就不輸出。

比較的是「前一列狀態」而不是「內容是否相同」：出清部位的 `curr_price`、`delta_days` 每天仍會變，比內容會一直判為不同。用 `data_date < target_date` 而不是全表最新，讓同一天重跑（upsert）與 `backfill_position_summary.py` 依日期遞增回補時結果一致。

替代方案：在 SQL 端用 `INSERT ... WHERE NOT EXISTS`。不採用，因為邏輯藏在 SQL 字串裡不易單元測試，而 `_compute` 已是純函式。

### 決策 2：exit_date 取使持股歸零的最後一筆事件日

出清部位的 `exit_date` 設為該組排序後最後一筆 `etf_diff_logs` 事件的 `data_date`（即 `latest_ev`，其 `curr_shares` 為 0），不再用 `target_date`。

### 決策 3：深潛頁分兩段查詢再合併

`getEtfDrilldownPageData` 的部位查詢拆成兩個並行查詢：

- (a) 持有中：`etf_code = etfCode`、`is_active = true`、`data_date <= dataDate`，`data_date` 降序、上限 500 列。
- (b) 已出清：`etf_code = etfCode`、`is_active = false`、`data_date` 介於 `dataDate − 365 天` 與 `dataDate` 之間。

合併兩者後依 `data_date` 降序、每個 stock_code 取第一列。若某股出清後又重新買進，(a) 的較新列勝出；若持有後又出清，(b) 的出清列較新而勝出。

365 天對應 `MAX_HISTORY_DAYS`：現行行為是事件超出 365 天的組合不再被 `_compute` 輸出，因此從清單消失；用同一窗口保持相同集合。

替代方案：建 view 或 RPC 取每股最新一列。不採用，會新增 schema 物件，兩段查詢已足夠且資料量小（出清列清理後約 1,000～2,000 列，估計值，清理後以 `count(*) where is_active = false` 驗證）。

### 決策 4：既有重複列以 SQL 檔清理

用 `LAG(is_active) OVER (PARTITION BY etf_code, stock_code ORDER BY data_date)` 找出「前一列也是出清」的列並刪除，保留每段出清的第一列；保留列 `exit_date` 更新為該列 `data_date`。最後 `VACUUM FULL etf_position_summary`。依 `feedback_db_writes_via_sql_editor` 與 `feedback_supabase_sql_editor_maintenance`：DELETE/UPDATE 包在 `BEGIN … COMMIT`，`VACUUM FULL` 放在交易之外單獨執行，並附 `BEGIN … ROLLBACK` 試跑段落。

## Implementation Contract

**Behavior**

- Pipeline 每日執行後，已出清且前一列已是出清的組合，`etf_position_summary` 不新增當日列。
- 由持有轉出清的當天，寫入一列 `is_active = false`，`exit_date` 等於出清事件日，`realized_pnl_pct` 等於該日 `pnl_pct`。
- 出清後重新買進（新 BUY/IN 使 `curr_shares > 0`）的組合，恢復每日寫入持有中列。
- ETF 深潛頁「目前持股」與「已出清」Tab 顯示的股票集合與變更前相同；「已出清」的出清日為實際出清日。

**Interface / data shape**

- `PositionSummaryStep._fetch_prev_active(conn, target_date) -> dict[tuple[str, str], bool]`：鍵 (etf_code, stock_code)，值為 `data_date < target_date` 最新一列的 `is_active`。
- `PositionSummaryStep._compute(diffs, prices, hist_prices, target_date, prev_active)`：新增 `prev_active` 參數（預設空 dict，表示一律輸出）。回傳型別不變。
- `getEtfDrilldownPageData` 回傳型別 `EtfDrilldownPageData` 不變。

**Failure modes**

- `_fetch_prev_active` 查詢失敗會讓整個步驟例外，由既有 `execute` 的 try/except 記 ERROR log 並繼續 pipeline（輔助步驟，不 raise）。
- 深潛頁任一段查詢回 error 時視為空陣列，與現行 `positionsResult.data ?? []` 行為一致。

**Acceptance criteria**

- `uv run pytest ETF/tests/test_position_summary_step.py` 通過，涵蓋：已出清且前一列出清 → 不輸出；持有轉出清 → 輸出且 `exit_date` 為事件日；出清後重新買進 → 輸出持有中列；無前一列的出清 → 輸出。
- `yarn test --testPathPatterns etfPageData` 通過，涵蓋兩段查詢合併與每股取最新列。
- `yarn tsc --noEmit` 無新錯誤；`uv run ruff check ETF/pipeline/steps/position_summary_step.py` 通過。
- 清理 SQL 執行後：`SELECT count(*) FROM (SELECT is_active, LAG(is_active) OVER (PARTITION BY etf_code, stock_code ORDER BY data_date) prev FROM etf_position_summary) t WHERE NOT is_active AND prev = false` 為 0；`pg_total_relation_size('etf_position_summary')` 小於清理前。

**Scope boundaries**

- In scope：`position_summary_step.py` 的略過邏輯與 exit_date、`getEtfDrilldownPageData` 的部位查詢、一次性清理 SQL。
- Out of scope：`getStockManagerPnl`、`etf_pnl_series`、`PositionsTab.tsx` 顯示邏輯、持有中部位的寫入頻率。

## Risks / Trade-offs

- [出清列不再每日更新 `curr_price`] → 已出清 Tab 只顯示 `exit_date`、`realized_pnl_pct` 等出清時欄位，不依賴當日價格；可接受。
- [深潛頁多一個查詢] → 兩查詢並行，資料量小，延遲增加可忽略。
- [清理 SQL 刪除列不可回復] → 被刪除的列皆為前一列已是出清的重複列，資訊已保留在每段第一列；附 `BEGIN … ROLLBACK` 試跑並先列出預計刪除筆數（預期約 70,261 − 出清段數，估計值，以試跑結果為準）。
