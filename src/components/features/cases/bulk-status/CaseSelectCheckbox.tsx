'use client';

import { useCaseSelection, type CaseSummary } from './CaseSelectionContext';

interface CaseSelectCheckboxProps {
    caseSummary: CaseSummary;
    /** false＝他人分享的唯讀案件，不可選；undefined 視為自有 */
    isOwnedByCurrentUser?: boolean;
}

/** 案號格左上角的批次選取勾選框；不在 CaseSelectionProvider 內或唯讀案件時不渲染 */
export default function CaseSelectCheckbox({ caseSummary, isOwnedByCurrentUser }: CaseSelectCheckboxProps) {
    const selection = useCaseSelection();
    if (!selection || isOwnedByCurrentUser === false) return null;

    return (
        <input
            type="checkbox"
            aria-label={`選取 ${caseSummary.case_number}`}
            checked={selection.isSelected(caseSummary.id)}
            onChange={() => selection.toggle(caseSummary)}
            onClick={(e) => e.stopPropagation()}
            className="absolute top-1 left-1 w-4 h-4 cursor-pointer accent-blue-600"
        />
    );
}
