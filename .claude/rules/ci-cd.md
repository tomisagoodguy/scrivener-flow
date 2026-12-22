---
paths:
  - ".github/workflows/**"
---

# CI/CD 規則

> **paths-scoped**：只在觸碰 `.github/workflows/**` 時載入。內容自 CLAUDE.md 遷移（2026-07-05）。

## 工作流

| Workflow | 排程 | 執行內容 |
| :--- | :--- | :--- |
| `etf_daily.yml` | 每日 UTC 12:00（台灣 20:00） | `validate_registry_sync.py` → `main.py --days 30` |
| `etf_financials.yml` | 每日 UTC 13:00（台灣 21:00） | `sync_stock_financials.py --days 60 --skip-shareholder`（券商+月營收） |
| `etf_equity_daily.yml` | 每日 UTC 15:00（台灣 23:00） | `sync_equity_distribution.py`（補當日新增成分股的大戶籌碼） |
| `equity_weekly.yml` | 每週六 UTC 14:00（週一 UTC 01:00 補跑） | `sync_equity_distribution.py` → `sync_stock_financials.py --days 14 --skip-broker --skip-revenue`（集保週排程） |
| `factor_ic_monthly.yml` | 每月第一個週一 UTC 15:00 | `compute_factor_ic.py` |
| `fund_holdings_monthly.yml` | 每月 12、15 日 UTC 01:00 | `run_fund_holdings_sync.py`（SITCA 月報/季報） |
| `db_maintenance.yml` | 每週六 UTC 22:00（台灣週日 06:00） | `reclaim_db_space.py`（空洞達 5 MB 且 20% 的表 VACUUM FULL；手動可選 dry-run） |

## 觸發方式：Vercel Cron 為主、GitHub schedule 備援（2026-12）

GitHub schedule 實測常晚 8–21 小時才觸發，所以改由 Vercel Cron 準時觸發：

- `vercel.json` 的 `crons`（UTC，Hobby 方案準點 ±59 分）→ `GET /api/cron/dispatch/<job>` → GitHub `workflow_dispatch`。job 對應表在 `src/lib/cron/workflowDispatch.ts`。
- Vercel 環境變數：`CRON_SECRET`（Vercel 呼叫 cron 時自動帶 `Authorization: Bearer`，route 驗證）、`GH_DISPATCH_TOKEN`（fine-grained PAT，只授權本 repo，Repository permissions → Actions: Read and write）。
- 各 workflow 的 `schedule` 保留當備援，第一個 job 是 `gate`（`schedule_gate.yml`）：24 小時內已有 `workflow_dispatch` 成功或進行中就跳過主 job。手動或 Vercel 觸發時 gate 不執行。
- 改排程時間要**同時改** workflow 的 cron 與 `vercel.json`。新增 workflow 要在 `CRON_DISPATCH_JOBS` 加一筆，且 dispatch 的 inputs 必須是 workflow 有宣告的 input（否則 GitHub 回 422）。
- **cron 陷阱**：同時寫「日」和「星期」時是「或」不是「且」。`0 15 1-5 * 1` 會在 1–5 日每天加上每個週一都跑；「每月第一個週一」要寫每週一，再用日期判斷（gate 的 `first_week_only`、route 的 `firstWeekOnly`）。

Pipeline 需要的 GitHub Secrets：`SUPABASE_DB_URL`、`FINLAB_API_TOKEN`、`GOOGLE_GEMINI_API_KEY`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_CHANNEL_SECRET`。

## 已知陷阱

- **Claude Code agent worktree 會變成 gitlink**：`.claude/worktrees/` 目錄若被 commit，git 會以 mode `160000` 記錄為 gitlink；CI 的 `git submodule` 步驟找不到對應 `.gitmodules` 記錄就報錯。已在 `.gitignore` 加入 `.claude/worktrees/`，未來 agent worktree 不會再被追蹤。
- **GitHub Actions 免費額度**：Private repo 每月 2,000 分鐘，月底重置。目前三個 workflow 月用量約 800 分鐘。額度用完當月 CI 會失敗，等下月重置即可。
- **Self-hosted Runner 已設定**：`C:\Users\user\actions-runner`（機器名稱 PCFIX8749），開機自動啟動。額度不足時將 workflow 的 `runs-on: ubuntu-latest` 改成 `runs-on: self-hosted` 即可切換到本機執行，不消耗 GitHub 額度。
