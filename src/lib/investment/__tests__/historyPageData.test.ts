import {
    isStatementTimeout,
    loadHistoryPageData,
    mapWithConcurrency,
    retryOnStatementTimeout,
} from '../historyPageData';

const TIMEOUT = new Error('etf_holdings_snapshot: canceling statement due to statement timeout');
const noSleep = async () => {};

describe('isStatementTimeout', () => {
    it('matches the Postgres statement timeout message', () => {
        expect(isStatementTimeout(TIMEOUT)).toBe(true);
        expect(isStatementTimeout('canceling statement due to statement timeout')).toBe(true);
        expect(isStatementTimeout(new Error('permission denied for table x'))).toBe(false);
    });
});

describe('retryOnStatementTimeout', () => {
    it('retries timeouts and returns the first success', async () => {
        let calls = 0;
        const waits: number[] = [];
        const result = await retryOnStatementTimeout(
            async () => {
                calls++;
                if (calls < 3) throw TIMEOUT;
                return 'ok';
            },
            [10, 20],
            async ms => {
                waits.push(ms);
            },
        );
        expect(result).toBe('ok');
        expect(calls).toBe(3);
        expect(waits).toEqual([10, 20]);
    });

    it('throws the last timeout once retries run out', async () => {
        let calls = 0;
        await expect(
            retryOnStatementTimeout(
                async () => {
                    calls++;
                    throw TIMEOUT;
                },
                [10, 20],
                noSleep,
            ),
        ).rejects.toBe(TIMEOUT);
        expect(calls).toBe(3);
    });

    it('does not retry other errors', async () => {
        let calls = 0;
        const other = new Error('permission denied');
        await expect(
            retryOnStatementTimeout(
                async () => {
                    calls++;
                    throw other;
                },
                [10],
                noSleep,
            ),
        ).rejects.toBe(other);
        expect(calls).toBe(1);
    });
});

describe('mapWithConcurrency', () => {
    it('keeps input order and never exceeds the limit', async () => {
        let active = 0;
        let peak = 0;
        const result = await mapWithConcurrency([5, 1, 4, 2, 3, 0], 2, async n => {
            active++;
            peak = Math.max(peak, active);
            await new Promise(resolve => setTimeout(resolve, n));
            active--;
            return n * 10;
        });
        expect(result).toEqual([50, 10, 40, 20, 30, 0]);
        expect(peak).toBe(2);
    });

    it('handles an empty list', async () => {
        expect(await mapWithConcurrency([], 4, async n => n)).toEqual([]);
    });
});

describe('loadHistoryPageData', () => {
    const ok = {
        latestHoldings: async () => [{ stock_code: '2330' }],
        overlapTrend: async () => [{ date: '2026-12-24' }],
        totalDates: async () => 60,
    };
    const failing = { ...ok, latestHoldings: async (): Promise<{ stock_code: string }[]> => { throw TIMEOUT; } };

    it('returns loaded data when every query succeeds', async () => {
        const data = await loadHistoryPageData(ok, { isBuild: true });
        expect(data).toEqual({
            latestHoldings: [{ stock_code: '2330' }],
            overlapTrend: [{ date: '2026-12-24' }],
            totalDates: 60,
            unavailable: false,
        });
    });

    it('falls back to empty data during the build instead of failing it', async () => {
        const seen: unknown[] = [];
        const data = await loadHistoryPageData(failing, { isBuild: true, onFallback: e => seen.push(e) });
        expect(data).toEqual({ latestHoldings: [], overlapTrend: [], totalDates: 0, unavailable: true });
        expect(seen).toEqual([TIMEOUT]);
    });

    it('rethrows at runtime so ISR keeps serving the previous page', async () => {
        await expect(loadHistoryPageData(failing, { isBuild: false })).rejects.toBe(TIMEOUT);
    });
});
