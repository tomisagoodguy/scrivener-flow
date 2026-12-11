/**
 * Tests for etfPageData.getHoldings() date-fallback propagation.
 *
 * TDD: written BEFORE implementation. The page-level `getHoldings()` (used by
 * `src/app/investment/[etf]/page.tsx`) has its own inline candidate-date scan +
 * 0.5 price-coverage threshold logic, duplicated from `holdingsUtils.ts`. This
 * change replaces that duplication with the shared `selectDateWithFallback`
 * helper and propagates `isFallback` onto the return value and `meta`, so the
 * ETF holdings page can render the fallback notice (etf-holdings-date-fallback-flag).
 */

jest.mock('server-only', () => ({}), { virtual: true });
jest.mock('next/cache', () => ({
    unstable_cache: jest.fn((fn: () => unknown) => fn),
}));

function makeChainBuilder(data: unknown[] | null, error: { message: string } | null = null) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const builder: any = {};
    ['select', 'eq', 'in', 'order', 'limit', 'gte', 'lte'].forEach((m) => {
        builder[m] = jest.fn(() => builder);
    });
    builder.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve({ data, error }).then(onFulfilled, onRejected);
    return builder;
}

function makeServiceClient(opts: {
    dateCandidates: { data_date: string; updated_at: string }[];
    holdingsByDate: Record<string, { stock_code: string; price: number | null }[]>;
    priceRows?: { stock_code: string; data_date: string; margin_pct_rank: string | null }[];
    priceError?: { message: string };
}) {
    return {
        from: (table: string) => {
            if (table === 'etf_holdings_snapshot') {
                return {
                    select: (cols: string) => {
                        if (cols === 'data_date, updated_at') {
                            return {
                                eq: () => ({
                                    order: () => ({
                                        order: () => ({
                                            limit: async () => ({ data: opts.dateCandidates }),
                                        }),
                                    }),
                                }),
                            };
                        }
                        return {
                            eq: () => ({
                                eq: (_col: string, date: string) => ({
                                    order: async () => ({ data: opts.holdingsByDate[date] ?? [] }),
                                }),
                            }),
                        };
                    },
                };
            }
            if (table === 'stock_prices_daily') {
                return makeChainBuilder(opts.priceError ? null : opts.priceRows ?? [], opts.priceError ?? null);
            }
            return makeChainBuilder([]);
        },
    };
}

const mockPublicClient = { from: () => makeChainBuilder([]) };

jest.mock('@/lib/supabase/service', () => ({
    getServiceClient: jest.fn(),
    getPublicClient: jest.fn(() => mockPublicClient),
    getAnonReadClient: jest.fn(),
}));
jest.mock('@/lib/supabase/server', () => ({ createClient: jest.fn() }));
jest.mock('@/lib/investment/weightHistoryData', () => ({ fetchWeightHistory: jest.fn() }));

import { unstable_cache } from 'next/cache';
import { getServiceClient, getAnonReadClient } from '@/lib/supabase/service';
import { createClient } from '@/lib/supabase/server';
import { fetchWeightHistory } from '@/lib/investment/weightHistoryData';
import { getEtfDrilldownPageData, getHoldings, getRankingHistory } from '@/lib/investment/etfPageData';

describe('getRankingHistory (etfPageData)', () => {
    beforeEach(() => jest.clearAllMocks());

    it('reads the full history via fetchWeightHistory with the public client and normalizes nulls', async () => {
        (fetchWeightHistory as jest.Mock).mockResolvedValue([
            { data_date: '2026-11-12', stock_code: '2330', stock_name: null, weight: null, rank: 1 },
            { data_date: '2026-11-13', stock_code: '2330', stock_name: '台積電', weight: 9.5, rank: 1 },
        ]);
        const rows = await getRankingHistory('00981A');
        expect(fetchWeightHistory).toHaveBeenCalledWith(
            mockPublicClient,
            { etfCodes: ['00981A'] },
            'data_date, stock_code, stock_name, weight, rank',
        );
        expect(rows).toEqual([
            { data_date: '2026-11-12', stock_code: '2330', stock_name: '', weight: 0, rank: 1 },
            { data_date: '2026-11-13', stock_code: '2330', stock_name: '台積電', weight: 9.5, rank: 1 },
        ]);
        // unstable_cache 內不可讀 cookies，所以不用 server client
        expect(createClient).not.toHaveBeenCalled();
    });

    it('reads through a one-hour cache keyed by the ETF code', async () => {
        (fetchWeightHistory as jest.Mock).mockResolvedValue([]);
        await getRankingHistory('00981A');
        expect(unstable_cache).toHaveBeenCalledWith(
            expect.any(Function),
            ['ranking-history-v1', '00981A'],
            { revalidate: 3600 },
        );
    });

    it('throws instead of returning an empty array when the read fails', async () => {
        (fetchWeightHistory as jest.Mock).mockRejectedValue(new Error('etf_weight_history: timeout'));
        await expect(getRankingHistory('00981A')).rejects.toThrow('etf_weight_history: timeout');
    });
});

describe('getHoldings (etfPageData) — isFallback propagation', () => {
    beforeEach(() => jest.clearAllMocks());

    it('returns isFallback: false and meta.isFallback: false when the latest date has sufficient price coverage', async () => {
        (getServiceClient as jest.Mock).mockReturnValue(
            makeServiceClient({
                dateCandidates: [
                    { data_date: '2026-07-10', updated_at: '2026-07-10T01:00:00Z' },
                    { data_date: '2026-07-09', updated_at: '2026-07-09T01:00:00Z' },
                ],
                holdingsByDate: {
                    '2026-07-10': [{ stock_code: 'A', price: 10 }, { stock_code: 'B', price: 20 }],
                },
            })
        );

        const result = await getHoldings('00981A');

        expect(result.dataDate).toBe('2026-07-10');
        expect(result.isFallback).toBe(false);
        expect(result.meta?.isFallback).toBe(false);
    });

    it('returns isFallback: true and meta.isFallback: true when it falls back to a prior date', async () => {
        (getServiceClient as jest.Mock).mockReturnValue(
            makeServiceClient({
                dateCandidates: [
                    { data_date: '2026-07-10', updated_at: '2026-07-10T01:00:00Z' },
                    { data_date: '2026-07-09', updated_at: '2026-07-09T01:00:00Z' },
                ],
                holdingsByDate: {
                    '2026-07-10': [{ stock_code: 'A', price: null }, { stock_code: 'B', price: null }],
                    '2026-07-09': [{ stock_code: 'A', price: 10 }, { stock_code: 'B', price: 20 }],
                },
            })
        );

        const result = await getHoldings('00981A');

        expect(result.dataDate).toBe('2026-07-09');
        expect(result.isFallback).toBe(true);
        expect(result.meta?.isFallback).toBe(true);
    });

    it('returns isFallback: false and meta: null when there are no candidate dates', async () => {
        (getServiceClient as jest.Mock).mockReturnValue(
            makeServiceClient({ dateCandidates: [], holdingsByDate: {} })
        );

        const result = await getHoldings('00981A');

        expect(result.dataDate).toBeNull();
        expect(result.isFallback).toBe(false);
        expect(result.meta).toBeNull();
    });
});

describe('getHoldings (etfPageData) — margin_pct_rank', () => {
    const base = {
        dateCandidates: [{ data_date: '2026-10-30', updated_at: '2026-10-30T01:00:00Z' }],
        holdingsByDate: {
            '2026-10-30': [{ stock_code: '2330', price: 1000 }, { stock_code: '1101', price: 40 }],
        },
    };

    beforeEach(() => jest.clearAllMocks());

    it('attaches the latest stock_prices_daily percentile to every holding', async () => {
        (getServiceClient as jest.Mock).mockReturnValue(
            makeServiceClient({
                ...base,
                priceRows: [
                    { stock_code: '2330', data_date: '2026-10-30', margin_pct_rank: '91.2' },
                    { stock_code: '2330', data_date: '2026-10-29', margin_pct_rank: '40.0' },
                ],
            })
        );

        const { holdings } = await getHoldings('00981A');
        const byCode = Object.fromEntries(holdings.map(h => [h.stock_code, h.margin_pct_rank]));
        expect(byCode).toEqual({ '2330': 91.2, '1101': null });
    });

    it('still returns holdings with null percentile when the percentile query fails', async () => {
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        (getServiceClient as jest.Mock).mockReturnValue(
            makeServiceClient({ ...base, priceError: { message: 'boom' } })
        );

        const { holdings } = await getHoldings('00981A');
        expect(holdings.map(h => h.stock_code)).toEqual(['2330', '1101']);
        expect(holdings.every(h => h.margin_pct_rank === null)).toBe(true);
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
    });
});

describe('getEtfDrilldownPageData — positions across active and exited rows', () => {
    type Row = Record<string, unknown>;

    /** 依記錄的 eq/lte/gte/lt 條件篩選、依 order 排序、limit 截斷的假查詢。 */
    function makeFilteringBuilder(rows: Row[]) {
        const filters: ((r: Row) => boolean)[] = [];
        let orderCol: string | null = null;
        let ascending = true;
        let limitN = Infinity;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const b: any = {};
        b.select = () => b;
        b.eq = (c: string, v: unknown) => { filters.push(r => r[c] === v); return b; };
        b.lte = (c: string, v: string) => { filters.push(r => String(r[c]) <= v); return b; };
        b.gte = (c: string, v: string) => { filters.push(r => String(r[c]) >= v); return b; };
        b.lt = (c: string, v: string) => { filters.push(r => String(r[c]) < v); return b; };
        b.in = () => b;
        b.not = () => b;
        b.order = (c: string, o?: { ascending?: boolean }) => { orderCol = c; ascending = o?.ascending ?? true; return b; };
        b.limit = (n: number) => { limitN = n; return b; };
        b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
            let out = rows.filter(r => filters.every(f => f(r)));
            if (orderCol) {
                const col = orderCol;
                out = [...out].sort((x, y) => (String(x[col]) < String(y[col]) ? -1 : 1) * (ascending ? 1 : -1));
            }
            return Promise.resolve({ data: out.slice(0, limitN), error: null }).then(ok, bad);
        };
        return b;
    }

    function pos(stock_code: string, data_date: string, is_active: boolean): Row {
        return {
            etf_code: '00981A', stock_code, data_date, is_active,
            cost_basis: 1, mv_now: 0, pnl: 0, pnl_pct: 5, delta_days: 10, first_entry_date: '2026-01-02',
            entry_price: 100, curr_price: 110, curr_shares: is_active ? 1000 : 0,
            exit_date: is_active ? null : data_date, realized_pnl_pct: is_active ? null : 5,
        };
    }

    async function load(rows: Row[], dataDate = '2026-11-27') {
        // 公開資料走不讀 cookies 的 anon client，頁面才能被 ISR 快取
        (getAnonReadClient as jest.Mock).mockReturnValue({
            from: (table: string) => makeFilteringBuilder(table === 'etf_position_summary' ? rows : []),
        });
        const { latestPositions } = await getEtfDrilldownPageData('00981A', dataDate);
        expect(createClient).not.toHaveBeenCalled();
        return latestPositions;
    }

    it('still lists an exit row written 30 days before dataDate', async () => {
        // 實際規模：約 50 檔持有中每日一列，單一 500 列查詢只涵蓋約 10 天
        const active: Row[] = [];
        for (let day = 13; day <= 27; day++) {
            for (let s = 0; s < 50; s++) active.push(pos(`A${s}`, `2026-11-${day}`, true));
        }
        const result = await load([...active, pos('2454', '2026-10-28', false)]);
        const exited = result.find(p => p.stock_code === '2454');
        expect(exited).toMatchObject({ is_active: false, exit_date: '2026-10-28' });
        expect(result).toHaveLength(51);
    });

    it('keeps only the newer row per stock (re-entered after exit)', async () => {
        const result = await load([pos('2330', '2026-10-01', false), pos('2330', '2026-11-27', true)]);
        expect(result).toHaveLength(1);
        expect(result[0]).toMatchObject({ stock_code: '2330', data_date: '2026-11-27', is_active: true });
    });

    it('excludes an exit row older than 365 days', async () => {
        const result = await load([pos('2330', '2026-11-27', true), pos('1101', '2025-11-26', false)]);
        expect(result.map(p => p.stock_code)).toEqual(['2330']);
    });
});
