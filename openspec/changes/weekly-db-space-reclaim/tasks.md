## 1. 量測基礎

- [x] 1.1 新增 `supabase/migrations/20261129130000_enable_pgstattuple.sql`（`CREATE EXTENSION IF NOT EXISTS pgstattuple WITH SCHEMA extensions;`），請使用者核准後套用到正式資料庫；驗證：以 MCP 查 `pg_extension` 有 `pgstattuple`，並對 `stock_prices_daily` 成功執行一次 `pgstattuple_approx`，數字記錄在本任務下方。（需求：Space measurement per table；決策 1：以 pgstattuple 量測，門檻為 5 MB 且 20%）
  - 2026-11-29 使用者核准後以 MCP `apply_migration` 套用。`pg_extension.extversion = 1.5`；`extensions.pgstattuple_approx('public.stock_prices_daily')`：table_len 39,862,272、approx_free_space 190,852、dead_tuple_len 0；`pgstatindex('stock_prices_daily_pkey')` avg_leaf_density 89.99（當日剛 VACUUM FULL，空洞接近 0 符合預期）。函式位於 `extensions` schema，查詢需加前綴。
- [x] 1.2 在 `ETF/database/connection.py` 新增 `get_maintenance_engine()`：5432 埠 Session 模式、`AUTOCOMMIT`、`lock_timeout=5000`、`statement_timeout=600000`；`get_db_engine()` 行為不變。驗證：本機以 `.env.local` 連線執行 `SHOW lock_timeout` 回 `5s`，結果記錄在本任務下方；`uv run ruff check ETF/database/connection.py` 通過。（需求：Threshold-based table rewrite；決策 2：專用連線走 Session 模式並設 lock_timeout）
  - 2026-11-29 本機實測 `get_maintenance_engine()`：`SHOW lock_timeout` = `5s`、`SHOW statement_timeout` = `10min`、`inet_server_port()` = 5432；`uv run ruff check ETF/database/connection.py` All checks passed（順帶把 `get_db_engine()` 的重複憑證檢查改用共用 `_load_credentials()`，修掉原有 F401/E701）。另發現：`get_db_engine()` 在 HEAD 原版即連線失敗（`postgres.<ref>` 帳號格式搭配直連主機 6543 → `FATAL: no such user`），repo 內無任何呼叫端，屬既有死碼，本 change 不處理。

## 2. 維護腳本

- [x] 2.1 實作 `ETF/scripts/reclaim_db_space.py` 的純函式 `select_tables`、`estimate_index_reclaimable` 與 `TableSpace`；先寫 `ETF/tests/test_reclaim_db_space.py` 的門檻雙條件、排序、索引下限 0 測試並確認改碼前失敗，再實作使其通過。驗證：`uv run pytest ETF/tests/test_reclaim_db_space.py`。（需求：Space measurement per table、Threshold-based table rewrite；決策 1：以 pgstattuple 量測，門檻為 5 MB 且 20%；決策 3：由小到大逐張重寫，拿不到鎖就跳過）
- [x] 2.2 [after: 1.2, 2.1] 實作量測查詢、逐表 `VACUUM FULL ANALYZE`、錯誤分類（55P03 → 跳過：拿不到鎖；其他 → 失敗）、`--dry-run`／`--min-bytes`／`--min-ratio` 參數、報表輸出至 stdout 與 `$GITHUB_STEP_SUMMARY`、任一失敗 exit 1、pgstattuple 不可用時不重寫並 exit 1。測試以假連線涵蓋：單表 55P03 後繼續且 exit 1、dry-run 不送 VACUUM、缺擴充套件 exit 1、報表檔含每表一列與總大小行。驗證：`uv run pytest ETF/tests/test_reclaim_db_space.py`、`uv run ruff check ETF/scripts/reclaim_db_space.py`。（需求：Threshold-based table rewrite、Weekly schedule and report；決策 3：由小到大逐張重寫，拿不到鎖就跳過）
  - 2026-11-29 RED：新增 7 個流程測試（FakeDb）在空殼實作下全部斷言失敗；GREEN：`uv run pytest ETF/tests/test_reclaim_db_space.py` 16 passed（另補空索引 NaN 密度 → 0）；`uv run ruff check` All checks passed。本機對正式 DB 實跑 `--dry-run`：exit 0、48 秒、量測 78 張表、0 筆量測錯誤，最大可回收 `stock_shareholder_weekly` 6.7 MB / 49.5 MB（13.5%，未達 20% 門檻），全部「跳過：未達門檻」（當日剛手動 VACUUM FULL，符合預期）；資料庫 386.9 MB。

## 3. 排程

- [ ] 3.1 [after: 2.2] 新增 `.github/workflows/db_maintenance.yml`：cron `0 22 * * 6`、`workflow_dispatch` 含 `dry_run` 選項、使用 `NEXT_PUBLIC_SUPABASE_URL` 與 `SUPABASE_DB_PASSWORD` secrets、`timeout-minutes: 30`。驗證：內容審閱 cron 與現有 workflow 排程不重疊，且 YAML 可被 `gh workflow view db_maintenance.yml` 解析（push 後）。（需求：Weekly schedule and report；決策 4：獨立 workflow 於週日台北 06:00 執行）
- [ ] 3.2 [after: 3.1] 手動觸發 `gh workflow run db_maintenance.yml -f dry_run=true`，確認 runner 連得上 5432（連不上則依 design 風險段改用 Supavisor Session 主機並重跑），摘要表格列出表數 > 0；把 run 連結、列出的表數與「預計重寫」表名記錄在本任務下方。`bare_k_snapshots` 維持現有寫入方式，其空洞是否被列為預計重寫一併記錄。（需求：Weekly schedule and report；決策 2：專用連線走 Session 模式並設 lock_timeout；決策 5：bare_k_snapshots 不改寫入方式）
