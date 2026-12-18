'use server';

/**
 * /cases 列表批次結案 / 恢復承辦（cases-bulk-close）。
 *
 * - 以受 RLS 約束的 server client 更新，`.select('id')` 回傳實際被更新的列；
 *   要求了卻未回傳者（RLS 擋下 / 不存在）列入 notUpdatedIds，不算成功。
 * - 狀態更新後逐件呼叫既有 syncCase（結案刪事件、恢復重建事件），與
 *   caseService.updateCase 一致：行事曆是輔助行為，失敗不回滾狀態，只回報。
 */

import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { buildContext, syncCase } from '@/services/calendarSyncService';
import { CASE_STATUS_ACTIVE, CASE_STATUS_CLOSED } from '@/lib/constants/caseConstants';
import type { CaseStatus } from '@/types';

export interface SetCasesStatusResult {
    /** false：驗證失敗、未登入或 DB 錯誤（此時不會更新任何案件） */
    ok: boolean;
    error?: string;
    updatedIds: string[];
    notUpdatedIds: string[];
    calendarFailedIds: string[];
}

const MAX_CASES = 100;

const InputSchema = z.object({
    caseIds: z.array(z.string().uuid()).min(1).max(MAX_CASES),
    targetStatus: z.enum([CASE_STATUS_CLOSED, CASE_STATUS_ACTIVE] as [string, string]),
});

function fail(error: string): SetCasesStatusResult {
    return { ok: false, error, updatedIds: [], notUpdatedIds: [], calendarFailedIds: [] };
}

export async function setCasesStatus(caseIds: string[], targetStatus: CaseStatus): Promise<SetCasesStatusResult> {
    const parsed = InputSchema.safeParse({ caseIds, targetStatus });
    if (!parsed.success) return fail(`輸入不合法（需 1–${MAX_CASES} 個案件，狀態僅限結案/承辦中）`);

    const supabase = await createClient();
    const {
        data: { user },
    } = await supabase.auth.getUser();
    if (!user) return fail('未登入');

    const ids = [...new Set(parsed.data.caseIds)];
    const { data, error } = await supabase
        .from('cases')
        .update({ status: parsed.data.targetStatus, updated_at: new Date().toISOString() })
        .in('id', ids)
        .select('id');

    if (error) {
        console.error('[setCasesStatus] 批次更新失敗:', error);
        return fail(`更新失敗：${error.message ?? '未知錯誤'}`);
    }

    const updatedSet = new Set((data ?? []).map((r: { id: string }) => r.id));
    const updatedIds = ids.filter((id) => updatedSet.has(id));
    const notUpdatedIds = ids.filter((id) => !updatedSet.has(id));

    const calendarFailedIds = updatedIds.length > 0 ? await syncCalendars(updatedIds) : [];
    return { ok: true, updatedIds, notUpdatedIds, calendarFailedIds };
}

/**
 * 比照 backfillAll：Google 連線（token + 案件行事曆）只建立一次，逐件共用；
 * 依序同步避免同時打 Google API 觸發限流。遇 needs_reauth 即停止，其餘一併回報未同步。
 * @returns 行事曆未同步成功的案件 id
 */
async function syncCalendars(ids: string[]): Promise<string[]> {
    let ctx: Awaited<ReturnType<typeof buildContext>>;
    try {
        ctx = await buildContext();
    } catch (e) {
        console.error('[setCasesStatus] 建立行事曆連線失敗（不回滾狀態）:', e);
        return [...ids];
    }
    if ('status' in ctx) {
        console.error('[setCasesStatus] 行事曆連線不可用（不回滾狀態）:', ctx);
        return [...ids];
    }

    const failed: string[] = [];
    for (const [i, id] of ids.entries()) {
        try {
            const r = await syncCase(id, ctx);
            if (r.status === 'needs_reauth') return [...failed, ...ids.slice(i)];
            if (r.status !== 'ok') failed.push(id);
        } catch (e) {
            console.error(`[setCasesStatus] 行事曆同步失敗（不回滾狀態）case=${id}:`, e);
            failed.push(id);
        }
    }
    return failed;
}
