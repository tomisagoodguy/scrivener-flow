/**
 * cases-bulk-close task 2.1 / 2.2：選取 Context 與勾選框。
 * spec：Case selection eligibility
 */

import React from 'react';
import { render, renderHook, screen, fireEvent, act } from '@testing-library/react';
import { CaseSelectionProvider, useCaseSelection, type CaseSummary } from '../CaseSelectionContext';
import CaseSelectCheckbox from '../CaseSelectCheckbox';
import CaseBulkStatusScope from '../CaseBulkStatusScope';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/app/actions/caseBulkStatus', () => ({ setCasesStatus: jest.fn() }));

const A: CaseSummary = { id: 'a', case_number: 'AA1272344', buyer_name: '廖于萩', seller_name: '陳碧月' };
const B: CaseSummary = { id: 'b', case_number: 'AB1281450', buyer_name: '阮宥芯', seller_name: '袁惟文' };
const C: CaseSummary = { id: 'c', case_number: 'AB1280044', buyer_name: '蔡家豪', seller_name: '林可昂' };

function renderCtx() {
    const { result } = renderHook(() => useCaseSelection(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
            <CaseSelectionProvider mode="close">{children}</CaseSelectionProvider>
        ),
    });
    return result;
}

describe('CaseSelectionContext', () => {
    it('Provider 外使用回傳 null', () => {
        const { result } = renderHook(() => useCaseSelection());
        expect(result.current).toBeNull();
    });

    it('toggle 加入再移除，保留勾選順序', () => {
        const ref = renderCtx();
        act(() => ref.current!.toggle(A));
        act(() => ref.current!.toggle(B));
        expect(ref.current!.selected.map((c) => c.id)).toEqual(['a', 'b']);
        expect(ref.current!.isSelected('a')).toBe(true);

        act(() => ref.current!.toggle(A));
        expect(ref.current!.selected.map((c) => c.id)).toEqual(['b']);
        expect(ref.current!.isSelected('a')).toBe(false);
    });

    it('clear 清空全部', () => {
        const ref = renderCtx();
        act(() => {
            ref.current!.toggle(A);
            ref.current!.toggle(B);
        });
        act(() => ref.current!.clear());
        expect(ref.current!.selected).toEqual([]);
    });

    it('removeMany 只移除指定 id', () => {
        const ref = renderCtx();
        act(() => {
            ref.current!.toggle(A);
            ref.current!.toggle(B);
            ref.current!.toggle(C);
        });
        act(() => ref.current!.removeMany(['a', 'b']));
        expect(ref.current!.selected.map((c) => c.id)).toEqual(['c']);
    });

    it('暴露 mode', () => {
        const ref = renderCtx();
        expect(ref.current!.mode).toBe('close');
    });
});

describe('CaseSelectCheckbox', () => {
    it('自有案件在 Provider 內顯示勾選框，點擊切換選取', () => {
        render(
            <CaseSelectionProvider mode="close">
                <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />
            </CaseSelectionProvider>
        );
        const box = screen.getByRole('checkbox', { name: '選取 AA1272344' });
        expect(box).not.toBeChecked();
        fireEvent.click(box);
        expect(box).toBeChecked();
        fireEvent.click(box);
        expect(box).not.toBeChecked();
    });

    it('isOwnedByCurrentUser 未定義（舊資料）視為自有，顯示勾選框', () => {
        render(
            <CaseSelectionProvider mode="reopen">
                <CaseSelectCheckbox caseSummary={A} />
            </CaseSelectionProvider>
        );
        expect(screen.getByRole('checkbox')).toBeInTheDocument();
    });

    it('他人分享的唯讀案件不顯示勾選框', () => {
        render(
            <CaseSelectionProvider mode="close">
                <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={false} />
            </CaseSelectionProvider>
        );
        expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('沒有 Provider（其他分頁）不渲染', () => {
        render(<CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />);
        expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('點擊不冒泡到外層（不會觸發列上的連結或點擊）', () => {
        const outer = jest.fn();
        render(
            <CaseSelectionProvider mode="close">
                <div onClick={outer}>
                    <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />
                </div>
            </CaseSelectionProvider>
        );
        fireEvent.click(screen.getByRole('checkbox'));
        expect(outer).not.toHaveBeenCalled();
    });
});

describe('CaseBulkStatusScope', () => {
    it('mode=null（其他分頁）：原樣渲染列表，無勾選框、無選取列', () => {
        render(
            <CaseBulkStatusScope mode={null}>
                <p>table</p>
                <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />
            </CaseBulkStatusScope>
        );
        expect(screen.getByText('table')).toBeInTheDocument();
        expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('mode=close：勾選後出現選取列', () => {
        render(
            <CaseBulkStatusScope mode="close">
                <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />
            </CaseBulkStatusScope>
        );
        expect(screen.queryByRole('region', { name: '批次操作' })).toBeNull();
        fireEvent.click(screen.getByRole('checkbox'));
        expect(screen.getByRole('region', { name: '批次操作' })).toHaveTextContent('已選 1 件');
    });
});

describe('Selection is cleared on navigation', () => {
    it('page.tsx 以分頁為 key：承辦中勾選後切到已結案，選取清空、勾選框未勾', () => {
        const tree = (status: 'Processing' | 'Closed') => (
            <CaseBulkStatusScope key={status} mode={status === 'Processing' ? 'close' : 'reopen'}>
                <CaseSelectCheckbox caseSummary={A} isOwnedByCurrentUser={true} />
            </CaseBulkStatusScope>
        );
        const { rerender } = render(tree('Processing'));
        fireEvent.click(screen.getByRole('checkbox'));
        expect(screen.getByRole('region', { name: '批次操作' })).toBeInTheDocument();

        rerender(tree('Closed'));
        expect(screen.queryByRole('region', { name: '批次操作' })).toBeNull();
        expect(screen.getByRole('checkbox')).not.toBeChecked();
    });
});
