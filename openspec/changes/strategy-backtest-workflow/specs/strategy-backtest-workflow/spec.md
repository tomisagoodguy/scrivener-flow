## ADDED Requirements

### Requirement: Manual-only strategy backtest workflow

The system SHALL provide a GitHub Actions workflow that runs only on `workflow_dispatch`, backtests every strategy in `ALL_STRATEGIES` with FinLab from a user-supplied start date (default 2018-01-01), and uploads the results as a workflow artifact.

#### Scenario: Manual run produces reports

- **WHEN** the user triggers the workflow with a start date
- **THEN** the artifact contains one FinLab HTML report per strategy plus `comparison.csv`, and the run summary shows the comparison table sorted by daily Sharpe

#### Scenario: No side effects

- **WHEN** the workflow runs
- **THEN** it does not write to the database and calls `sim` with `upload=False`

### Requirement: Failure isolation

A failure in one strategy SHALL NOT stop the backtest of the remaining strategies.

#### Scenario: One strategy raises

- **WHEN** one strategy's `get_positions()` raises an exception
- **THEN** the error is logged and the other strategies still appear in `comparison.csv`
