/**
 * Vercel Cron → GitHub Actions workflow_dispatch
 *
 * GitHub 的 schedule 觸發常常晚 8–21 小時（2026-12 實測），改由 Vercel Cron 準時呼叫
 * `/api/cron/dispatch/<job>`，再用 workflow_dispatch 啟動對應 workflow。
 * GitHub schedule 仍保留當備援：workflow 裡的 gate job 會在 24 小時內已有
 * workflow_dispatch 成功或進行中時跳過，避免重複跑。
 *
 * 排程時間寫在 vercel.json（UTC）；此檔只定義 job → workflow 的對應。
 */

export const DISPATCH_REPO = 'tomisagoodguy/scrivener-flow';
export const DISPATCH_REF = 'master';

export interface CronDispatchJob {
    /** .github/workflows 下的檔名 */
    workflow: string;
    /** workflow_dispatch inputs；只能放 workflow 有宣告的 input，否則 GitHub 回 422 */
    inputs?: Record<string, string>;
    /** 只在台灣時間每月 1–7 日觸發（搭配每週一的 cron = 每月第一個週一） */
    firstWeekOnly?: boolean;
}

export const CRON_DISPATCH_JOBS = {
    'etf-daily': { workflow: 'etf_daily.yml' },
    financials: { workflow: 'etf_financials.yml' },
    'equity-daily': { workflow: 'etf_equity_daily.yml' },
    'equity-weekly': { workflow: 'equity_weekly.yml' },
    'equity-weekly-retry': { workflow: 'equity_weekly.yml', inputs: { monday_retry: 'true' } },
    'db-maintenance': { workflow: 'db_maintenance.yml' },
    'factor-ic': { workflow: 'factor_ic_monthly.yml', firstWeekOnly: true },
    'fund-holdings': { workflow: 'fund_holdings_monthly.yml' },
} as const satisfies Record<string, CronDispatchJob>;

export type CronDispatchJobName = keyof typeof CRON_DISPATCH_JOBS;

export function isCronDispatchJobName(name: string): name is CronDispatchJobName {
    return Object.prototype.hasOwnProperty.call(CRON_DISPATCH_JOBS, name);
}

/** 台灣時間的「幾號」 */
export function taipeiDayOfMonth(now: Date): number {
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', day: 'numeric' }).format(now);
    return Number(day);
}

/** 是否驗證通過：Vercel Cron 會帶 `Authorization: Bearer <CRON_SECRET>` */
export function isAuthorizedCronRequest(authorization: string | null, cronSecret: string | undefined): boolean {
    if (!cronSecret) return false;
    return authorization === `Bearer ${cronSecret}`;
}

export type DispatchResult =
    | { status: 'dispatched'; workflow: string }
    | { status: 'skipped'; workflow: string; reason: string }
    | { status: 'error'; workflow: string; httpStatus: number; message: string };

type FetchLike = (url: string, init: RequestInit) => Promise<Pick<Response, 'status' | 'text'>>;

export async function dispatchCronJob(
    job: CronDispatchJob,
    token: string,
    now: Date = new Date(),
    fetchImpl: FetchLike = fetch,
): Promise<DispatchResult> {
    if (job.firstWeekOnly && taipeiDayOfMonth(now) > 7) {
        return { status: 'skipped', workflow: job.workflow, reason: '不是每月第一週' };
    }

    const url = `https://api.github.com/repos/${DISPATCH_REPO}/actions/workflows/${job.workflow}/dispatches`;
    const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ref: DISPATCH_REF, inputs: job.inputs ?? {} }),
        cache: 'no-store',
    });

    // 成功時 GitHub 回 204（新版 API 可能回 200 附 run 資訊）
    if (res.status === 204 || res.status === 200) {
        return { status: 'dispatched', workflow: job.workflow };
    }
    const message = (await res.text()).slice(0, 500);
    return { status: 'error', workflow: job.workflow, httpStatus: res.status, message };
}
