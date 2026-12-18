/**
 * cases-bulk-close task 3.1 / 3.2：選取列與確認視窗。
 * spec：Selection bar、Bulk action confirmation、Per-case result reporting
 */

import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { CaseSelectionProvider, type BulkStatusMode, type CaseSummary } from '../CaseSelectionContext';
import CaseSelectCheckbox from '../CaseSelectCheckbox';
import CaseSelectionBar from '../CaseSelectionBar';

const mockSetCasesStatus = jest.fn();
jest.mock('@/app/actions/caseBulkStatus', () => ({
    setCasesStatus: (...args: unknown[]) => mockSetCasesStatus(...args),
}));

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useRouter: () => ({ refresh: mockRefresh }),
}));

const mockToast = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock('sonner', () => ({
    toast: {
        success: (...a: unknown[]) => mockToast.success(...a),
        error: (...a: unknown[]) => mockToast.error(...a),
        warning: (...a: unknown[]) => mockToast.warning(...a),
    },
}));

const CASES: CaseSummary[] = [
    { id: 'a', case_number: 'AA1272344', buyer_name: '廖于萩', seller_name: '陳碧月' },
    { id: 'b', case_number: 'AB1281450', buyer_name: '阮宥芯', seller_name: '袁惟文' },
    { id: 'c', case_number: 'AB1280044', buyer_name: '蔡家豪', seller_name: '林可昂' },
    { id: 'd', case_number: 'AB1261273', buyer_name: '王美然', seller_name: '丘晨曦' },
    { id: 'e', case_number: 'AA1270890', buyer_name: '鄭玟鉛', seller_name: '郭信德' },
];

function setup(mode: BulkStatusMode = 'close') {
    render(
        <CaseSelectionProvider mode={mode}>
            {CASES.map((c) => (
                <CaseSelectCheckbox key={c.id} caseSummary={c} isOwnedByCurrentUser={true} />
            ))}
            <CaseSelectionBar />
        </CaseSelectionProvider>
    );
}

function pick(...numbers: string[]) {
    numbers.forEach((n) => fireEvent.click(screen.getByRole('checkbox', { name: `選取 ${n}` })));
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

describe('CaseSelectionBar', () => {
    it('未選取時不渲染', () => {
        setup();
        expect(screen.queryByText(/已選/)).toBeNull();
    });

    it('承辦中：選 2 件顯示件數、兩個案號、清空與結案', () => {
        setup('close');
        pick('AA1272344', 'AB1281450');
        const bar = screen.getByRole('region', { name: '批次操作' });
        expect(bar).toHaveTextContent('已選 2 件');
        expect(bar).toHaveTextContent('AA1272344');
        expect(bar).toHaveTextContent('AB1281450');
        expect(screen.getByRole('button', { name: '清空' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /結案/ })).toBeInTheDocument();
    });

    it('已結案分頁：主要按鈕為恢復承辦', () => {
        setup('reopen');
        pick('AA1272344');
        expect(screen.getByRole('button', { name: /恢復承辦/ })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^✓ 結案$/ })).toBeNull();
    });

    it('選 5 件只列前 3 個案號並顯示「等 5 件」', () => {
        setup();
        pick(...CASES.map((c) => c.case_number));
        const bar = screen.getByRole('region', { name: '批次操作' });
        expect(bar).toHaveTextContent('AA1272344、AB1281450、AB1280044 等 5 件');
        expect(bar).not.toHaveTextContent('AB1261273');
    });

    it('按清空：勾選全取消、選取列消失', () => {
        setup();
        pick('AA1272344', 'AB1281450');
        fireEvent.click(screen.getByRole('button', { name: '清空' }));
        expect(screen.queryByRole('region', { name: '批次操作' })).toBeNull();
        screen.getAllByRole('checkbox').forEach((b) => expect(b).not.toBeChecked());
    });
});

describe('CaseBulkConfirmDialog', () => {
    it('開啟後列出案號與買賣方；取消不呼叫 action、選取不變', () => {
        setup();
        pick('AA1272344', 'AB1281450');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));

        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveTextContent('AA1272344');
        expect(dialog).toHaveTextContent('廖于萩');
        expect(dialog).toHaveTextContent('陳碧月');
        expect(dialog).toHaveTextContent('AB1281450');

        fireEvent.click(screen.getByRole('button', { name: '取消' }));
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(mockSetCasesStatus).not.toHaveBeenCalled();
        expect(screen.getByRole('region', { name: '批次操作' })).toHaveTextContent('已選 2 件');
    });

    it('確認結案：以 Closed 呼叫 action，成功後 refresh、清除已更新案件、toast 成功', async () => {
        mockSetCasesStatus.mockResolvedValue({ ok: true, updatedIds: ['a', 'b'], notUpdatedIds: [], calendarFailedIds: [] });
        setup('close');
        pick('AA1272344', 'AB1281450');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));

        await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
        expect(mockSetCasesStatus).toHaveBeenCalledWith(['a', 'b'], 'Closed');
        expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('2'));
        expect(screen.queryByRole('region', { name: '批次操作' })).toBeNull();
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('恢復承辦：以 Processing 呼叫 action', async () => {
        mockSetCasesStatus.mockResolvedValue({ ok: true, updatedIds: ['a'], notUpdatedIds: [], calendarFailedIds: [] });
        setup('reopen');
        pick('AA1272344');
        fireEvent.click(screen.getByRole('button', { name: /恢復承辦/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));
        await waitFor(() => expect(mockSetCasesStatus).toHaveBeenCalledWith(['a'], 'Processing'));
    });

    it('送出中確認鈕 disabled，重複點擊不再呼叫', async () => {
        let resolve: (v: unknown) => void = () => {};
        mockSetCasesStatus.mockReturnValue(new Promise((r) => (resolve = r)));
        setup();
        pick('AA1272344');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        const confirm = screen.getByRole('button', { name: '確認' });
        fireEvent.click(confirm);
        await waitFor(() => expect(screen.getByRole('button', { name: /處理中/ })).toBeDisabled());
        fireEvent.click(screen.getByRole('button', { name: /處理中/ }));
        expect(mockSetCasesStatus).toHaveBeenCalledTimes(1);
        await act(async () => resolve({ ok: true, updatedIds: ['a'], notUpdatedIds: [], calendarFailedIds: [] }));
    });

    it('部分未更新：警告列出 C 的案號，C 仍保持選取，A/B 移除', async () => {
        mockSetCasesStatus.mockResolvedValue({ ok: true, updatedIds: ['a', 'b'], notUpdatedIds: ['c'], calendarFailedIds: [] });
        setup();
        pick('AA1272344', 'AB1281450', 'AB1280044');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));

        await waitFor(() => expect(mockToast.warning).toHaveBeenCalledWith(expect.stringContaining('AB1280044')));
        expect(screen.getByRole('checkbox', { name: '選取 AB1280044' })).toBeChecked();
        expect(screen.getByRole('checkbox', { name: '選取 AA1272344' })).not.toBeChecked();
        expect(screen.getByRole('region', { name: '批次操作' })).toHaveTextContent('已選 1 件');
    });

    it('行事曆未同步：顯示警告列出案號，狀態仍視為成功', async () => {
        mockSetCasesStatus.mockResolvedValue({ ok: true, updatedIds: ['a'], notUpdatedIds: [], calendarFailedIds: ['a'] });
        setup();
        pick('AA1272344');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));

        await waitFor(() => expect(mockToast.warning).toHaveBeenCalledWith(expect.stringMatching(/行事曆.*AA1272344/)));
        expect(mockToast.success).toHaveBeenCalled();
    });

    it('action 回錯誤：toast.error 帶原因，不清除任何選取', async () => {
        mockSetCasesStatus.mockResolvedValue({ ok: false, error: '更新失敗：permission denied', updatedIds: [], notUpdatedIds: [], calendarFailedIds: [] });
        setup();
        pick('AA1272344', 'AB1281450');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('permission denied')));
        expect(screen.getByRole('region', { name: '批次操作' })).toHaveTextContent('已選 2 件');
    });

    it('action 拋例外：toast.error，不清除選取（不靜默失敗）', async () => {
        mockSetCasesStatus.mockRejectedValue(new Error('network down'));
        setup();
        pick('AA1272344');
        fireEvent.click(screen.getByRole('button', { name: /結案/ }));
        fireEvent.click(screen.getByRole('button', { name: '確認' }));

        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(expect.stringContaining('network down')));
        expect(screen.getByRole('region', { name: '批次操作' })).toHaveTextContent('已選 1 件');
    });
});
