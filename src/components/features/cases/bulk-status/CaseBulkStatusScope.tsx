'use client';

import type { ReactNode } from 'react';
import { CaseSelectionProvider, type BulkStatusMode } from './CaseSelectionContext';
import CaseSelectionBar from './CaseSelectionBar';

/**
 * 案件列表的批次操作範圍：mode 為 null（非承辦中/已結案分頁）時原樣輸出 children，
 * 不提供選取（勾選框因此不渲染）；否則包 Provider 並掛上底部選取列。
 */
export default function CaseBulkStatusScope({ mode, children }: { mode: BulkStatusMode | null; children: ReactNode }) {
    if (!mode) return <>{children}</>;
    return (
        <CaseSelectionProvider mode={mode}>
            {children}
            <CaseSelectionBar />
        </CaseSelectionProvider>
    );
}
