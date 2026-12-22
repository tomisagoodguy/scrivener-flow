import { NextResponse, type NextRequest } from 'next/server';
import {
    CRON_DISPATCH_JOBS,
    dispatchCronJob,
    isAuthorizedCronRequest,
    isCronDispatchJobName,
} from '@/lib/cron/workflowDispatch';

export const dynamic = 'force-dynamic';

/**
 * Vercel Cron 進入點：準時觸發 GitHub Actions workflow（說明見 workflowDispatch.ts）
 * 需要 Vercel 環境變數：CRON_SECRET、GH_DISPATCH_TOKEN
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ job: string }> }) {
    if (!isAuthorizedCronRequest(request.headers.get('authorization'), process.env.CRON_SECRET)) {
        return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { job } = await params;
    if (!isCronDispatchJobName(job)) {
        return NextResponse.json({ success: false, error: `Unknown job: ${job}` }, { status: 404 });
    }

    const token = process.env.GH_DISPATCH_TOKEN;
    if (!token) {
        console.error('[cron/dispatch] GH_DISPATCH_TOKEN 未設定');
        return NextResponse.json({ success: false, error: 'GH_DISPATCH_TOKEN not set' }, { status: 500 });
    }

    try {
        const result = await dispatchCronJob(CRON_DISPATCH_JOBS[job], token);
        if (result.status === 'error') {
            console.error(`[cron/dispatch] ${job} 觸發失敗: ${result.httpStatus} ${result.message}`);
            return NextResponse.json({ success: false, job, ...result }, { status: 502 });
        }
        console.log(`[cron/dispatch] ${job}: ${result.status}`);
        return NextResponse.json({ success: true, job, ...result });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[cron/dispatch] ${job} 例外: ${message}`);
        return NextResponse.json({ success: false, job, error: message }, { status: 500 });
    }
}
