-- 啟用 pgstattuple：量測表／索引空洞，供 ETF/scripts/reclaim_db_space.py 判斷是否 VACUUM FULL
-- 唯讀量測，不改資料；移除用 DROP EXTENSION pgstattuple;
CREATE EXTENSION IF NOT EXISTS pgstattuple WITH SCHEMA extensions;
