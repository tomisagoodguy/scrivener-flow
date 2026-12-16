import {
    CRON_DISPATCH_JOBS,
    dispatchCronJob,
    isAuthorizedCronRequest,
    isCronDispatchJobName,
    taipeiDayOfMonth,
} from '@/lib/cron/workflowDispatch';
import vercelConfig from '../../../../vercel.json';

function okFetch(status = 204) {
    return jest.fn(async () => ({ status, text: async () => '' }));
}

describe('workflowDispatch（Vercel Cron 準時觸發 GitHub Actions）', () => {
    it('只接受正確的 CRON_SECRET', () => {
        expect(isAuthorizedCronRequest('Bearer s3cret', 's3cret')).toBe(true);
        expect(isAuthorizedCronRequest('Bearer wrong', 's3cret')).toBe(false);
        expect(isAuthorizedCronRequest(null, 's3cret')).toBe(false);
        // 沒設 CRON_SECRET 時一律拒絕，避免 "Bearer undefined" 被接受
        expect(isAuthorizedCronRequest('Bearer undefined', undefined)).toBe(false);
    });

    it('vercel.json 的每個 cron 都對應到已定義的 job', () => {
        const names = vercelConfig.crons.map((c) => c.path.replace('/api/cron/dispatch/', ''));
        names.forEach((name) => expect(isCronDispatchJobName(name)).toBe(true));
        expect(new Set(names)).toEqual(new Set(Object.keys(CRON_DISPATCH_JOBS)));
    });

    it('用台灣時間判斷幾號（UTC 前一天 16:00 = 台灣隔天 00:00）', () => {
        expect(taipeiDayOfMonth(new Date('2026-12-07T15:30:00Z'))).toBe(7);
        expect(taipeiDayOfMonth(new Date('2026-12-07T16:00:00Z'))).toBe(8);
    });

    it('呼叫 GitHub workflow_dispatch，帶 ref 與 inputs', async () => {
        const fetchImpl = okFetch();
        const result = await dispatchCronJob(CRON_DISPATCH_JOBS['equity-weekly-retry'], 'tok', new Date(), fetchImpl);
        expect(result).toEqual({ status: 'dispatched', workflow: 'equity_weekly.yml' });
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('https://api.github.com/repos/tomisagoodguy/scrivener-flow/actions/workflows/equity_weekly.yml/dispatches');
        expect(init.method).toBe('POST');
        expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
        expect(JSON.parse(init.body as string)).toEqual({ ref: 'master', inputs: { monday_retry: 'true' } });
    });

    it('月因子只在每月第一週觸發（每月第一個週一）', async () => {
        const fetchImpl = okFetch();
        // 2026-12-07（週一）台灣 23:30
        const first = await dispatchCronJob(CRON_DISPATCH_JOBS['factor-ic'], 'tok', new Date('2026-12-07T15:30:00Z'), fetchImpl);
        expect(first.status).toBe('dispatched');
        // 2026-12-14（週一）不觸發
        const second = await dispatchCronJob(CRON_DISPATCH_JOBS['factor-ic'], 'tok', new Date('2026-12-14T15:30:00Z'), fetchImpl);
        expect(second.status).toBe('skipped');
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('GitHub 回錯誤時回報狀態碼與訊息', async () => {
        const fetchImpl = jest.fn(async () => ({ status: 403, text: async () => 'Resource not accessible' }));
        const result = await dispatchCronJob(CRON_DISPATCH_JOBS['etf-daily'], 'tok', new Date(), fetchImpl);
        expect(result).toEqual({
            status: 'error',
            workflow: 'etf_daily.yml',
            httpStatus: 403,
            message: 'Resource not accessible',
        });
    });
});
