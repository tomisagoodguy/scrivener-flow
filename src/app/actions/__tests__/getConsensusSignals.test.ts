/**
 * getConsensusSignals：快取包裝後的行為
 *  1. 正常資料：三方共識計數與排序
 *  2. 查詢出錯：回傳空結果，不丟錯（unstable_cache 不會存入丟錯的結果）
 */
const mockFrom = jest.fn();
jest.mock('@/lib/supabase/service', () => ({
    getAnonReadClient: () => ({ from: mockFrom }),
}));
jest.mock('next/cache', () => ({
    unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));

import { getConsensusSignals } from '../getConsensusSignals';

interface Res {
    data: unknown;
    error: { message: string } | null;
}

function builder(res: Res) {
    const b: Record<string, unknown> = {};
    ['select', 'eq', 'in', 'order', 'limit'].forEach((m) => {
        b[m] = jest.fn(() => b);
    });
    b.maybeSingle = jest.fn(() => Promise.resolve(res));
    b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(res).then(onF, onR);
    return b;
}

describe('getConsensusSignals', () => {
    beforeEach(() => mockFrom.mockReset());

    it('合併 ETF 加碼、投信分數、量化策略並依共識數排序', async () => {
        let strategyCall = 0;
        mockFrom.mockImplementation((table: string) => {
            if (table === 'strategy_signals') {
                strategyCall += 1;
                if (strategyCall === 1) return builder({ data: { date: '2026-12-24' }, error: null });
                if (strategyCall === 2)
                    return builder({
                        data: [
                            { stock_id: '2330', score: 80, conditions: { consec_days: 3 } },
                            { stock_id: '2317', score: 50, conditions: null },
                        ],
                        error: null,
                    });
                return builder({ data: [{ stock_id: '2330', strategy_id: 'super8888' }], error: null });
            }
            if (table === 'etf_diff_logs')
                return builder({ data: [{ stock_code: '2330', etf_code: '00981A' }], error: null });
            return builder({ data: [{ stock_code: '2330', name_short: '台積電' }], error: null });
        });

        const { signals, date } = await getConsensusSignals();
        expect(date).toBe('2026-12-24');
        expect(signals[0]).toMatchObject({
            stock_id: '2330',
            stock_name: '台積電',
            consensus_count: 3,
            fund_consec_days: 3,
            etf_etfs: ['00981A'],
            strategy_hits: ['super8888'],
        });
        expect(signals.find((s) => s.stock_id === '2317')?.consensus_count).toBe(0);
    });

    it('沒有最新訊號日時回傳空結果', async () => {
        mockFrom.mockImplementation(() => builder({ data: null, error: null }));
        await expect(getConsensusSignals()).resolves.toEqual({ signals: [], date: null });
    });

    it('查詢出錯時回傳空結果，不丟錯', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        let call = 0;
        mockFrom.mockImplementation(() => {
            call += 1;
            if (call === 1) return builder({ data: { date: '2026-12-24' }, error: null });
            return builder({ data: null, error: { message: 'statement timeout' } });
        });
        await expect(getConsensusSignals()).resolves.toEqual({ signals: [], date: null });
    });
});
