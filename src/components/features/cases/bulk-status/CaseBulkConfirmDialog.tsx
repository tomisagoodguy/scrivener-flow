'use client';

import type { CaseSelectionValue } from './CaseSelectionContext';
import { BULK_ACTION_LABEL, useBulkStatusSubmit } from './useBulkStatusSubmit';

interface CaseBulkConfirmDialogProps {
    selection: CaseSelectionValue;
    onClose: () => void;
}

/** 批次結案 / 恢復承辦的確認視窗：列出每件案號與買賣方，確認後才送出 */
export default function CaseBulkConfirmDialog({ selection, onClose }: CaseBulkConfirmDialogProps) {
    const { submit, submitting } = useBulkStatusSubmit(selection);
    const label = BULK_ACTION_LABEL[selection.mode];

    async function handleConfirm() {
        const ok = await submit();
        if (ok) onClose();
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4">
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="bulk-status-title"
                className="glass-card w-full max-w-md p-6 space-y-4"
            >
                <h2 id="bulk-status-title" className="text-lg font-black text-slate-900 dark:text-slate-100">
                    確定要{label}以下 {selection.selected.length} 件案件？
                </h2>
                <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                    {selection.selected.map((c) => (
                        <li key={c.id} className="py-2 flex items-center gap-3">
                            <span className="font-black text-blue-600 w-24 shrink-0">{c.case_number}</span>
                            <span className="text-slate-700 dark:text-slate-300 truncate">
                                買 {c.buyer_name || '-'} ／ 賣 {c.seller_name || '-'}
                            </span>
                        </li>
                    ))}
                </ul>
                <div className="flex justify-end gap-2 pt-2">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className="px-4 py-2 rounded-xl text-sm font-bold text-slate-600 border border-slate-200 hover:bg-slate-50 disabled:opacity-50"
                    >
                        取消
                    </button>
                    <button
                        type="button"
                        onClick={handleConfirm}
                        disabled={submitting}
                        className="px-4 py-2 rounded-xl text-sm font-black text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60"
                    >
                        {submitting ? '處理中…' : '確認'}
                    </button>
                </div>
            </div>
        </div>
    );
}
