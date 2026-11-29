## Why

Supabase 專案在 Free 方案（500 MB 上限）。每日 `cleanup_old_data` 的 DELETE 只讓空間可被重複使用，不會縮小資料庫大小，表與索引的空洞會累積在額度裡。2026-11-29 實測：對 6 張大表逐條執行 `VACUUM FULL ANALYZE` 後，資料庫從 466 MB 降到 387 MB（回收 79 MB，約為以 pg_stats 平均列寬估計值 ~40 MB 的兩倍，差額主要是量不到的索引空洞）。目前這一步只能人工執行，沒有排程，空洞會再累積。

## What Changes

- 啟用 `pgstattuple` 擴充套件（新 migration），用 `pgstattuple_approx` 量表空洞、`pgstatindex` 量 btree 索引空洞。
- 新增維護腳本 `ETF/scripts/reclaim_db_space.py`：量測所有 public 表的可回收空間，只對「可回收 ≥ 5 MB 且 ≥ 20% 總大小」的表執行 `VACUUM FULL ANALYZE`，由小到大逐張執行，每張設 lock_timeout，拿不到鎖就跳過；輸出每張表前後大小與資料庫總大小；支援 `--dry-run`（只量不做）。
- 新增 GitHub Actions 排程 `.github/workflows/db_maintenance.yml`：每週日台北 06:00（UTC 週六 22:00）執行，避開所有現有 pipeline 時段；也可手動觸發並選 dry-run。

## Non-Goals

- 不改各表的保留期限與 `cleanup_old_data` 的 DELETE 邏輯。
- 不改 `bare_k_snapshots` 的 schema 或寫入方式：每股每日新增一列、舊列由清理刪除，TOAST 空洞是此設計的固定成本（2026-11-29 實測 26 MB 中實際資料 16 MB），由本排程每週回收即可；改寫入方式需另行評估。
- 不使用 `pg_repack`（需在 runner 安裝對應版本的 CLI，且這些表都小於 70 MB，`VACUUM FULL` 鎖表時間短）。
- 不每日執行重寫（會鎖表並產生大量 Disk IO）。

## Capabilities

### New Capabilities

- `db-space-reclaim`: 每週量測表與索引空洞，超過門檻的表以 VACUUM FULL 重寫，將空間歸還 Supabase 額度並記錄前後大小。

### Modified Capabilities

(none)

## Impact

- Affected specs: db-space-reclaim
- Affected code:
  - New: supabase/migrations/20261129130000_enable_pgstattuple.sql
  - New: ETF/scripts/reclaim_db_space.py
  - New: ETF/tests/test_reclaim_db_space.py
  - New: .github/workflows/db_maintenance.yml
  - Modified: ETF/database/connection.py
