## ADDED Requirements

### Requirement: Exited positions are written once per exit

`PositionSummaryStep` SHALL write an `etf_position_summary` row with `is_active = false` only on the run where a position transitions to exited, or when no earlier row exists for that (etf_code, stock_code). It SHALL NOT write a new row for a position that is exited when the latest row before `target_date` for the same (etf_code, stock_code) already has `is_active = false`. The exited row's `exit_date` SHALL equal the `data_date` of the last `etf_diff_logs` event of that position, and `realized_pnl_pct` SHALL equal the row's `pnl_pct`. Active positions SHALL continue to be written every run.

#### Scenario: Already exited position is skipped

- **WHEN** `PositionSummaryStep` runs for `target_date` and a position computes to `curr_shares = 0` while its latest earlier row has `is_active = false`
- **THEN** no row is written for that position on `target_date`

#### Scenario: Transition to exited writes one row with the real exit date

- **WHEN** a position computes to `curr_shares = 0` and its latest earlier row has `is_active = true`
- **THEN** one row is written with `is_active = false`, `exit_date` equal to the date of the last diff event, and `realized_pnl_pct` equal to `pnl_pct`

##### Example: exit date is the OUT event date, not the run date

- **GIVEN** 00981A / 2330 has a BUY on 2026-10-01 and an OUT on 2026-11-20, and the latest earlier row (2026-11-19) has `is_active = true`
- **WHEN** the step runs for `target_date = 2026-11-20`
- **THEN** a row is written with `is_active = false` and `exit_date = 2026-11-20`; a run for `target_date = 2026-11-21` writes no row for 00981A / 2330

#### Scenario: Exited position without earlier row is written

- **WHEN** a position computes to `curr_shares = 0` and no earlier row exists for that (etf_code, stock_code)
- **THEN** one row is written with `is_active = false`

#### Scenario: Re-entry resumes daily rows

- **WHEN** a position whose latest earlier row has `is_active = false` receives a new BUY or IN event so that `curr_shares > 0`
- **THEN** a row with `is_active = true` is written for `target_date` and on every following run while it stays active

### Requirement: Drilldown positions include exited rows written on earlier dates

`getEtfDrilldownPageData` SHALL return, for each stock of the ETF, the most recent `etf_position_summary` row among (a) active rows with `data_date <= dataDate` and (b) exited rows with `data_date` within the 365 days ending at `dataDate`. Exited positions SHALL appear in the result even when their row was written on an earlier date than `dataDate`.

#### Scenario: Old exit row still listed

- **WHEN** a stock's only rows in the window are an exited row dated 30 days before `dataDate`
- **THEN** `latestPositions` contains that stock with `is_active = false` and its stored `exit_date`

#### Scenario: Newer row wins per stock

- **WHEN** a stock has an exited row dated 2026-10-01 and an active row dated 2026-11-27 (re-entered), and `dataDate = 2026-11-27`
- **THEN** `latestPositions` contains exactly one entry for that stock, taken from the 2026-11-27 active row

#### Scenario: Exit older than the window is excluded

- **WHEN** a stock's latest row is an exited row dated more than 365 days before `dataDate`
- **THEN** `latestPositions` does not contain that stock
