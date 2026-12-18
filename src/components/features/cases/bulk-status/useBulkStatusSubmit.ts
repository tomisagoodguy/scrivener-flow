'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { setCasesStatus } from '@/app/actions/caseBulkStatus';
import { CASE_STATUS_ACTIVE, CASE_STATUS_CLOSED } from '@/lib/constants/caseConstants';
import type { CaseSelectionValue } from './CaseSelectionContext';

export const BULK_ACTION_LABEL = { close: '結案', reopen: '恢復承辦' } as const;

/**
 * 送出批次狀態變更並以 toast 回報每件結果。
 * 成功更新的案件從選取移除；未更新者保留選取以便重試。
 * @returns 是否整體成功（ok=true，可關閉確認視窗）
 */
export function useBulkStatusSubmit(selection: CaseSelectionValue) {
    const router = useRouter();
    const [submitting, setSubmitting] = useState(false);

    async function submit(): Promise<boolean> {
        if (submitting) return false;
        setSubmitting(true);
        const { mode, selected, removeMany } = selection;
        const numberOf = (ids: string[]) =>
            ids.map((id) => selected.find((c) => c.id === id)?.case_number ?? id).join('、');
        const label = BULK_ACTION_LABEL[mode];
        try {
            const result = await setCasesStatus(
                selected.map((c) => c.id),
                mode === 'close' ? CASE_STATUS_CLOSED : CASE_STATUS_ACTIVE
            );
            if (!result.ok) {
                toast.error(result.error ?? `${label}失敗`);
                return false;
            }
            if (result.updatedIds.length > 0) toast.success(`已${label} ${result.updatedIds.length} 件`);
            if (result.notUpdatedIds.length > 0) {
                toast.warning(`以下案件未能${label}（可能無權限或已不存在）：${numberOf(result.notUpdatedIds)}`);
            }
            if (result.calendarFailedIds.length > 0) {
                toast.warning(`行事曆未同步，請稍後到案件頁重新儲存：${numberOf(result.calendarFailedIds)}`);
            }
            removeMany(result.updatedIds);
            router.refresh();
            return true;
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error('[useBulkStatusSubmit] 批次狀態變更失敗:', e);
            toast.error(`${label}失敗：${msg}`);
            return false;
        } finally {
            setSubmitting(false);
        }
    }

    return { submit, submitting };
}
