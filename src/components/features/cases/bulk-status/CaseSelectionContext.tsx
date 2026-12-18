'use client';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

/** close：承辦中分頁批次結案；reopen：已結案分頁批次恢復承辦 */
export type BulkStatusMode = 'close' | 'reopen';

/** 選取列與確認視窗需要的案件摘要 */
export interface CaseSummary {
    id: string;
    case_number: string;
    buyer_name: string;
    seller_name: string;
}

export interface CaseSelectionValue {
    mode: BulkStatusMode;
    /** 依勾選順序排列 */
    selected: CaseSummary[];
    toggle: (c: CaseSummary) => void;
    isSelected: (id: string) => boolean;
    clear: () => void;
    removeMany: (ids: string[]) => void;
}

const CaseSelectionContext = createContext<CaseSelectionValue | null>(null);

/**
 * /cases 列表的多選狀態（只存在記憶體；換分頁或重新整理即清空）。
 * 未包 Provider 的分頁，勾選框與選取列一律不渲染。
 */
export function CaseSelectionProvider({ mode, children }: { mode: BulkStatusMode; children: ReactNode }) {
    const [selectedMap, setSelectedMap] = useState<Map<string, CaseSummary>>(() => new Map());

    const toggle = useCallback((c: CaseSummary) => {
        setSelectedMap((prev) => {
            const next = new Map(prev);
            if (next.has(c.id)) next.delete(c.id);
            else next.set(c.id, c);
            return next;
        });
    }, []);

    const clear = useCallback(() => setSelectedMap(new Map()), []);

    const removeMany = useCallback((ids: string[]) => {
        setSelectedMap((prev) => {
            const next = new Map(prev);
            ids.forEach((id) => next.delete(id));
            return next;
        });
    }, []);

    const value = useMemo<CaseSelectionValue>(
        () => ({
            mode,
            selected: [...selectedMap.values()],
            toggle,
            isSelected: (id: string) => selectedMap.has(id),
            clear,
            removeMany,
        }),
        [mode, selectedMap, toggle, clear, removeMany]
    );

    return <CaseSelectionContext.Provider value={value}>{children}</CaseSelectionContext.Provider>;
}

/** Provider 外回傳 null（呼叫端據此不渲染） */
export function useCaseSelection(): CaseSelectionValue | null {
    return useContext(CaseSelectionContext);
}
