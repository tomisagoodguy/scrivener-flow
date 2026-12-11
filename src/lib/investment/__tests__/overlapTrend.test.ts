import { aggregateOverlapTrend, dateWindows, fetchOverlapRows } from '../overlapTrend';
import type { SupabaseClient } from '@supabase/supabase-js';

describe('dateWindows', () => {
    it('切成連續不重疊的視窗，最後一段截在結束日', () => {
        expect(dateWindows('2026-01-01', '2026-01-17', 7)).toEqual([
            { from: '2026-01-01', to: '2026-01-08' },
            { from: '2026-01-08', to: '2026-01-15' },
            { from: '2026-01-15', to: '2026-01-17' },
        ]);
    });

    it('跨月與跨年正確', () => {
        expect(dateWindows('2026-12-28', '2027-01-05', 7)).toEqual([
            { from: '2026-12-28', to: '2027-01-04' },
            { from: '2027-01-04', to: '2027-01-05' },
        ]);
    });

    it('起訖相同回傳空陣列，步長小於 1 視為 1', () => {
        expect(dateWindows('2026-01-01', '2026-01-01')).toEqual([]);
        expect(dateWindows('2026-01-01', '2026-01-03', 0)).toHaveLength(2);
    });
});

describe('aggregateOverlapTrend', () => {
    it('依日期聚合門檻檔數與占比，日期升冪', () => {
        const result = aggregateOverlapTrend([
            { data_date: '2026-01-02', etf_count: 1 },
            { data_date: '2026-01-01', etf_count: 7 },
            { data_date: '2026-01-01', etf_count: 2 },
            { data_date: '2026-01-01', etf_count: 1 },
            { data_date: '2026-01-01', etf_count: 5 },
        ]);
        expect(result.map(p => p.date)).toEqual(['2026-01-01', '2026-01-02']);
        expect(result[0]).toMatchObject({
            total: 4, shared2: 3, shared3: 2, shared5: 2, shared7: 1,
            pct2: 75, pct3: 50, pct5: 50, pct7: 25,
        });
        expect(result[1]).toMatchObject({ total: 1, shared2: 0, pct2: 0 });
    });

    it('空輸入回傳空陣列', () => {
        expect(aggregateOverlapTrend([])).toEqual([]);
    });
});

describe('fetchOverlapRows', () => {
    function makeClient(pages: Record<string, unknown[]>) {
        const calls: Array<{ gte?: string; lt?: string; range: [number, number] }> = [];
        const from = jest.fn(() => {
            const call: { gte?: string; lt?: string; range: [number, number] } = { range: [0, 0] };
            const builder = {
                select: () => builder,
                gte: (_c: string, v: string) => { call.gte = v; return builder; },
                lt: (_c: string, v: string) => { call.lt = v; return builder; },
                order: () => builder,
                range: (a: number, b: number) => {
                    call.range = [a, b];
                    calls.push(call);
                    const data = a === 0 ? (pages[call.gte ?? ''] ?? []) : [];
                    return Promise.resolve({ data, error: null });
                },
            };
            return builder;
        });
        return { client: { from } as unknown as SupabaseClient, calls };
    }

    it('每個視窗各查一次，最後一個視窗不設上限，結果依序合併', async () => {
        const { client, calls } = makeClient({
            '2026-01-01': [{ data_date: '2026-01-02', etf_count: 3 }],
            '2026-01-08': [{ data_date: '2026-01-09', etf_count: 1 }],
        });
        const rows = await fetchOverlapRows(client, '2026-01-01', '2026-01-10');
        expect(calls.map(c => [c.gte, c.lt])).toEqual([
            ['2026-01-01', '2026-01-08'],
            ['2026-01-08', undefined],
        ]);
        expect(rows).toEqual([
            { data_date: '2026-01-02', etf_count: 3 },
            { data_date: '2026-01-09', etf_count: 1 },
        ]);
    });

    it('任一頁失敗即拋錯', async () => {
        const client = {
            from: () => {
                const b = {
                    select: () => b, gte: () => b, lt: () => b, order: () => b,
                    range: () => Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } }),
                };
                return b;
            },
        } as unknown as SupabaseClient;
        await expect(fetchOverlapRows(client, '2026-01-01', '2026-01-03')).rejects.toThrow('etf_stock_overlap: canceling statement');
    });
});
