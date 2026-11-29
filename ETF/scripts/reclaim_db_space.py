"""每週回收 Supabase 表與索引空洞，把空間還給 Free 方案額度。

DELETE 只讓空間可被重用，不會縮小資料庫；只有 VACUUM FULL 重寫才會。
量測用 pgstattuple（表與 TOAST：approx_free_space + dead_tuple_len；
btree 索引：size × (1 − avg_leaf_density / 90)），可回收量同時 ≥ min_bytes
且 ≥ min_ratio × 總大小的表才重寫，由小到大逐張，拿不到鎖（5 秒）就跳過。

執行：
  uv run python ETF/scripts/reclaim_db_space.py --dry-run
  uv run python ETF/scripts/reclaim_db_space.py [--min-bytes N] [--min-ratio R]
"""

import argparse
import logging
import math
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from sqlalchemy import text  # noqa: E402
from sqlalchemy.engine import Connection  # noqa: E402
from sqlalchemy.exc import DBAPIError  # noqa: E402

logger = logging.getLogger(__name__)

MIB = 1024 * 1024
DEFAULT_MIN_BYTES = 5 * MIB
DEFAULT_MIN_RATIO = 0.20
BTREE_FILLFACTOR = 90
LOCK_NOT_AVAILABLE_SQLSTATE = "55P03"

ACTION_REWRITTEN = "重寫"
ACTION_SKIPPED = "跳過：未達門檻"
ACTION_LOCKED = "跳過：拿不到鎖"
ACTION_FAILED = "失敗"
ACTION_PLANNED = "預計重寫"


class LockNotAvailable(Exception):
    """VACUUM FULL 在 lock_timeout 內拿不到表鎖。"""


@dataclass(frozen=True)
class TableSpace:
    """單張表的大小與可回收量（bytes）。"""

    name: str
    total_bytes: int
    reclaimable_bytes: int


@dataclass(frozen=True)
class ReclaimRow:
    """報表一列。"""

    name: str
    total_before: int
    reclaimable: int
    action: str
    total_after: int


@dataclass(frozen=True)
class ReclaimResult:
    """整次執行結果；ok 為 False 代表有表失敗或拿不到鎖。"""

    rows: list[ReclaimRow]
    db_before: int
    db_after: int
    ok: bool


class SpaceDb(Protocol):
    """reclaim() 需要的資料庫操作（正式為 PgSpaceDb，測試用假物件）。"""

    def has_pgstattuple(self) -> bool: ...
    def measure(self) -> list[TableSpace]: ...
    def database_size(self) -> int: ...
    def vacuum_full(self, table: str) -> None: ...
    def total_size(self, table: str) -> int: ...


def estimate_index_reclaimable(size_bytes: int, avg_leaf_density: float) -> int:
    """估算 btree 索引重建可回收的 bytes。

    Args:
        size_bytes: 索引大小。
        avg_leaf_density: ``pgstatindex`` 的葉節點平均密度（%）；空索引為 NaN。

    Returns:
        ``size × (1 − density / 90)``，下限 0（btree 預設 fillfactor 90）；NaN 回 0。
    """
    if math.isnan(avg_leaf_density):
        return 0
    return max(int(size_bytes * (1 - avg_leaf_density / BTREE_FILLFACTOR)), 0)


def select_tables(stats: list[TableSpace], min_bytes: int, min_ratio: float) -> list[TableSpace]:
    """挑出可回收量同時 ≥ min_bytes 且 ≥ min_ratio × 總大小的表，依總大小由小到大。

    Args:
        stats: 各表量測結果。
        min_bytes: 可回收量下限（bytes）。
        min_ratio: 可回收量占總大小的下限比例。

    Returns:
        依 ``total_bytes`` 遞增排序的待重寫表。
    """
    chosen = [
        t for t in stats
        if t.reclaimable_bytes >= min_bytes and t.reclaimable_bytes >= min_ratio * t.total_bytes
    ]
    return sorted(chosen, key=lambda t: t.total_bytes)


def reclaim(db: SpaceDb, dry_run: bool, min_bytes: int, min_ratio: float) -> ReclaimResult:
    """量測並重寫超過門檻的表；單表失敗不中斷其餘表。

    Args:
        db: 資料庫操作。
        dry_run: True 時只量測，不執行 VACUUM。
        min_bytes: 可回收量下限（bytes）。
        min_ratio: 可回收量占總大小的下限比例。

    Returns:
        每表報表列（依可回收量遞減）與資料庫前後大小。
    """
    db_before = db.database_size()
    stats = db.measure()
    selected = select_tables(stats, min_bytes, min_ratio)
    actions: dict[str, tuple[str, int]] = {}
    ok = True
    for table in selected:
        if dry_run:
            actions[table.name] = (ACTION_PLANNED, table.total_bytes)
            continue
        try:
            db.vacuum_full(table.name)
            actions[table.name] = (ACTION_REWRITTEN, db.total_size(table.name))
        except LockNotAvailable:
            logger.error("VACUUM FULL %s 拿不到鎖，跳過", table.name)
            actions[table.name] = (ACTION_LOCKED, table.total_bytes)
            ok = False
        except Exception as e:  # 單表錯誤只記錄，繼續其餘表
            logger.error("VACUUM FULL %s 失敗：%s", table.name, e)
            actions[table.name] = (ACTION_FAILED, table.total_bytes)
            ok = False

    rows = [
        ReclaimRow(
            name=t.name,
            total_before=t.total_bytes,
            reclaimable=t.reclaimable_bytes,
            action=actions.get(t.name, (ACTION_SKIPPED, t.total_bytes))[0],
            total_after=actions.get(t.name, (ACTION_SKIPPED, t.total_bytes))[1],
        )
        for t in sorted(stats, key=lambda s: s.reclaimable_bytes, reverse=True)
    ]
    db_after = db_before if dry_run else db.database_size()
    return ReclaimResult(rows=rows, db_before=db_before, db_after=db_after, ok=ok)


def _mb(n: int) -> str:
    return f"{n / MIB:.1f} MB"


def format_report(result: ReclaimResult, dry_run: bool) -> str:
    """轉成 markdown 報表（每表一列 + 資料庫總大小前後）。"""
    title = "## DB 空間回收（dry-run）" if dry_run else "## DB 空間回收"
    lines = [
        title,
        "",
        "| 表 | 重寫前 | 可回收 | 動作 | 重寫後 |",
        "| --- | ---: | ---: | --- | ---: |",
    ]
    lines += [
        f"| {r.name} | {_mb(r.total_before)} | {_mb(r.reclaimable)} | {r.action} | {_mb(r.total_after)} |"
        for r in result.rows
    ]
    lines += ["", f"資料庫總大小：{_mb(result.db_before)} → {_mb(result.db_after)}", ""]
    return "\n".join(lines)


class PgSpaceDb:
    """以 AUTOCOMMIT 連線（get_maintenance_engine）實作 SpaceDb。"""

    _TABLES_SQL = text("""
        SELECT c.oid, c.relname, c.reltoastrelid, pg_total_relation_size(c.oid) AS total
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
    """)
    _HEAP_SQL = text("""
        SELECT approx_free_space + dead_tuple_len
        FROM extensions.pgstattuple_approx(CAST(:oid AS oid))
    """)
    _INDEXES_SQL = text("""
        SELECT i.indexrelid, pg_relation_size(i.indexrelid) AS size
        FROM pg_index i
        JOIN pg_class ic ON ic.oid = i.indexrelid
        JOIN pg_am am ON am.oid = ic.relam
        WHERE i.indrelid = CAST(:oid AS oid) AND am.amname = 'btree'
    """)
    _DENSITY_SQL = text("SELECT avg_leaf_density FROM extensions.pgstatindex(CAST(:oid AS oid))")

    def __init__(self, conn: Connection) -> None:
        self._conn = conn

    def has_pgstattuple(self) -> bool:
        return self._conn.execute(
            text("SELECT 1 FROM pg_extension WHERE extname = 'pgstattuple'")
        ).first() is not None

    def database_size(self) -> int:
        return int(self._conn.execute(text("SELECT pg_database_size(current_database())")).scalar())

    def total_size(self, table: str) -> int:
        return int(self._conn.execute(
            text("SELECT pg_total_relation_size(to_regclass(:name))"), {"name": f"public.{_quote(table)}"}
        ).scalar())

    def measure(self) -> list[TableSpace]:
        result = []
        for row in self._conn.execute(self._TABLES_SQL).all():
            result.append(TableSpace(row.relname, int(row.total), self._reclaimable(row)))
        return result

    def _reclaimable(self, row) -> int:
        total = 0
        for oid in (row.oid, row.reltoastrelid):
            if not oid:
                continue
            try:
                total += int(self._conn.execute(self._HEAP_SQL, {"oid": oid}).scalar() or 0)
            except DBAPIError as e:
                logger.error("量測 %s（oid %s）表空洞失敗，計 0：%s", row.relname, oid, e)
        for idx in self._conn.execute(self._INDEXES_SQL, {"oid": row.oid}).all():
            try:
                density = float(self._conn.execute(self._DENSITY_SQL, {"oid": idx.indexrelid}).scalar())
                total += estimate_index_reclaimable(int(idx.size), density)
            except DBAPIError as e:
                logger.error("量測 %s 索引 %s 失敗，計 0：%s", row.relname, idx.indexrelid, e)
        return total

    def vacuum_full(self, table: str) -> None:
        try:
            self._conn.execute(text(f"VACUUM FULL ANALYZE public.{_quote(table)}"))
        except DBAPIError as e:
            if getattr(e.orig, "pgcode", None) == LOCK_NOT_AVAILABLE_SQLSTATE:
                raise LockNotAvailable(table) from e
            raise


def _quote(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="回收 Supabase 表與索引空洞（VACUUM FULL）")
    parser.add_argument("--dry-run", action="store_true", help="只量測，不重寫")
    parser.add_argument("--min-bytes", type=int, default=DEFAULT_MIN_BYTES)
    parser.add_argument("--min-ratio", type=float, default=DEFAULT_MIN_RATIO)
    return parser.parse_args(argv)


def _run(args: argparse.Namespace, db: SpaceDb) -> int:
    if not db.has_pgstattuple():
        logger.error("pgstattuple 擴充套件未啟用，不執行任何重寫")
        return 1
    result = reclaim(db, args.dry_run, args.min_bytes, args.min_ratio)
    report = format_report(result, args.dry_run)
    print(report)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as f:
            f.write(report)
    return 0 if result.ok else 1


def main(argv: list[str] | None = None, db: SpaceDb | None = None) -> int:
    """CLI 入口；db 參數僅供測試注入。

    Returns:
        0 全部成功；1 缺 pgstattuple、或有表失敗／拿不到鎖。
    """
    args = _parse_args(argv)
    if db is not None:
        return _run(args, db)
    from ETF.database.connection import get_maintenance_engine

    with get_maintenance_engine().connect() as conn:
        logger.info(
            "連線 port=%s lock_timeout=%s statement_timeout=%s",
            conn.execute(text("SELECT inet_server_port()")).scalar(),
            conn.execute(text("SHOW lock_timeout")).scalar(),
            conn.execute(text("SHOW statement_timeout")).scalar(),
        )
        return _run(args, PgSpaceDb(conn))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    sys.exit(main())
