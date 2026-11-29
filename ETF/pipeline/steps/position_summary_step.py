"""
Position Summary Step

基於 etf_diff_logs 的現金流法計算各 ETF 每支個股的成本基礎與損益，
每日寫入 etf_position_summary，並彙總寫入 etf_pnl_series。

現金流法：
  CFt = -Δshares × close_t
  cost_basis 累加所有 CF（買入為正成本，賣出回收）
  mv_now = curr_shares × close_today
  pnl = mv_now - cost_basis

屬於輔助步驟，失敗時只 log，不中斷 pipeline。
"""

import logging
from collections import defaultdict
from datetime import date
from typing import Optional

from sqlalchemy import text

from ETF.config.etf_registry import get_all_etf_codes
from ETF.database.upsert_sql import conflict_update_clause
from ETF.pipeline.context import PipelineContext
from typing import TYPE_CHECKING
if TYPE_CHECKING:
    from ETF.pipeline.services import PipelineServices
from ETF.pipeline.steps.base import BaseStep

logger = logging.getLogger(__name__)

# 最多回溯天數（效能保護）
MAX_HISTORY_DAYS = 365


class PositionSummaryStep(BaseStep):
    """每日計算各 ETF 持倉損益，寫入 etf_position_summary + etf_pnl_series（輔助步驟）"""

    @property
    def name(self) -> str:
        return "Position Summary"

    def should_skip(self, ctx: PipelineContext) -> bool:
        return ctx.is_dry_run

    def execute(self, ctx: PipelineContext, services: "PipelineServices") -> PipelineContext:
        try:
            self._run(ctx, services)
        except Exception as e:
            self.logger.error(f"PositionSummaryStep failed: {e}")
        return ctx

    # ------------------------------------------------------------------ private

    def _run(self, ctx: PipelineContext, services: "PipelineServices") -> None:
        target_date = ctx.date_str or date.today().strftime("%Y-%m-%d")
        all_codes = get_all_etf_codes()

        with services.sql_storage.engine.connect() as conn:
            diffs = self._fetch_diffs(conn, all_codes, target_date)
            prices = self._fetch_prices(conn, target_date)
            hist_prices = self._fetch_historical_prices(conn, diffs)
            prev_active = self._fetch_prev_active(conn, target_date)
        positions, pnl_rows = self._compute(diffs, prices, hist_prices, target_date, prev_active)

        if not positions:
            self.logger.warning("No positions computed for %s", target_date)
            return

        with services.sql_storage.engine.connect() as conn:
            self._upsert_positions(conn, positions)
            self._upsert_pnl_series(conn, pnl_rows)
            conn.commit()

        self.logger.info(
            "Upserted %d position rows and %d pnl_series rows for %s",
            len(positions), len(pnl_rows), target_date
        )

    @staticmethod
    def _fetch_diffs(conn, etf_codes: list[str], target_date: str) -> list[dict]:
        rows = conn.execute(text("""
            SELECT etf_code, stock_code, data_date, change_type,
                   diff_shares, curr_shares, prev_shares
            FROM etf_diff_logs
            WHERE etf_code = ANY(:codes)
              AND data_date <= :d
              AND data_date >= CAST(:d AS date) - :days * INTERVAL '1 day'
            ORDER BY data_date
        """), {"codes": etf_codes, "d": target_date, "days": MAX_HISTORY_DAYS})
        return [dict(r._mapping) for r in rows]

    @staticmethod
    def _fetch_prices(conn, target_date: str) -> dict[str, float]:
        rows = conn.execute(text("""
            SELECT stock_code, close
            FROM stock_prices_daily
            WHERE data_date = :d
        """), {"d": target_date})
        return {r.stock_code: float(r.close) for r in rows if r.close is not None}

    @staticmethod
    def _fetch_historical_prices(conn, diffs: list[dict]) -> dict[tuple[str, str], float]:
        """取得 diff events 各事件日的收盤價，用 (stock_code, date_str) 查詢。"""
        pairs: set[tuple[str, str]] = {
            (d["stock_code"], str(d["data_date"])) for d in diffs
        }
        if not pairs:
            return {}
        stock_codes = list({p[0] for p in pairs})
        dates = list({p[1] for p in pairs})
        rows = conn.execute(text("""
            SELECT stock_code, data_date, close
            FROM stock_prices_daily
            WHERE stock_code = ANY(:codes)
              AND data_date = ANY(CAST(:dates AS date[]))
        """), {"codes": stock_codes, "dates": dates})
        return {
            (r.stock_code, str(r.data_date)): float(r.close)
            for r in rows if r.close is not None
        }

    @staticmethod
    def _fetch_prev_active(conn, target_date: str) -> dict[tuple[str, str], bool]:
        """每組 (etf_code, stock_code) 在 target_date 之前最新一列的 is_active。

        用 ``data_date < target_date``（不是全表最新），同日重跑與依日期遞增回補結果一致。
        """
        rows = conn.execute(text("""
            SELECT DISTINCT ON (etf_code, stock_code) etf_code, stock_code, is_active
            FROM etf_position_summary
            WHERE data_date < CAST(:d AS date)
            ORDER BY etf_code, stock_code, data_date DESC
        """), {"d": target_date})
        return {(r.etf_code, r.stock_code): bool(r.is_active) for r in rows}

    def _compute(
        self,
        diffs: list[dict],
        prices: dict[str, float],
        hist_prices: dict[tuple[str, str], float],
        target_date: str,
        prev_active: dict[tuple[str, str], bool] | None = None,
    ) -> tuple[list[dict], list[dict]]:
        """以現金流法計算各部位與 ETF 彙總。

        Args:
            diffs: 近 MAX_HISTORY_DAYS 天的 etf_diff_logs 事件。
            prices: target_date 收盤價。
            hist_prices: (stock_code, 事件日) → 收盤價。
            target_date: 計算日。
            prev_active: (etf_code, stock_code) → data_date < target_date 最新一列的
                is_active；值為 False 的出清部位不輸出。None 或缺鍵表示一律輸出。

        Returns:
            (position 列, etf_pnl_series 列)。
        """
        prev_active = prev_active or {}
        # 按 (etf_code, stock_code) 分組 diffs
        groups: dict[tuple, list[dict]] = defaultdict(list)
        for d in diffs:
            groups[(d["etf_code"], d["stock_code"])].append(d)

        positions: list[dict] = []
        pnl_by_etf: dict[str, dict] = defaultdict(lambda: {
            "total_mv": 0.0, "total_cost": 0.0, "total_pnl": 0.0,
            "total_shares": 0, "active_count": 0,
        })

        for (etf_code, stock_code), events in groups.items():
            close = prices.get(stock_code)
            if close is None or close <= 0:
                continue

            # 依日期排序，最新 event 的 curr_shares 才是真實持倉量
            # snapshot 在股票 OUT 後不會補一筆 shares=0，所以不能用 snapshot 判斷
            sorted_events = sorted(events, key=lambda e: str(e["data_date"]))
            latest_ev = sorted_events[-1]
            curr_shares = float(latest_ev.get("curr_shares") or 0)

            # 現金流法累計成本
            cost_basis = 0.0
            first_entry: Optional[str] = None
            entry_cost_sum = 0.0
            entry_shares_sum = 0.0

            # 視窗外殘存持倉：第一筆 diff 的 prev_shares 代表視窗開始前已持有的股數
            # 用第一筆 diff 當日收盤價作為成本近似值，避免因 MAX_HISTORY_DAYS 截窗
            # 導致 cost_basis 遠低於 mv_now 而產生虛假高報酬
            first_ev = sorted_events[0]
            pre_window_shares = float(first_ev.get("prev_shares") or 0)
            if pre_window_shares > 0:
                pre_price = hist_prices.get((stock_code, str(first_ev["data_date"])), close)
                pre_cost = pre_window_shares * pre_price
                cost_basis += pre_cost
                entry_cost_sum += pre_cost
                entry_shares_sum += pre_window_shares

            for ev in sorted_events:
                delta = float(ev.get("diff_shares") or 0)
                ev_close = hist_prices.get((stock_code, str(ev["data_date"])), close)
                cf = delta * ev_close  # 買入 → delta>0 → cf>0（成本增加）
                cost_basis += cf
                if ev["change_type"] in ("BUY", "IN") and delta > 0:
                    if not first_entry:
                        first_entry = str(ev["data_date"])
                    entry_cost_sum += delta * ev_close
                    entry_shares_sum += delta

            is_active = curr_shares > 0
            # 已出清且前一列也是出清：該段出清已記錄過，不再每日重寫
            if not is_active and prev_active.get((etf_code, stock_code)) is False:
                continue

            mv_now = curr_shares * close
            # 出清時 mv_now=0，pnl = -cost_basis（cost_basis 已含所有賣出回收）
            pnl = mv_now - cost_basis
            # 分母用 entry_cost_sum（總買入成本），避免 cost_basis 在出清後變負數導致 pnl_pct 失真
            pnl_pct = (pnl / entry_cost_sum * 100) if entry_cost_sum > 0.01 else 0.0

            first_date = str(sorted_events[0]["data_date"]) if sorted_events else target_date
            delta_days_val = (
                (date.fromisoformat(target_date) - date.fromisoformat(first_entry)).days
                if first_entry else 0
            )
            entry_price = (entry_cost_sum / entry_shares_sum) if entry_shares_sum > 0 else None

            positions.append({
                "etf_code": etf_code,
                "stock_code": stock_code,
                "data_date": target_date,
                "cost_basis": round(cost_basis / 1e8, 6),
                "mv_now": round(mv_now / 1e8, 6),
                "pnl": round(pnl / 1e8, 6),
                "pnl_pct": round(pnl_pct, 4),
                "delta_days": delta_days_val,
                "first_entry_date": first_date,
                "entry_price": round(entry_price, 4) if entry_price else None,
                "curr_price": round(close, 4),
                "curr_shares": int(curr_shares),
                "is_active": is_active,
                # 出清日 = 使持股歸零的最後一筆事件日（不是執行日）
                "exit_date": None if is_active else str(latest_ev["data_date"]),
                "realized_pnl_pct": round(pnl_pct, 4) if not is_active else None,
            })

            if is_active:
                etf_agg = pnl_by_etf[etf_code]
                etf_agg["total_mv"] += mv_now / 1e8
                etf_agg["total_cost"] += cost_basis / 1e8
                etf_agg["total_pnl"] += pnl / 1e8
                etf_agg["total_shares"] += int(curr_shares)
                etf_agg["active_count"] += 1

        pnl_rows: list[dict] = []
        for etf_code, agg in pnl_by_etf.items():
            total_pnl_pct = (
                agg["total_pnl"] / agg["total_cost"] * 100
                if agg["total_cost"] > 0.001 else 0.0
            )
            pnl_rows.append({
                "etf_code": etf_code,
                "data_date": target_date,
                "total_mv": round(agg["total_mv"], 6),
                "total_cost": round(agg["total_cost"], 6),
                "total_pnl": round(agg["total_pnl"], 6),
                "total_pnl_pct": round(total_pnl_pct, 4),
                "total_shares": agg["total_shares"],
                "active_count": agg["active_count"],
            })

        return positions, pnl_rows

    @staticmethod
    def _upsert_positions(conn, rows: list[dict]) -> None:
        update_clause = conflict_update_clause("etf_position_summary", [
            "cost_basis", "mv_now", "pnl", "pnl_pct", "delta_days", "curr_price",
            "curr_shares", "is_active", "exit_date", "realized_pnl_pct",
        ])
        sql = text(f"""
            INSERT INTO etf_position_summary
                (etf_code, stock_code, data_date, cost_basis, mv_now, pnl, pnl_pct,
                 delta_days, first_entry_date, entry_price, curr_price, curr_shares,
                 is_active, exit_date, realized_pnl_pct)
            VALUES
                (:etf_code, :stock_code, :data_date, :cost_basis, :mv_now, :pnl, :pnl_pct,
                 :delta_days, :first_entry_date, :entry_price, :curr_price, :curr_shares,
                 :is_active, :exit_date, :realized_pnl_pct)
            ON CONFLICT (etf_code, stock_code, data_date) {update_clause}
        """)
        conn.execute(sql, rows)

    @staticmethod
    def _upsert_pnl_series(conn, rows: list[dict]) -> None:
        update_clause = conflict_update_clause("etf_pnl_series", [
            "total_mv", "total_cost", "total_pnl", "total_pnl_pct", "total_shares", "active_count",
        ])
        sql = text(f"""
            INSERT INTO etf_pnl_series
                (etf_code, data_date, total_mv, total_cost, total_pnl,
                 total_pnl_pct, total_shares, active_count)
            VALUES
                (:etf_code, :data_date, :total_mv, :total_cost, :total_pnl,
                 :total_pnl_pct, :total_shares, :active_count)
            ON CONFLICT (etf_code, data_date) {update_clause}
        """)
        conn.execute(sql, rows)
