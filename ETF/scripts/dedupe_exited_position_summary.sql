-- etf_position_summary 已出清部位去重（position-summary-write-exit-once 任務 3.1）
--
-- 背景：舊版 PositionSummaryStep 對已出清部位每天重寫一列（2026-11-29：70,261 列出清列，
-- 只對應 1,343 段出清）。新版每段出清只寫一列，本檔清掉既有重複列。
--
-- Supabase SQL Editor 會把「整份」SQL 包進同一個交易，所以請分三次執行：
--   第 1 步：只選取【試跑】段落執行（最後 ROLLBACK，不會改資料）
--   第 2 步：只選取【正式】段落執行
--   第 3 步：只選取【VACUUM】那一行單獨執行（不能和其他語句一起跑）
-- 請在新版程式已 push、且當日 pipeline 未在執行時操作。

-- ============================================================
-- 【試跑】預期：to_delete ≈ 68,918、kept ≈ 1,343（2026-11-29 量測）
-- ============================================================
BEGIN;

WITH t AS (
    SELECT etf_code, stock_code, data_date, is_active,
           LAG(is_active) OVER (PARTITION BY etf_code, stock_code ORDER BY data_date) AS prev
    FROM etf_position_summary
)
SELECT count(*) FILTER (WHERE NOT is_active AND prev = false)              AS to_delete,
       count(*) FILTER (WHERE NOT is_active AND prev IS DISTINCT FROM false) AS kept
FROM t;

ROLLBACK;

-- ============================================================
-- 【正式】刪除「前一列也是出清」的列，保留每段出清的第一列，
-- 並把保留列的 exit_date 設為實際出清日（最後一筆異動日；查不到才用 data_date）
-- ============================================================
BEGIN;

WITH t AS (
    SELECT etf_code, stock_code, data_date, is_active,
           LAG(is_active) OVER (PARTITION BY etf_code, stock_code ORDER BY data_date) AS prev
    FROM etf_position_summary
)
DELETE FROM etf_position_summary p
USING t
WHERE p.etf_code = t.etf_code
  AND p.stock_code = t.stock_code
  AND p.data_date = t.data_date
  AND NOT t.is_active
  AND t.prev = false;

UPDATE etf_position_summary p
SET exit_date = COALESCE(
    (SELECT max(d.data_date)
     FROM etf_diff_logs d
     WHERE d.etf_code = p.etf_code
       AND d.stock_code = p.stock_code
       AND d.data_date <= p.data_date),
    p.data_date)
WHERE NOT p.is_active;

-- 驗證：應為 0
WITH t AS (
    SELECT is_active,
           LAG(is_active) OVER (PARTITION BY etf_code, stock_code ORDER BY data_date) AS prev
    FROM etf_position_summary
)
SELECT count(*) AS remaining_duplicates FROM t WHERE NOT is_active AND prev = false;

COMMIT;

-- ============================================================
-- 【VACUUM】單獨執行這一行，把空間還給資料庫額度
-- ============================================================
VACUUM FULL ANALYZE etf_position_summary;
