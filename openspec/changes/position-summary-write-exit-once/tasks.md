## 1. Pipeline 寫入端

- [x] 1.1 `PositionSummaryStep._compute` 新增 `prev_active` 參數：前一列已是出清的出清部位不輸出；出清列 `exit_date` 改為最後一筆 diff 事件日。先寫 `ETF/tests/test_position_summary_step.py` 四個情境（已出清略過、持有轉出清寫入且 exit_date 為事件日、無前一列寫入、出清後重新買進寫入持有中列）並確認在改碼前失敗，再實作使其通過；驗證 `uv run pytest ETF/tests/test_position_summary_step.py` 全綠。（需求：Exited positions are written once per exit；決策 1：寫入前比對前一列狀態決定是否略過出清列；決策 2：exit_date 取使持股歸零的最後一筆事件日）
- [x] 1.2 [after: 1.1] 新增 `PositionSummaryStep._fetch_prev_active(conn, target_date)`，以 `DISTINCT ON (etf_code, stock_code)` 查 `data_date < target_date` 最新一列 `is_active`，並在 `_run` 傳入 `_compute`；`ETF/backfill_position_summary.py` 沿用 `_run` 不需改動。驗證：測試中以假連線斷言 `_run` 把查詢結果傳給 `_compute`，`uv run pytest ETF/tests/test_position_summary_step.py` 與 `uv run ruff check ETF/pipeline/steps/position_summary_step.py` 通過。（需求：Exited positions are written once per exit；決策 1：寫入前比對前一列狀態決定是否略過出清列）

## 2. ETF 深潛頁讀取端

- [x] 2.1 `getEtfDrilldownPageData` 的部位查詢改為持有中（`is_active = true`、`data_date <= dataDate`、降序 500 列）與已出清（`is_active = false`、`data_date` 在 `dataDate` 前 365 天內）兩段並行查詢，合併後依 `data_date` 降序每股取一列。在 `src/lib/investment/__tests__/etfPageData.test.ts` 新增情境：舊出清列仍列出、同股較新列勝出、超出 365 天的出清列不列出；驗證 `yarn test --testPathPatterns etfPageData` 通過、`yarn tsc --noEmit` 無新錯誤、`yarn eslint src/lib/investment/etfPageData.ts` 無新錯誤。（需求：Drilldown positions include exited rows written on earlier dates；決策 3：深潛頁分兩段查詢再合併）

## 3. 既有資料清理

- [ ] 3.1 [after: 1.2] 撰寫 `ETF/scripts/dedupe_exited_position_summary.sql`：先有 `BEGIN … ROLLBACK` 試跑段（列出預計刪除筆數），正式段在 `BEGIN … COMMIT` 內以 `LAG(is_active)` 刪除前一列也是出清的列、將保留出清列的 `exit_date` 設為其 `data_date`，最後在交易外單獨執行 `VACUUM FULL etf_position_summary`。交使用者於 SQL Editor 執行後，用 MCP 查詢驗證「前一列也是出清的出清列」數量為 0，並記錄 `pg_total_relation_size('etf_position_summary')` 與 `pg_database_size` 的清理前後數字到本任務下方。（需求：Exited positions are written once per exit；決策 4：既有重複列以 SQL 檔清理）
- [ ] 3.2 [after: 2.1, 3.1] 實測深潛頁：以 Playwright 開 `/investment/00981A` 的「已出清」Tab，確認清單非空且出清日不全等於最新資料日；結果（股數、抽查兩筆出清日）寫入本任務下方。（需求：Drilldown positions include exited rows written on earlier dates；決策 3：深潛頁分兩段查詢再合併）
