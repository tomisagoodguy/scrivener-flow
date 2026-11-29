# db-space-reclaim Specification

## Purpose

Reclaims dead and free space in Supabase tables and indexes on a weekly schedule so that the Free plan 500 MB database quota reflects live data rather than accumulated bloat from daily retention deletes.

## Requirements

### Requirement: Space measurement per table

The reclaim script SHALL measure, for every table in the `public` schema, its total size (`pg_total_relation_size`) and its reclaimable bytes, computed as heap free space plus dead tuple bytes from `pgstattuple_approx` for the table and its TOAST table, plus for each btree index `size × (1 − avg_leaf_density / 90)` floored at 0. If the `pgstattuple` extension is not available the script SHALL exit with code 1 before rewriting any table.

#### Scenario: Index estimate never negative

- **WHEN** a btree index has `avg_leaf_density` of 95
- **THEN** its reclaimable estimate is 0

#### Scenario: Missing extension aborts before rewriting

- **WHEN** the script runs and `pgstattuple_approx` is not available
- **THEN** no `VACUUM FULL` is executed and the process exits with code 1

---
### Requirement: Threshold-based table rewrite

The reclaim script SHALL run `VACUUM FULL ANALYZE` only on tables whose reclaimable bytes are at least `min_bytes` (default 5 MiB) AND at least `min_ratio` (default 0.20) of total size, in ascending order of total size. Each rewrite SHALL use a connection with a 5 second lock timeout. A table whose rewrite fails or cannot acquire its lock SHALL be recorded and skipped, the remaining tables SHALL still be processed, and the process SHALL exit with code 1 if any table failed.

#### Scenario: Both thresholds required

- **WHEN** table A has 8 MiB reclaimable of 100 MiB total and table B has 2 MiB reclaimable of 4 MiB total
- **THEN** neither table is selected

##### Example: selection and order

| Table | Total | Reclaimable | Selected |
| ----- | ----- | ----------- | -------- |
| a | 60 MiB | 20 MiB | yes, second |
| b | 25 MiB | 9 MiB | yes, first |
| c | 100 MiB | 8 MiB | no (8% < 20%) |
| d | 4 MiB | 2 MiB | no (2 MiB < 5 MiB) |

#### Scenario: Lock timeout skips one table

- **WHEN** the rewrite of the first selected table fails with SQLSTATE 55P03
- **THEN** that table is reported as skipped for lock, the next selected table is still rewritten, and the process exits with code 1

#### Scenario: Dry run rewrites nothing

- **WHEN** the script runs with `--dry-run`
- **THEN** it reports each table's planned action and no `VACUUM` statement is executed

---
### Requirement: Weekly schedule and report

A GitHub Actions workflow SHALL run the reclaim script every Sunday at 06:00 Asia/Taipei (cron `0 22 * * 6` UTC) and on manual dispatch with an optional dry-run input. The script SHALL write a report listing, per table, total size before, reclaimable bytes, action taken, and total size after, followed by the database size before and after, to standard output and to `$GITHUB_STEP_SUMMARY` when that variable is set.

#### Scenario: Report written to step summary

- **WHEN** the script finishes with `GITHUB_STEP_SUMMARY` set to a file path
- **THEN** that file contains a markdown table with one row per measured table and a final line with database size before and after
