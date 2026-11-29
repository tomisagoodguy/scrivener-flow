-- 釋放 Free 方案 500 MB 額度：刪除重複／從未使用的索引（不動資料列）
-- 2026-11-29 已於 SQL Editor 手動執行（489 MB → 466 MB），本檔補登紀錄。

-- 完全重複：被主鍵涵蓋（btree 可反向掃描，DESC 版不需另建）
DROP INDEX IF EXISTS public.idx_broker_transactions_stock_date;  -- = pkey (stock_code, data_date)
DROP INDEX IF EXISTS public.idx_shareholder_stock_date;          -- pkey (stock_code, data_date, shareholder_tier) 前綴
DROP INDEX IF EXISTS public.idx_shareholder_tier;                -- 低選擇性，idx_scan = 0

-- 建立以來 idx_scan = 0
DROP INDEX IF EXISTS public.idx_institutional_stock_code_date;
DROP INDEX IF EXISTS public.idx_equity_dist_big_holder;
DROP INDEX IF EXISTS public.idx_equity_dist_mid_holder;
DROP INDEX IF EXISTS public.idx_equity_dist_shareholders;
