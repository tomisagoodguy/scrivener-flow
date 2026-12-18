/**
 * Tests for setCasesStatus server action（cases-bulk-close）。
 *
 * 涵蓋 spec：Bulk close and reopen execution、Per-case result reporting、
 * Calendar sync after bulk status change。
 */

const mockGetUser = jest.fn();
const mockFrom = jest.fn();
jest.mock('@/lib/supabase/server', () => ({
    createClient: async () => ({
        auth: { getUser: mockGetUser },
        from: mockFrom,
    }),
}));

const mockSyncCase = jest.fn();
const mockBuildContext = jest.fn();
jest.mock('@/services/calendarSyncService', () => ({
    syncCase: (...args: unknown[]) => mockSyncCase(...args),
    buildContext: () => mockBuildContext(),
}));

const CTX = { supabase: {}, userId: 'u1', token: 't', calendarId: 'cal' };

import { setCasesStatus } from '../caseBulkStatus';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

/** update().in().select() 鏈：回傳實際被更新的列 */
interface UpdateBuilder {
    update: jest.Mock;
    in: jest.Mock;
    select: jest.Mock;
}

function makeUpdateBuilder(updatedIds: string[] | null, error: unknown = null): UpdateBuilder {
    const builder: UpdateBuilder = {
        update: jest.fn(() => builder),
        in: jest.fn(() => builder),
        select: jest.fn(() =>
            Promise.resolve({ data: updatedIds ? updatedIds.map((id) => ({ id })) : null, error })
        ),
    };
    return builder;
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    mockSyncCase.mockResolvedValue({ status: 'ok' });
    mockBuildContext.mockResolvedValue(CTX);
});

describe('setCasesStatus 輸入驗證', () => {
    it.each([
        ['空陣列', [], 'Closed'],
        ['非 UUID', ['abc'], 'Closed'],
        ['超過 100 件', Array.from({ length: 101 }, () => A), 'Closed'],
        ['不允許的狀態', [A], 'Cancelled'],
    ])('%s → ok=false 且不更新', async (_label, ids, status) => {
        const result = await setCasesStatus(ids as string[], status as 'Closed');
        expect(result.ok).toBe(false);
        expect(result.error).toBeTruthy();
        expect(result.updatedIds).toEqual([]);
        expect(mockFrom).not.toHaveBeenCalled();
        expect(mockSyncCase).not.toHaveBeenCalled();
    });

    it('未登入 → ok=false 且不更新', async () => {
        mockGetUser.mockResolvedValue({ data: { user: null } });
        const result = await setCasesStatus([A], 'Closed');
        expect(result.ok).toBe(false);
        expect(result.error).toBe('未登入');
        expect(mockFrom).not.toHaveBeenCalled();
    });
});

describe('setCasesStatus 更新與回報', () => {
    it('全部成功：status 寫入 Closed，回報 updatedIds', async () => {
        const builder = makeUpdateBuilder([A, B, C]);
        mockFrom.mockReturnValue(builder);

        const result = await setCasesStatus([A, B, C], 'Closed');

        expect(mockFrom).toHaveBeenCalledWith('cases');
        expect(builder.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'Closed' }));
        expect(builder.in).toHaveBeenCalledWith('id', [A, B, C]);
        expect(result).toEqual({ ok: true, updatedIds: [A, B, C], notUpdatedIds: [], calendarFailedIds: [] });
    });

    it('恢復承辦：status 寫入 Processing', async () => {
        const builder = makeUpdateBuilder([A]);
        mockFrom.mockReturnValue(builder);

        const result = await setCasesStatus([A], 'Processing');

        expect(builder.update).toHaveBeenCalledWith(expect.objectContaining({ status: 'Processing' }));
        expect(result.updatedIds).toEqual([A]);
    });

    it('部分未更新（RLS 擋下）：C 列入 notUpdatedIds，不算成功', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B]));

        const result = await setCasesStatus([A, B, C], 'Closed');

        expect(result.ok).toBe(true);
        expect(result.updatedIds).toEqual([A, B]);
        expect(result.notUpdatedIds).toEqual([C]);
        expect(mockSyncCase).not.toHaveBeenCalledWith(C);
    });

    it('DB 錯誤：ok=false 帶原因，不同步行事曆', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder(null, { message: 'permission denied' }));

        const result = await setCasesStatus([A], 'Closed');

        expect(result.ok).toBe(false);
        expect(result.error).toContain('permission denied');
        expect(result.updatedIds).toEqual([]);
        expect(mockSyncCase).not.toHaveBeenCalled();
    });
});

describe('setCasesStatus 行事曆同步', () => {
    it('行事曆連線只建立一次，每個已更新案件共用同一份 ctx 各呼叫一次 syncCase', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B, C]));

        await setCasesStatus([A, B, C], 'Closed');

        expect(mockBuildContext).toHaveBeenCalledTimes(1);
        expect(mockSyncCase).toHaveBeenCalledTimes(3);
        expect(mockSyncCase).toHaveBeenCalledWith(A, CTX);
        expect(mockSyncCase).toHaveBeenCalledWith(B, CTX);
        expect(mockSyncCase).toHaveBeenCalledWith(C, CTX);
    });

    it('建立連線即回 needs_reauth：不逐件同步，全部已更新案件列入 calendarFailedIds，狀態不回滾', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B]));
        mockBuildContext.mockResolvedValue({ status: 'needs_reauth' });

        const result = await setCasesStatus([A, B], 'Closed');

        expect(mockSyncCase).not.toHaveBeenCalled();
        expect(result.ok).toBe(true);
        expect(result.updatedIds).toEqual([A, B]);
        expect(result.calendarFailedIds).toEqual([A, B]);
    });

    it('建立連線拋錯：全部列入 calendarFailedIds，狀態不回滾', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A]));
        mockBuildContext.mockRejectedValue(new Error('token store down'));

        const result = await setCasesStatus([A], 'Closed');

        expect(result.ok).toBe(true);
        expect(result.calendarFailedIds).toEqual([A]);
    });

    it('同步途中回 needs_reauth：停止後續同步，該件與其餘案件列入 calendarFailedIds', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B]));
        mockSyncCase.mockImplementation(async (id: string) => (id === A ? { status: 'needs_reauth' } : { status: 'ok' }));

        const result = await setCasesStatus([A, B], 'Closed');

        expect(mockSyncCase).not.toHaveBeenCalledWith(B, CTX);
        expect(result.ok).toBe(true);
        expect(result.updatedIds).toEqual([A, B]);
        expect(result.calendarFailedIds).toEqual([A, B]);
    });

    it('syncCase 回 error：只該件列入 calendarFailedIds，其餘照常同步', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B]));
        mockSyncCase.mockImplementation(async (id: string) => (id === A ? { status: 'error', error: 'x' } : { status: 'ok' }));

        const result = await setCasesStatus([A, B], 'Closed');

        expect(mockSyncCase).toHaveBeenCalledWith(B, CTX);
        expect(result.calendarFailedIds).toEqual([A]);
    });

    it('syncCase 拋錯：不中斷其餘案件，列入 calendarFailedIds', async () => {
        mockFrom.mockReturnValue(makeUpdateBuilder([A, B]));
        mockSyncCase.mockImplementation(async (id: string) => {
            if (id === A) throw new Error('google down');
            return { status: 'ok' };
        });

        const result = await setCasesStatus([A, B], 'Closed');

        expect(mockSyncCase).toHaveBeenCalledWith(B, CTX);
        expect(result.calendarFailedIds).toEqual([A]);
        expect(result.updatedIds).toEqual([A, B]);
    });
});
