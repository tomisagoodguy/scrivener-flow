-- etf_holdings_snapshot 以 (etf_code, data_date) 查詢的索引
-- 原因：etf_weight_history 在 2026-11-15 改成由 snapshot 推導的 view 後，舊表的 (etf_code, data_date DESC)
--       索引跟著消失。/investment/history 每支 ETF「最新一天」與 view 依 etf_code + data_date 篩選，
--       只能用 (etf_code) 單欄索引或 PK (etf_code, stock_code, data_date) 掃完該 ETF 全部歷史再排序。
--       2026-12-26 實測（EXPLAIN ANALYZE，DB 忙時）：單支最新日 252 ms、19 支最新一日持股 986 ms；
--       build 時這些查詢同時送出，超過 anon 的 3 秒 statement_timeout，production build 失敗。
-- 執行方式：Supabase SQL Editor 手動執行；表約 18.5 萬列，只加索引、不動資料

CREATE INDEX IF NOT EXISTS idx_etf_holdings_snapshot_etf_date
    ON public.etf_holdings_snapshot USING btree (etf_code, data_date DESC);

-- 新索引的前綴已涵蓋 etf_code 單欄查詢，舊索引可刪（Free 方案 500 MB 上限）
DROP INDEX IF EXISTS public.idx_etf_holdings_snapshot_etf_code;

-- 驗證（預期出現 Index Scan using idx_etf_holdings_snapshot_etf_date，且不再有 Sort）：
-- EXPLAIN SELECT data_date FROM etf_holdings_snapshot WHERE etf_code = '00981A' ORDER BY data_date DESC LIMIT 1;
