"""PositionSummaryStep：出清部位每段只寫一列、exit_date 為實際出清日。"""

from ETF.pipeline.steps.position_summary_step import PositionSummaryStep

KEY = ("00981A", "2330")


def _ev(day: str, change_type: str, diff: int, curr: int, prev: int) -> dict:
    return {
        "etf_code": KEY[0], "stock_code": KEY[1], "data_date": day,
        "change_type": change_type, "diff_shares": diff,
        "curr_shares": curr, "prev_shares": prev,
    }


BUY_THEN_OUT = [
    _ev("2026-10-01", "IN", 1000, 1000, 0),
    _ev("2026-11-20", "OUT", -1000, 0, 1000),
]
PRICES = {"2330": 1000.0}
HIST = {("2330", "2026-10-01"): 900.0, ("2330", "2026-11-20"): 1000.0}


def _compute(diffs: list[dict], target: str, prev_active: dict | None = None) -> list[dict]:
    step = PositionSummaryStep()
    if prev_active is None:
        positions, _ = step._compute(diffs, PRICES, HIST, target)
    else:
        positions, _ = step._compute(diffs, PRICES, HIST, target, prev_active)
    return positions


class TestExitedWrittenOnce:
    def test_already_exited_position_is_skipped(self):
        assert _compute(BUY_THEN_OUT, "2026-11-21", {KEY: False}) == []

    def test_transition_to_exited_writes_real_exit_date(self):
        rows = _compute(BUY_THEN_OUT, "2026-11-20", {KEY: True})
        assert len(rows) == 1
        row = rows[0]
        assert row["is_active"] is False
        assert row["exit_date"] == "2026-11-20"
        assert row["realized_pnl_pct"] == row["pnl_pct"]

    def test_exit_date_is_event_date_not_run_date(self):
        # 範例：前一列（11-19）持有 → 11-20 寫出清列；11-21 已出清 → 不寫
        assert _compute(BUY_THEN_OUT, "2026-11-20", {KEY: True})[0]["exit_date"] == "2026-11-20"
        assert _compute(BUY_THEN_OUT, "2026-11-21", {KEY: False}) == []

    def test_exit_written_after_run_date_keeps_event_date(self):
        # 出清當天缺價未寫入，隔天補寫時 exit_date 仍是事件日
        rows = _compute(BUY_THEN_OUT, "2026-11-23", {KEY: True})
        assert rows[0]["exit_date"] == "2026-11-20"

    def test_exited_without_earlier_row_is_written(self):
        rows = _compute(BUY_THEN_OUT, "2026-11-21", {})
        assert len(rows) == 1
        assert rows[0]["is_active"] is False

    def test_default_prev_active_writes_exited(self):
        assert len(_compute(BUY_THEN_OUT, "2026-11-21")) == 1

    def test_reentry_resumes_active_rows(self):
        diffs = BUY_THEN_OUT + [_ev("2026-11-25", "IN", 500, 500, 0)]
        rows = _compute(diffs, "2026-11-25", {KEY: False})
        assert len(rows) == 1
        assert rows[0]["is_active"] is True
        assert rows[0]["exit_date"] is None
        assert len(_compute(diffs, "2026-11-26", {KEY: True})) == 1


class _Row:
    def __init__(self, **kw):
        self.__dict__.update(kw)
        self._mapping = kw


class _FakeConn:
    """依 SQL 內容回傳假資料；記錄寫入 etf_position_summary 的參數。"""

    def __init__(self, prev_rows: list[_Row]):
        self.prev_rows = prev_rows
        self.prev_params: dict | None = None
        self.written: list[dict] = []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def commit(self):
        pass

    def connect(self):
        return self

    def execute(self, sql, params=None):
        q = str(sql)
        if "INSERT INTO etf_position_summary" in q:
            self.written.extend(params)
            return []
        if "FROM etf_position_summary" in q:
            self.prev_params = params
            return self.prev_rows
        if "FROM etf_diff_logs" in q:
            return [_Row(**e) for e in BUY_THEN_OUT]
        if "FROM stock_prices_daily" in q and "ANY" in q:
            return [_Row(stock_code=s, data_date=d, close=c) for (s, d), c in HIST.items()]
        if "FROM stock_prices_daily" in q:
            return [_Row(stock_code="2330", close=1000.0)]
        return []


class _Ctx:
    def __init__(self, d: str):
        self.date_str = d
        self.is_dry_run = False


class _Services:
    def __init__(self, conn: _FakeConn):
        self.sql_storage = type("S", (), {"engine": conn})()


class TestRunPassesPrevActive:
    def _run(self, target: str, prev_rows: list[_Row]) -> _FakeConn:
        conn = _FakeConn(prev_rows)
        PositionSummaryStep()._run(_Ctx(target), _Services(conn))
        return conn

    def test_prev_exited_row_suppresses_write(self):
        conn = self._run("2026-11-21", [_Row(etf_code="00981A", stock_code="2330", is_active=False)])
        assert conn.prev_params == {"d": "2026-11-21"}
        assert conn.written == []

    def test_prev_active_row_writes_exit(self):
        conn = self._run("2026-11-20", [_Row(etf_code="00981A", stock_code="2330", is_active=True)])
        assert [(r["is_active"], r["exit_date"]) for r in conn.written] == [(False, "2026-11-20")]
