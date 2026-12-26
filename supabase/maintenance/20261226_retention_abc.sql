-- 一次性容量清理（2026-12-26，選項 A+B+C）
-- 目的：Supabase Free 方案上限 500 MB；2026-12-26 實測 419 MB
--
-- 這三條 DELETE 與 ETF/database/sql_storage.py 新增的保留規則完全相同。
-- PR 合併後，每天排程的 CleanupStep 會自動執行；這份檔案只在想「立刻」清時才需要手動跑。
--
-- 執行方式（Supabase SQL Editor）：
--   1. 在 pipeline 非執行時段執行（VACUUM FULL 會鎖表，執行期間該表無法讀寫）
--   2. 不要整份檔案一起執行：SQL Editor 會把整份包成一個 transaction，VACUUM 會報錯並回滾。
--      每條語句各自選取後單獨執行
--   3. 不跑步驟 C 也可以：週日 06:00 的 db_maintenance.yml 會自動重寫可回收空間 ≥ 20% 的表

-- 步驟 A：執行前大小
SELECT pg_size_pretty(pg_database_size(current_database())) AS before_size;

-- 步驟 B：刪除（2026-12-26 預估筆數）
-- A 族群強勢個股：非策略命中列只留 7 天、命中列留 30 天（預估 135,412 / 172,848 筆）
DELETE FROM sector_strength_stocks
WHERE date < CURRENT_DATE - INTERVAL '30 days'
   OR (date < CURRENT_DATE - INTERVAL '7 days' AND is_strategy_hit IS NOT TRUE);

-- B 投信動能未入選列只留 7 天（預估 40,207 / 52,062 筆）
DELETE FROM strategy_signals
WHERE strategy_id = 'fund_momentum'
  AND is_selected IS NOT TRUE
  AND date < CURRENT_DATE - INTERVAL '7 days';

-- C 超過 30 天沒更新的裸K快照（已退出同步名單的股票，預估 283 / 706 筆）
DELETE FROM bare_k_snapshots WHERE date < CURRENT_DATE - INTERVAL '30 days';

-- 步驟 C：重寫表與索引、把空間還給磁碟（每行單獨執行）
VACUUM FULL ANALYZE public.sector_strength_stocks;
VACUUM FULL ANALYZE public.strategy_signals;
VACUUM FULL ANALYZE public.bare_k_snapshots;

-- 步驟 D：執行後大小（預估約 360 MB）
SELECT pg_size_pretty(pg_database_size(current_database())) AS after_size;
