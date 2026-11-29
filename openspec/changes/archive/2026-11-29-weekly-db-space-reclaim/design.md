## Context

- 專案在 Supabase Free 方案，資料庫大小上限 500 MB。2026-11-29 手動重寫 6 張表後為 387 MB。
- `ETF/database/sql_storage.py` 的 `cleanup_old_data` 每日 DELETE 過期列；DELETE 只標記可重用，不縮小檔案。
- `bare_k_snapshots` 每股每日新增一列（主鍵 `(stock_id, date)`）、清理刪除舊列，每列約 38 KB 的 jsonb 存在 TOAST，空洞每日產生。
- `ETF/database/connection.py` 的 `get_db_engine()` 連 `db.<ref>.supabase.co:6543`（Transaction Pooler）。Transaction 模式下每條語句可能落在不同後端連線，`SET lock_timeout` 不保證套用到下一條 `VACUUM FULL`。
- 現有排程（UTC）：`etf_daily` 12:00、`etf_financials` 13:00、`etf_equity_daily` 15:00 每日；`equity_weekly` 週六 14:00 與週一 01:00；`fund_holdings_monthly` 每月 12/15 日 01:00；`factor_ic_monthly` 每月 1–5 日的週一 15:00。
- 2026-11-29 的經驗：Supabase SQL Editor 會把整份 SQL 包進交易，`VACUUM` 會失敗；MCP 或 autocommit 連線逐條送可成功。

## Goals / Non-Goals

**Goals:**

- 每週自動把超過門檻的表與索引空洞歸還額度。
- 執行過程不阻塞 pipeline：拿不到鎖就跳過，不等待。
- 每次執行留下前後大小紀錄，可在 GitHub Actions 頁面查看。

**Non-Goals:**

- 不改保留期限、清理邏輯、任何表的 schema。
- 不處理 `auth`、`storage` 等 Supabase 系統 schema。

## Decisions

### 決策 1：以 pgstattuple 量測，門檻為 5 MB 且 20%

可回收量 = `pgstattuple_approx(表).approx_free_space + dead_tuple_len` + 該表 TOAST 表同樣的量 + 每個 btree 索引 `size × (1 − avg_leaf_density / 90)`（90 為 btree 預設 fillfactor；低於 0 取 0）。總大小 = `pg_total_relation_size`。兩者同時達到 `MIN_RECLAIM_BYTES = 5 MiB`、`MIN_RECLAIM_RATIO = 0.20` 才重寫。

替代方案：沿用 pg_stats 平均列寬估計。不採用，2026-11-29 實測估計值只有實際回收的一半，且完全量不到索引。

### 決策 2：專用連線走 Session 模式並設 lock_timeout

新增 `get_maintenance_engine()`（`ETF/database/connection.py`），連 5432 埠（Session 模式，整段連線綁定同一後端），`isolation_level="AUTOCOMMIT"`。主機：有 `SUPABASE_DB_URL`（CI）時沿用其主機與帳號、只把埠改成 5432（Supavisor Session 模式，IPv4 可達）；否則連 `db.<ref>.supabase.co:5432`（直連主機只有 IPv6，GitHub runner 可能不可達）。lock_timeout 5 秒、statement_timeout 10 分鐘以 SQLAlchemy `connect` 事件在每條新連線上 `SET`，不用 startup `options`（Supavisor 不保證轉送）。2026-11-29 實作時依實測調整（原寫法為直連 + `options`），本機兩條路徑皆驗證 `SHOW lock_timeout` = `5s`。

替代方案：沿用 6543 Transaction Pooler 並在每條語句前 `SET`。不採用，交易模式不保證兩條語句同一後端。

### 決策 3：由小到大逐張重寫，拿不到鎖就跳過

符合門檻的表依 `pg_total_relation_size` 由小到大執行 `VACUUM FULL ANALYZE`，讓暫存空間需求最大的表最後做。單張表遇到 `lock_timeout`（SQLSTATE 55P03）或其他錯誤時記錄並繼續下一張；全部結束後，只要有任何一張失敗，腳本以 exit code 1 結束，讓 Actions 標示失敗。

### 決策 4：獨立 workflow 於週日台北 06:00 執行

新 workflow `db_maintenance.yml`，cron `0 22 * * 6`（UTC 週六 22:00 = 台北週日 06:00），與上述所有排程至少相隔 6 小時。`workflow_dispatch` 提供 `dry_run` 選項。結果表格寫入 `$GITHUB_STEP_SUMMARY`。

替代方案：掛在 `equity_weekly.yml` 或每日 `CleanupStep` 後面。不採用，前者與集保同步同時段寫入，後者每天都會評估重寫，違背「不每日重寫」。

### 決策 5：bare_k_snapshots 不改寫入方式

`bare_k_snapshots` 的空洞來自「新增新日期列 + 刪除舊列」，改成就地更新同樣會產生舊版 TOAST 空洞，只有改成不存每日全量 JSON 才能根治，屬資料模型變更，不在本 change。由決策 1 的門檻每週回收。

## Implementation Contract

**Behavior**

- 每週日台北 06:00 自動執行；Actions 摘要顯示一張表：表名、重寫前總大小、可回收量、動作（重寫／跳過：未達門檻／跳過：拿不到鎖／失敗）、重寫後總大小；最後一行是資料庫總大小前後值。
- `--dry-run` 只量測並輸出同一張表（動作欄為「預計重寫」或「未達門檻」），不執行任何 VACUUM。

**Interface / data shape**

- `uv run python ETF/scripts/reclaim_db_space.py [--dry-run] [--min-bytes N] [--min-ratio R]`
- 純函式 `select_tables(stats: list[TableSpace], min_bytes: int, min_ratio: float) -> list[TableSpace]`：回傳符合門檻、依 `total_bytes` 由小到大排序的表。
- `TableSpace` dataclass：`name: str`、`total_bytes: int`、`reclaimable_bytes: int`。
- 純函式 `estimate_index_reclaimable(size_bytes: int, avg_leaf_density: float) -> int`。

**Failure modes**

- `pgstattuple` 未安裝：腳本在量測階段失敗，輸出「pgstattuple 擴充套件未啟用」並 exit 1，不做任何重寫。
- 單表 lock_timeout 或 VACUUM 錯誤：該表記為「跳過：拿不到鎖」或「失敗」，繼續其餘表，最後 exit 1。
- 量測單一索引失敗（非 btree 等）：該索引可回收量記 0，不中斷。

**Acceptance criteria**

- `uv run pytest ETF/tests/test_reclaim_db_space.py` 通過，涵蓋：門檻兩條件皆需成立、排序由小到大、索引估算下限為 0、單表失敗後仍繼續且最終 exit code 為 1、dry-run 不呼叫 VACUUM。
- `uv run ruff check ETF/scripts/reclaim_db_space.py ETF/database/connection.py` 通過。
- 手動觸發一次 `db_maintenance.yml`（dry_run = true），摘要表格出現且列出表數 > 0；結果記錄在 tasks.md。

**Scope boundaries**

- In scope：pgstattuple migration、維護腳本、維護連線、workflow。
- Out of scope：保留期限、清理 SQL、`bare_k_snapshots` 資料模型、LINE 通知（失敗由 Actions 標示）。

## Risks / Trade-offs

- [VACUUM FULL 期間鎖表] → 時段避開所有排程，且 lock_timeout 只限制取得鎖的等待；重寫中的表（最大約 50 MB，2026-11-29 實測單表數秒至數十秒）期間前端讀取會等待，週日清晨影響可忽略。
- [5432 Session 連線在 GitHub runner 是否可連（IPv6）] → 未驗證。若 runner 連不到直連主機，改用 Supavisor Session 模式（`aws-0-<region>.pooler.supabase.com:5432`）；由任務 3.2 的 dry-run 實跑確認。
- [重寫需要等於表大小的暫存空間] → 由小到大執行，最大表最後；目前最大表約 50 MB，遠小於剩餘額度。
- [門檻 5 MB / 20% 為初始值，未經長期資料校準] → 先以 dry-run 觀察數週，必要時以參數調整，不需改碼。
