'use client';

import { useState } from 'react';
import { useCaseSelection } from './CaseSelectionContext';
import CaseBulkConfirmDialog from './CaseBulkConfirmDialog';
import { BULK_ACTION_LABEL } from './useBulkStatusSubmit';

/** 摘要最多列出的案號數 */
const SUMMARY_LIMIT = 3;

/**
 * 購物車式選取列：勾選 ≥1 件時固定於畫面底部中央
 * （置中避開右下角 QuickScrollNavigator）。
 */
export default function CaseSelectionBar() {
    const selection = useCaseSelection();
    const [confirming, setConfirming] = useState(false);

    if (!selection || selection.selected.length === 0) return null;

    const { mode, selected, clear } = selection;
    const shown = selected.slice(0, SUMMARY_LIMIT).map((c) => c.case_number).join('、');
    const summary = selected.length > SUMMARY_LIMIT ? `${shown} 等 ${selected.length} 件` : shown;
    const icon = mode === 'close' ? '✓' : '↺';

    return (
        <>
            <section
                aria-label="批次操作"
                className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 w-[min(92vw,640px)] flex items-center gap-3 px-4 py-3 rounded-2xl bg-slate-900 text-white shadow-2xl animate-slide-up"
            >
                <span className="shrink-0 text-sm font-black">🛒 已選 {selected.length} 件</span>
                <span className="flex-1 min-w-0 truncate text-xs text-slate-300" title={summary}>
                    {summary}
                </span>
                <button
                    type="button"
                    onClick={clear}
                    className="shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-200 hover:bg-white/10"
                >
                    清空
                </button>
                <button
                    type="button"
                    onClick={() => setConfirming(true)}
                    className="shrink-0 px-4 py-1.5 rounded-xl text-sm font-black bg-blue-500 hover:bg-blue-600 text-white"
                >
                    {icon} {BULK_ACTION_LABEL[mode]}
                </button>
            </section>
            {confirming && <CaseBulkConfirmDialog selection={selection} onClose={() => setConfirming(false)} />}
        </>
    );
}
