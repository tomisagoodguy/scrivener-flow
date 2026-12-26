
import logging
import math
import os

import pandas as pd
import sqlalchemy
from sqlalchemy import text
from dotenv import load_dotenv
from psycopg2.extras import execute_values

from ETF.database.upsert_sql import conflict_update_clause

logger = logging.getLogger(__name__)


PRICE_COLUMNS = [
    "stock_code", "data_date", "open", "high", "low", "close", "volume",
    "amount", "margin_ratio", "margin_pct_rank", "it_buy", "currency",
]

# 每列已含約 240 日資料，舊列全為重複；以「存在更新列」為條件，退出同步名單的股票仍留最後一列。
BARE_K_RETENTION_SQL = """
    DELETE FROM bare_k_snapshots
    WHERE EXISTS (
        SELECT 1 FROM bare_k_snapshots AS newer
        WHERE newer.stock_id = bare_k_snapshots.stock_id
          AND newer.date > bare_k_snapshots.date
    )
"""

# 超過 30 天沒更新的裸K快照＝該股已退出同步名單；頁面只讀仍在同步的股票，回到名單時會重新寫入
BARE_K_STALE_RETENTION_SQL = """
    DELETE FROM bare_k_snapshots WHERE date < CURRENT_DATE - INTERVAL '30 days'
"""

# 族群強勢個股：網站與 AI 報告只讀最新一天；策略命中列留 30 天（get_strategy_hit_stocks 回看 30 天），其餘留 7 天
SECTOR_STOCKS_RETENTION_SQL = """
    DELETE FROM sector_strength_stocks
    WHERE date < CURRENT_DATE - INTERVAL '30 days'
       OR (date < CURRENT_DATE - INTERVAL '7 days' AND is_strategy_hit IS NOT TRUE)
"""

# 投信動能未入選列只在最新一天被讀（持股查詢、共識 score>=70）；歷史查詢都只看 is_selected = true
FUND_MOMENTUM_UNSELECTED_RETENTION_SQL = """
    DELETE FROM strategy_signals
    WHERE strategy_id = 'fund_momentum'
      AND is_selected IS NOT TRUE
      AND date < CURRENT_DATE - INTERVAL '7 days'
"""

# etf_holdings_snapshot 的個股屬性欄位：前端與 pipeline 只讀每支 ETF 最新 2 個 data_date
# （selectDateWithFallback 會退到次新日），更舊日期清成 NULL 以節省空間；weight/shares 永久保留
SNAPSHOT_ATTRIBUTE_COLUMNS: tuple[str, ...] = (
    "price",
    "currency",
    "amount",
    "margin_ratio",
    "change_percent",
    "volatility",
    "market_cap",
    "is_high_5d",
    "is_high_20d",
    "is_high_200d",
    "monthly_revenue",
    "revenue_yoy",
    "revenue_mom",
    "revenue_momentum_rank",
    # is_disposal 不列入：DB 為 NOT NULL DEFAULT false（2026-11-15 UPDATE 實測違反約束），boolean 僅 1 byte
)

SNAPSHOT_ATTRIBUTE_RETENTION_SQL = f"""
    UPDATE etf_holdings_snapshot
    SET {", ".join(f"{c} = NULL" for c in SNAPSHOT_ATTRIBUTE_COLUMNS)}
    WHERE (etf_code, data_date) IN (
        SELECT etf_code, data_date FROM (
            SELECT etf_code, data_date,
                   DENSE_RANK() OVER (PARTITION BY etf_code ORDER BY data_date DESC) AS date_rank
            FROM (SELECT DISTINCT etf_code, data_date FROM etf_holdings_snapshot) AS d
        ) AS ranked
        WHERE date_rank > 2
    )
      AND ({" OR ".join(f"{c} IS NOT NULL" for c in SNAPSHOT_ATTRIBUTE_COLUMNS)})
"""


def _finite_or_none(value) -> float | None:
    """NaN / ±inf / 缺值 → None（inf 寫入 JSON/SQL 會失敗）。"""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def build_price_records(df: pd.DataFrame) -> list[dict]:
    """OHLCV long-format → stock_prices_daily 列；close 缺值的列不輸出。

    無價（價格表尚未更新、無成交、下市）的列若寫入，會產生或覆蓋出 close 為 NULL 的列。
    volume / margin_ratio / it_buy 缺值為 0；margin_pct_rank 缺值或缺欄為 None（不合格不補 0）。
    """
    records: list[dict] = []
    has_rank = "margin_pct_rank" in df.columns
    for row in df.to_dict("records"):
        close = _finite_or_none(row.get("close"))
        if close is None:
            continue
        day = row["date"]
        records.append({
            "stock_code": str(row["stock_id"]),
            "data_date": day.strftime("%Y-%m-%d") if hasattr(day, "strftime") else str(day),
            "open": _finite_or_none(row.get("open")),
            "high": _finite_or_none(row.get("high")),
            "low": _finite_or_none(row.get("low")),
            "close": close,
            "volume": int(_finite_or_none(row.get("volume")) or 0),
            "amount": _finite_or_none(row.get("amount")),
            "margin_ratio": _finite_or_none(row.get("margin_ratio")) or 0,
            "margin_pct_rank": _finite_or_none(row.get("margin_pct_rank")) if has_rank else None,
            "it_buy": int(_finite_or_none(row.get("it_buy")) or 0),
            "currency": "TWD",
        })
    return records


def _dedupe_by_keys(records: list[dict], key_columns: list[str]) -> list[dict]:
    """同鍵保留最後一筆（同一條 ON CONFLICT DO UPDATE 不可觸碰同列兩次）。"""
    return list({tuple(r[k] for k in key_columns): r for r in records}.values())


class SQLStorage:
    def __init__(self):
        # Load env
        load_dotenv('.env.local')
        
        # Try to use full DB URL first (Best for GitHub Actions / Production)
        full_url = os.getenv("SUPABASE_DB_URL")
        if full_url:
            self.db_url = full_url
        else:
            # Fallback to constructing it (Old way)
            supabase_url = os.getenv("NEXT_PUBLIC_SUPABASE_URL")
            if not supabase_url:
                raise ValueError("NEXT_PUBLIC_SUPABASE_URL or SUPABASE_DB_URL not found")
            
            project_ref = supabase_url.split("//")[1].split(".")[0]
            db_password = os.getenv("SUPABASE_DB_PASSWORD")
            if not db_password:
                raise ValueError("SUPABASE_DB_PASSWORD not found")
            
            self.db_url = f"postgresql://postgres:{db_password}@db.{project_ref}.supabase.co:5432/postgres"
            
        self.engine = sqlalchemy.create_engine(
            self.db_url,
            connect_args={"client_encoding": "utf8"},
        )
        self._ensure_tables()

    def _ensure_tables(self):
        """確保所有必要的資料表都已建立"""
        with self.engine.connect() as conn:
            conn.execute(text("""
                CREATE TABLE IF NOT EXISTS stock_basic_info (
                    stock_code TEXT PRIMARY KEY,
                    name_short TEXT,
                    name_full TEXT,
                    industry TEXT,
                    updated_at TIMESTAMPTZ DEFAULT NOW()
                );
            """))
            conn.commit()

    def _bulk_upsert(
        self,
        sql: str,
        columns: list[str],
        key_columns: list[str],
        records: list[dict],
        page_size: int = 1000,
    ) -> None:
        """以 execute_values 多列 VALUES 批次 upsert（單一交易）。

        `conn.execute(text(...), list_of_dicts)` 走 psycopg2 executemany，
        每列一次網路來回（CI → Supabase 約 140ms/列，45k 筆 ≈ 105 分鐘）；
        execute_values 每 page_size 列一次來回。

        Args:
            sql: 含 `VALUES %s` 佔位的 INSERT ... ON CONFLICT 語句。
            columns: 依 VALUES 欄位順序的 record key。
            key_columns: ON CONFLICT 鍵，用於同批去重。
            records: 待寫入資料。
            page_size: 每條 SQL 的列數。
        """
        rows = _dedupe_by_keys(records, key_columns)
        template = "(" + ", ".join(f"%({c})s" for c in columns) + ")"
        raw = self.engine.raw_connection()
        try:
            with raw.cursor() as cur:
                execute_values(cur, sql, rows, template=template, page_size=page_size)
            raw.commit()
        except Exception:
            raw.rollback()
            raise
        finally:
            raw.close()

    def upsert_stock_prices(self, df: pd.DataFrame) -> int:
        """OHLCV 寫入 stock_prices_daily（單一交易；只寫有收盤價的列）。回傳寫入列數。

        失敗整批 rollback 並 raise，呼叫端（SyncOHLCVStep）負責記錄。
        """
        records = build_price_records(df)
        if not records:
            return 0
        sql = (
            f"INSERT INTO stock_prices_daily ({', '.join(PRICE_COLUMNS)}) VALUES %s "
            f"ON CONFLICT (stock_code, data_date) "
            f"{conflict_update_clause('stock_prices_daily', PRICE_COLUMNS[2:])}"
        )
        self._bulk_upsert(sql, PRICE_COLUMNS, ["stock_code", "data_date"], records)
        return len(records)

    def get_target_stocks(self, etf_code: str) -> list:
        """從 etf_holdings_snapshot 取得目標股票清單"""
        with self.engine.connect() as conn:
            query = text("""
                SELECT DISTINCT stock_code
                FROM etf_holdings_snapshot
                WHERE etf_code = :etf_code
                ORDER BY stock_code
            """)
            result = conn.execute(query, {"etf_code": etf_code})
            return [row[0] for row in result]

    def get_all_target_stocks(self) -> list:
        """從 etf_holdings_snapshot 取得所有 ETF 的成分股（去重合集）"""
        with self.engine.connect() as conn:
            query = text("""
                SELECT DISTINCT stock_code
                FROM etf_holdings_snapshot
                ORDER BY stock_code
            """)
            result = conn.execute(query)
            return [row[0] for row in result]

    def get_strategy_hit_stocks(self, lookback_days: int = 30) -> list:
        """取得最近 N 天內曾策略命中的股票代號（曾命中就持續追蹤）"""
        with self.engine.connect() as conn:
            query = text("""
                SELECT DISTINCT stock_id
                FROM sector_strength_stocks
                WHERE date >= CURRENT_DATE - :lookback_days
                  AND is_strategy_hit = true
                ORDER BY stock_id
            """)
            result = conn.execute(query, {"lookback_days": lookback_days})
            return [row[0] for row in result]

    def save_diff_logs(self, diff_logs: list):
        """Upsert diff logs 到 etf_diff_logs 表（SQLAlchemy，避免 REST API 409）。"""
        if not diff_logs:
            return

        update_clause = conflict_update_clause("etf_diff_logs", [
            "change_type", "change_category", "stock_name",
            "prev_shares", "curr_shares", "diff_shares",
            "prev_weight", "curr_weight", "diff_weight",
            "is_significant", "description",
        ])
        upsert_sql = text(f"""
            INSERT INTO etf_diff_logs
                (etf_code, stock_code, stock_name, data_date, change_type,
                 change_category,
                 prev_shares, curr_shares, diff_shares,
                 prev_weight, curr_weight, diff_weight,
                 is_significant, description)
            VALUES
                (:etf_code, :stock_code, :stock_name, :data_date, :change_type,
                 :change_category,
                 :prev_shares, :curr_shares, :diff_shares,
                 :prev_weight, :curr_weight, :diff_weight,
                 :is_significant, :description)
            ON CONFLICT (etf_code, stock_code, data_date)
            {update_clause}
        """)

        with self.engine.connect() as conn:
            conn.execute(upsert_sql, diff_logs)
            conn.commit()
        logger.info(f"Saved {len(diff_logs)} diff logs via SQLAlchemy.")

    def upsert_revenue_data(self, records: list):
        """批次更新營收數據 (Bulk)"""
        if not records:
            return
            
        logger.info(f"準備寫入 {len(records)} 筆營收記錄...")
        update_clause = conflict_update_clause(
            "stock_revenue_monthly", ["revenue", "revenue_yoy", "revenue_mom"], touch=["created_at"]
        )
        upsert_sql = f"""
            INSERT INTO stock_revenue_monthly (stock_code, data_date, revenue, revenue_yoy, revenue_mom)
            VALUES %s
            ON CONFLICT (stock_code, data_date)
            {update_clause}
        """
        self._bulk_upsert(
            upsert_sql,
            ["stock_code", "data_date", "revenue", "revenue_yoy", "revenue_mom"],
            ["stock_code", "data_date"],
            records,
        )
        logger.info("✅ 營收數據寫入完成")

    def get_max_shareholder_date(self) -> str | None:
        """回傳 stock_shareholder_weekly 最新 data_date（YYYY-MM-DD），無資料則 None。"""
        with self.engine.connect() as conn:
            return conn.execute(
                text("SELECT MAX(data_date)::text FROM stock_shareholder_weekly")
            ).scalar()

    def get_max_equity_snapshot_date(self) -> str | None:
        """回傳 equity_distribution_stats 最新 snapshot_date（YYYY-MM-DD），無資料則 None。"""
        with self.engine.connect() as conn:
            return conn.execute(
                text("SELECT MAX(snapshot_date)::text FROM equity_distribution_stats")
            ).scalar()

    def upsert_shareholder_data(self, records: list) -> dict:
        """批次更新集保數據，跳過 DB 已存在的日期（TDCC 週更，舊資料不變）

        Returns:
            dict: written, skipped, source_dates, new_dates, db_max_date
        """
        if not records:
            return {
                "written": 0,
                "skipped": 0,
                "source_dates": [],
                "new_dates": [],
                "db_max_date": self.get_max_shareholder_date(),
            }

        source_dates = sorted({r["data_date"] for r in records})
        db_max_date = self.get_max_shareholder_date()

        # 查 DB 已有哪些 (stock_code, data_date) 組合
        # 用組合判斷而非只看日期，避免新進選股池的股票遺漏歷史資料
        with self.engine.connect() as conn:
            existing = {
                (row[0], row[1]) for row in conn.execute(
                    text("SELECT stock_code, data_date::text FROM stock_shareholder_weekly")
                )
            }

        new_records = [r for r in records if (r['stock_code'], r['data_date']) not in existing]
        if not new_records:
            logger.info(
                "集保數據 0 筆新寫入（FinLab 來源期數 %s → %s；DB 最新期 %s）",
                source_dates[0],
                source_dates[-1],
                db_max_date or "（無）",
            )
            return {
                "written": 0,
                "skipped": len(records),
                "source_dates": source_dates,
                "new_dates": [],
                "db_max_date": db_max_date,
            }

        new_dates = sorted({r['data_date'] for r in new_records})
        logger.info(f"準備寫入 {len(new_records)} 筆集保記錄（涉及日期：{new_dates}）...")
        update_clause = conflict_update_clause(
            "stock_shareholder_weekly",
            ["holder_count", "shares_held", "custody_ratio"],
            touch=["created_at"],
        )
        upsert_sql = f"""
            INSERT INTO stock_shareholder_weekly
            (stock_code, data_date, shareholder_tier, holder_count, shares_held, custody_ratio)
            VALUES %s
            ON CONFLICT (stock_code, data_date, shareholder_tier)
            {update_clause}
        """
        self._bulk_upsert(
            upsert_sql,
            ["stock_code", "data_date", "shareholder_tier", "holder_count", "shares_held", "custody_ratio"],
            ["stock_code", "data_date", "shareholder_tier"],
            new_records,
        )
        logger.info("✅ 集保數據寫入完成")
        return {
            "written": len(new_records),
            "skipped": len(records) - len(new_records),
            "source_dates": source_dates,
            "new_dates": new_dates,
            "db_max_date": db_max_date,
        }

    def upsert_broker_transactions(self, records: list):
        """批次更新券商買賣超數據"""
        if not records:
            return

        logger.info(f"準備寫入 {len(records)} 筆券商交易記錄...")
        update_clause = conflict_update_clause(
            "stock_broker_transactions",
            ["buy_amount", "sell_amount", "net_volume", "force_metric"],
            touch=["created_at"],
        )
        upsert_sql = f"""
            INSERT INTO stock_broker_transactions
            (stock_code, data_date, buy_amount, sell_amount, net_volume, force_metric)
            VALUES %s
            ON CONFLICT (stock_code, data_date)
            {update_clause}
        """
        columns = ["stock_code", "data_date", "buy_amount", "sell_amount", "net_volume", "force_metric"]
        # 分片各自 commit：單片失敗不影響其他片（沿用原行為）
        chunk_size = 3000
        for i in range(0, len(records), chunk_size):
            chunk = records[i:i+chunk_size]
            try:
                self._bulk_upsert(upsert_sql, columns, ["stock_code", "data_date"], chunk)
                logger.info(f"已寫入 {i + len(chunk)} / {len(records)} 筆券商記錄...")
            except Exception as e:
                logger.error(f"寫入券商數據片段失敗 (index {i}): {e}")
                continue
        logger.info("✅ 券商交易數據寫入完成")
    
    def cleanup_old_data(self):
        """清除過舊資料以節省 Supabase 空間"""
        logger.info("開始執行數據庫容量自動優化...")
        try:
            with self.engine.connect() as conn:
                # 1. 每日股價 (佔最大空間)
                sql_prices = text("DELETE FROM stock_prices_daily WHERE data_date < CURRENT_DATE - INTERVAL '260 days'")
                res_prices = conn.execute(sql_prices)

                # 2. 持股快照（etf_holdings_snapshot）永久保留：ETF 持股歷史只能抓當日、無法回補，禁止刪除
                #    只清空每支 ETF 最新 2 個日期以外的個股屬性欄位
                res_snapshot_attrs = conn.execute(text(SNAPSHOT_ATTRIBUTE_RETENTION_SQL))

                # 3. 券商分點
                sql_broker = text("DELETE FROM stock_broker_transactions WHERE data_date < CURRENT_DATE - INTERVAL '260 days'")
                res_broker = conn.execute(sql_broker)

                # 4. 集保數據 (週資料)
                sql_chips = text("DELETE FROM stock_shareholder_weekly WHERE data_date < CURRENT_DATE - INTERVAL '365 days'")
                res_chips = conn.execute(sql_chips)

                # 5. 營收數據 (月資料，前端年度選擇器最多看去年，400 天足夠)
                sql_revenue = text("DELETE FROM stock_revenue_monthly WHERE data_date < CURRENT_DATE - INTERVAL '400 days'")
                res_revenue = conn.execute(sql_revenue)

                # 6. ETF 新聞（只保留 5 天）
                sql_news = text("DELETE FROM etf_news WHERE pub_date < CURRENT_DATE - INTERVAL '5 days'")
                res_news = conn.execute(sql_news)

                # 7. 策略選股訊號（保留 30 天；投信動能未入選列只留 7 天）
                sql_strategy = text("DELETE FROM strategy_signals WHERE date < CURRENT_DATE - INTERVAL '30 days'")
                res_strategy = conn.execute(sql_strategy)
                res_fund_unselected = conn.execute(text(FUND_MOMENTUM_UNSELECTED_RETENTION_SQL))

                # 8. 族群強勢分析（族群保留 30 天；個股非命中列 7 天、命中列 30 天）
                sql_sector = text("DELETE FROM sector_strength WHERE date < CURRENT_DATE - INTERVAL '30 days'")
                res_sector = conn.execute(sql_sector)

                res_sector_stocks = conn.execute(text(SECTOR_STOCKS_RETENTION_SQL))

                # 9. ETF 持股異動記錄（保留 180 天）
                sql_diff_logs = text("DELETE FROM etf_diff_logs WHERE data_date < CURRENT_DATE - INTERVAL '180 days'")
                res_diff_logs = conn.execute(sql_diff_logs)

                # 10. ETF 買進模式（保留 180 天，前瞻報酬最長 30 天，180 天已足夠回溯）
                sql_buying = text("DELETE FROM etf_buying_patterns WHERE event_date < CURRENT_DATE - INTERVAL '180 days'")
                res_buying = conn.execute(sql_buying)

                # 11. 跨 ETF 共識持股（保留 180 天）
                sql_overlap = text("DELETE FROM etf_stock_overlap WHERE data_date < CURRENT_DATE - INTERVAL '180 days'")
                res_overlap = conn.execute(sql_overlap)

                # 12. 個股三大法人日淨額（保留 90 天；institutional_signals 訊號結果長存不清理）
                sql_inst_stock = text("DELETE FROM institutional_stock_daily WHERE data_date < CURRENT_DATE - INTERVAL '90 days'")
                res_inst_stock = conn.execute(sql_inst_stock)

                # 13. 裸K快照（每檔只留最新一列；30 天沒更新的整檔刪除）
                res_bare_k = conn.execute(text(BARE_K_RETENTION_SQL))
                res_bare_k_stale = conn.execute(text(BARE_K_STALE_RETENTION_SQL))

                # 14. 股東分散統計（週資料，保留 2 年；讀取端只用最近幾期）
                sql_equity = text("DELETE FROM equity_distribution_stats WHERE snapshot_date < CURRENT_DATE - INTERVAL '730 days'")
                res_equity = conn.execute(sql_equity)

                conn.commit()
                logger.info("✅ 自動優化完成！")
                logger.info(f"   - 每日股價已清理: {res_prices.rowcount} 筆")
                logger.info(f"   - 持股快照舊日期屬性已清空: {res_snapshot_attrs.rowcount} 筆")
                logger.info(f"   - 券商交易已清理: {res_broker.rowcount} 筆")
                logger.info(f"   - 集保數據已清理: {res_chips.rowcount} 筆")
                logger.info(f"   - 營收數據已清理: {res_revenue.rowcount} 筆")
                logger.info(f"   - ETF 新聞已清理: {res_news.rowcount} 筆")
                logger.info(f"   - 策略選股訊號已清理: {res_strategy.rowcount} 筆")
                logger.info(f"   - 投信動能未入選列已清理: {res_fund_unselected.rowcount} 筆")
                logger.info(f"   - 族群強勢已清理: {res_sector.rowcount} 筆")
                logger.info(f"   - 族群強勢個股已清理: {res_sector_stocks.rowcount} 筆")
                logger.info(f"   - ETF 持股異動已清理: {res_diff_logs.rowcount} 筆")
                logger.info(f"   - ETF 買進模式已清理: {res_buying.rowcount} 筆")
                logger.info(f"   - ETF 共識持股已清理: {res_overlap.rowcount} 筆")
                logger.info(f"   - 個股法人日淨額已清理: {res_inst_stock.rowcount} 筆")
                logger.info(f"   - 裸K快照已清理: {res_bare_k.rowcount} 筆")
                logger.info(f"   - 裸K過期快照已清理: {res_bare_k_stale.rowcount} 筆")
                logger.info(f"   - 股東分散統計已清理: {res_equity.rowcount} 筆")

        except Exception as e:
            logger.error(f"自動優化失敗: {e}")

    
    def upsert_etf_news(self, etf_code: str, news_list: list) -> int:
        """將 MOPS 公告列表 upsert 進 etf_news，重複筆數靜默跳過。"""
        if not news_list:
            return 0
        # 過濾無效 pub_date（空字串或 None），防止 PostgreSQL date 格式錯誤
        news_list = [item for item in news_list if item.get("pub_date")]
        if not news_list:
            return 0
        records = [
            {
                "etf_code": etf_code,
                "stock_code": item["stock_code"],
                "pub_date": item["pub_date"],
                "pub_time": item.get("pub_time"),
                "title": item["title"],
                "source": item.get("source", "公開資訊觀測站"),
                "url": item.get("url"),
                "content": item.get("content"),
                "speaker": item.get("speaker"),
                "event_date": item.get("event_date"),
                "company_name": item.get("company_name"),
            }
            for item in news_list
        ]
        try:
            with self.engine.connect() as conn:
                before = conn.execute(text("SELECT COUNT(*) FROM etf_news")).scalar()
                for rec in records:
                    conn.execute(
                        text("""
                            INSERT INTO etf_news (etf_code, stock_code, pub_date, pub_time, title, source, url, content, speaker, event_date, company_name)
                            VALUES (:etf_code, :stock_code, :pub_date, :pub_time, :title, :source, :url, :content, :speaker, :event_date, :company_name)
                            ON CONFLICT (etf_code, stock_code, pub_date, title) DO UPDATE SET
                                content = COALESCE(EXCLUDED.content, etf_news.content),
                                speaker = COALESCE(EXCLUDED.speaker, etf_news.speaker),
                                event_date = COALESCE(EXCLUDED.event_date, etf_news.event_date),
                                company_name = COALESCE(EXCLUDED.company_name, etf_news.company_name)
                        """),
                        rec,
                    )
                conn.commit()
                after = conn.execute(text("SELECT COUNT(*) FROM etf_news")).scalar()
                return (after or 0) - (before or 0)
        except Exception as e:
            logger.error(f"upsert_etf_news 失敗: {e}")
            return 0

    _STRATEGY_TRADE_COLUMNS = [
        "strategy_id", "stock_id", "entry_signal_date", "entry_date", "entry_price",
        "exit_signal_date", "exit_date", "exit_price", "latest_date", "latest_close",
        "holding_return", "post_exit_return",
    ]

    def upsert_strategy_trades(self, records: list) -> None:
        """Upsert 策略持有期間至 strategy_trades（鍵：strategy_id, stock_id, entry_signal_date）。

        Args:
            records: price_trade_episodes() 輸出的 row dict，另含 strategy_id。
        """
        if not records:
            return
        logger.info(f"準備寫入 {len(records)} 筆策略持有期間...")
        update_clause = conflict_update_clause(
            "strategy_trades", self._STRATEGY_TRADE_COLUMNS[3:], touch=["updated_at"]
        )
        upsert_sql = f"""
            INSERT INTO strategy_trades ({", ".join(self._STRATEGY_TRADE_COLUMNS)})
            VALUES %s
            ON CONFLICT (strategy_id, stock_id, entry_signal_date)
            {update_clause}
        """
        self._bulk_upsert(
            upsert_sql,
            self._STRATEGY_TRADE_COLUMNS,
            ["strategy_id", "stock_id", "entry_signal_date"],
            records,
        )
        logger.info("✅ 策略持有期間寫入完成")

    def prune_strategy_trades(
        self, strategy_id: str, since: str, keep: list[tuple[str, str]]
    ) -> int:
        """刪除某策略在重算視窗內（無出場訊號或出場訊號日 >= since）、但不在 keep 鍵集合的列。

        Args:
            strategy_id: 策略代號。
            since: 重算視窗起日（YYYY-MM-DD）。
            keep: 本次推導出的 (stock_id, entry_signal_date) 鍵。

        Returns:
            刪除筆數。
        """
        with self.engine.connect() as conn:
            result = conn.execute(
                text("""
                    DELETE FROM strategy_trades t
                    WHERE t.strategy_id = :strategy_id
                      AND (t.exit_signal_date IS NULL OR t.exit_signal_date >= CAST(:since AS date))
                      AND NOT EXISTS (
                          SELECT 1
                          FROM unnest(CAST(:stock_ids AS text[]), CAST(:dates AS date[])) AS k(stock_id, entry_signal_date)
                          WHERE k.stock_id = t.stock_id AND k.entry_signal_date = t.entry_signal_date
                      )
                """),
                {
                    "strategy_id": strategy_id,
                    "since": since,
                    "stock_ids": [k[0] for k in keep],
                    "dates": [k[1] for k in keep],
                },
            )
            conn.commit()
            return result.rowcount

    def delete_expired_strategy_trades(self, days: int = 365) -> int:
        """刪除出場日早於 days 天前的持有期間，回傳刪除筆數。"""
        with self.engine.connect() as conn:
            result = conn.execute(
                text(
                    "DELETE FROM strategy_trades "
                    "WHERE exit_date < CURRENT_DATE - make_interval(days => :days)"
                ),
                {"days": days},
            )
            conn.commit()
            return result.rowcount

    def upsert_strategy_signals(self, records: list) -> None:
        """Upsert strategy signal rows into strategy_signals table.

        Args:
            records: list of dicts with keys:
                strategy_id, date, stock_id, score, is_selected, conditions,
                avg_turnover (optional), liquidity_flag (optional)
        """
        if not records:
            return
        logger.info(f"準備寫入 {len(records)} 筆策略訊號...")
        prepared = [
            {
                **record,
                "avg_turnover": (
                    float(record["avg_turnover"])
                    if record.get("avg_turnover") is not None
                    else None
                ),
                "liquidity_flag": record.get("liquidity_flag"),
            }
            for record in records
        ]
        update_clause = conflict_update_clause(
            "strategy_signals",
            ["score", "is_selected", "conditions", "avg_turnover", "liquidity_flag"],
        )
        upsert_sql = text(f"""
            INSERT INTO strategy_signals
                (strategy_id, date, stock_id, score, is_selected, conditions, avg_turnover, liquidity_flag)
            VALUES
                (:strategy_id, :date, :stock_id, :score, :is_selected, CAST(:conditions AS jsonb), :avg_turnover, :liquidity_flag)
            ON CONFLICT (strategy_id, date, stock_id)
            {update_clause}
        """)
        with self.engine.connect() as conn:
            chunk_size = 3000
            for i in range(0, len(prepared), chunk_size):
                conn.execute(upsert_sql, prepared[i:i+chunk_size])
            conn.commit()
        logger.info("✅ 策略訊號寫入完成")

    def get_latest_strategy_signal_date(self, strategy_ids: list):
        """取得指定策略在 strategy_signals 的最新（成功寫入）日期。

        Args:
            strategy_ids: 欲檢查的 strategy_id 清單。

        Returns:
            datetime.date | None：最新日期；若無任何資料則回傳 None。
        """
        if not strategy_ids:
            return None
        with self.engine.connect() as conn:
            query = text("""
                SELECT MAX(date)
                FROM strategy_signals
                WHERE strategy_id = ANY(:strategy_ids)
            """)
            result = conn.execute(query, {"strategy_ids": list(strategy_ids)}).fetchone()
            return result[0] if result else None

    def _get_stock_name(self, stock_code: str) -> str:
        """從 stock_basic_info 取得股票名稱"""
        try:
            with self.engine.connect() as conn:
                query = text("SELECT name_short FROM stock_basic_info WHERE stock_code = :code")
                result = conn.execute(query, {'code': stock_code}).fetchone()
                return result[0] if result else stock_code
        except Exception:
            return stock_code


