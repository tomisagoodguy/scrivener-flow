"""ETF/scripts/reclaim_db_space.py 單元測試。"""

import pytest

from ETF.scripts.reclaim_db_space import (
    ACTION_FAILED,
    ACTION_LOCKED,
    ACTION_PLANNED,
    ACTION_REWRITTEN,
    ACTION_SKIPPED,
    MIB,
    LockNotAvailable,
    TableSpace,
    estimate_index_reclaimable,
    main,
    reclaim,
    select_tables,
)


class FakeDb:
    """記錄 VACUUM 呼叫；可指定哪些表拋鎖逾時或一般錯誤。"""

    def __init__(
        self,
        stats: list[TableSpace],
        *,
        has_ext: bool = True,
        locked: frozenset[str] = frozenset(),
        broken: frozenset[str] = frozenset(),
    ) -> None:
        self._stats = {t.name: t for t in stats}
        self._has_ext = has_ext
        self._locked = locked
        self._broken = broken
        self.vacuumed: list[str] = []
        self._size = 400 * MIB

    def has_pgstattuple(self) -> bool:
        return self._has_ext

    def measure(self) -> list[TableSpace]:
        return list(self._stats.values())

    def database_size(self) -> int:
        return self._size

    def vacuum_full(self, table: str) -> None:
        if table in self._locked:
            raise LockNotAvailable(table)
        if table in self._broken:
            raise RuntimeError("disk full")
        self.vacuumed.append(table)
        t = self._stats[table]
        self._size -= t.reclaimable_bytes
        self._stats[table] = TableSpace(table, t.total_bytes - t.reclaimable_bytes, 0)

    def total_size(self, table: str) -> int:
        return self._stats[table].total_bytes


STATS = [
    TableSpace("big", 60 * MIB, 20 * MIB),
    TableSpace("small", 25 * MIB, 9 * MIB),
    TableSpace("tidy", 100 * MIB, 8 * MIB),
]


class TestReclaim:
    def test_rewrites_selected_tables_small_first(self) -> None:
        db = FakeDb(STATS)
        result = reclaim(db, dry_run=False, min_bytes=5 * MIB, min_ratio=0.20)
        assert db.vacuumed == ["small", "big"]
        actions = {r.name: r.action for r in result.rows}
        assert actions == {"big": ACTION_REWRITTEN, "small": ACTION_REWRITTEN, "tidy": ACTION_SKIPPED}
        assert {r.name: r.total_after for r in result.rows}["big"] == 40 * MIB
        assert result.db_before == 400 * MIB
        assert result.db_after == 371 * MIB
        assert result.ok

    def test_lock_timeout_skips_one_table_and_continues(self) -> None:
        db = FakeDb(STATS, locked=frozenset({"small"}))
        result = reclaim(db, dry_run=False, min_bytes=5 * MIB, min_ratio=0.20)
        assert db.vacuumed == ["big"]
        actions = {r.name: r.action for r in result.rows}
        assert actions["small"] == ACTION_LOCKED
        assert actions["big"] == ACTION_REWRITTEN
        assert not result.ok

    def test_other_error_marks_failed_and_continues(self) -> None:
        db = FakeDb(STATS, broken=frozenset({"small"}))
        result = reclaim(db, dry_run=False, min_bytes=5 * MIB, min_ratio=0.20)
        assert db.vacuumed == ["big"]
        assert {r.name: r.action for r in result.rows}["small"] == ACTION_FAILED
        assert not result.ok

    def test_dry_run_rewrites_nothing(self) -> None:
        db = FakeDb(STATS)
        result = reclaim(db, dry_run=True, min_bytes=5 * MIB, min_ratio=0.20)
        assert db.vacuumed == []
        actions = {r.name: r.action for r in result.rows}
        assert actions == {"big": ACTION_PLANNED, "small": ACTION_PLANNED, "tidy": ACTION_SKIPPED}
        assert result.db_after == result.db_before
        assert result.ok


class TestMain:
    def test_missing_extension_exits_1_without_vacuum(self, monkeypatch, tmp_path) -> None:
        db = FakeDb(STATS, has_ext=False)
        monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
        assert main([], db=db) == 1
        assert db.vacuumed == []

    def test_lock_failure_exits_1(self, monkeypatch) -> None:
        monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
        assert main([], db=FakeDb(STATS, locked=frozenset({"big"}))) == 1

    def test_success_exits_0_and_writes_summary(self, monkeypatch, tmp_path) -> None:
        summary = tmp_path / "summary.md"
        monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
        assert main([], db=FakeDb(STATS)) == 0
        content = summary.read_text(encoding="utf-8")
        for name in ("big", "small", "tidy"):
            assert f"| {name} |" in content
        assert "400.0 MB → 371.0 MB" in content


class TestEstimateIndexReclaimable:
    def test_density_above_fillfactor_is_zero(self) -> None:
        assert estimate_index_reclaimable(10 * MIB, 95.0) == 0

    def test_half_density_reclaims_half(self) -> None:
        # 9,000,000 × (1 − 45 / 90) = 4,500,000
        assert estimate_index_reclaimable(9_000_000, 45.0) == 4_500_000

    def test_empty_index_nan_density_is_zero(self) -> None:
        assert estimate_index_reclaimable(8192, float("nan")) == 0


class TestSelectTables:
    def test_both_thresholds_required(self) -> None:
        stats = [
            TableSpace("a", 100 * MIB, 8 * MIB),  # 8% < 20%
            TableSpace("b", 4 * MIB, 2 * MIB),  # 2 MiB < 5 MiB
        ]
        assert select_tables(stats, 5 * MIB, 0.20) == []

    @pytest.mark.parametrize(
        ("name", "total", "reclaimable", "expected_pos"),
        [("a", 60, 20, 1), ("b", 25, 9, 0), ("c", 100, 8, None), ("d", 4, 2, None)],
    )
    def test_selection_and_order_example(self, name, total, reclaimable, expected_pos) -> None:
        stats = [
            TableSpace("a", 60 * MIB, 20 * MIB),
            TableSpace("b", 25 * MIB, 9 * MIB),
            TableSpace("c", 100 * MIB, 8 * MIB),
            TableSpace("d", 4 * MIB, 2 * MIB),
        ]
        names = [t.name for t in select_tables(stats, 5 * MIB, 0.20)]
        assert names == ["b", "a"]
        if expected_pos is None:
            assert name not in names
        else:
            assert names.index(name) == expected_pos

    def test_exact_thresholds_are_selected(self) -> None:
        stats = [TableSpace("edge", 25 * MIB, 5 * MIB)]  # 正好 5 MiB、正好 20%
        assert [t.name for t in select_tables(stats, 5 * MIB, 0.20)] == ["edge"]
