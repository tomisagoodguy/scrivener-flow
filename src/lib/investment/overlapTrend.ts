import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/fetchAllRows';

/**
 * 每個查詢視窗的日曆天數。
 *
 * 舊做法用 offset 分頁一次掃完 90 天（約 2.4 萬列），越後面的頁越慢，
 * 最深一頁實測約 0.85 秒，DB 忙時會超過 anon 的 3 秒 statement_timeout，
 * 讓 build 時預渲染 /investment/history 失敗。改成每 7 天一個視窗
 * （約 2 千列、最多 2 頁），每頁實測約 3 毫秒。
 */
export const OVERLAP_WINDOW_DAYS = 7;

export interface OverlapRow {
    data_date: string;
    etf_count: number;
}

export interface OverlapTrendPoint {
    date: string;
    total: number;
    shared2: number;
    shared3: number;
    shared5: number;
    shared7: number;
    pct2: number;
    pct3: number;
    pct5: number;
    pct7: number;
}

function addDays(isoDate: string, days: number): string {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

/**
 * 把 [fromDate, toDateExclusive) 切成連續、不重疊的日期視窗。
 *
 * @param fromDate YYYY-MM-DD，含當日
 * @param toDateExclusive YYYY-MM-DD，不含當日
 * @param stepDays 每個視窗天數（至少 1）
 */
export function dateWindows(
    fromDate: string,
    toDateExclusive: string,
    stepDays: number = OVERLAP_WINDOW_DAYS,
): Array<{ from: string; to: string }> {
    const step = Math.max(1, Math.floor(stepDays));
    const windows: Array<{ from: string; to: string }> = [];
    for (let start = fromDate; start < toDateExclusive; start = addDays(start, step)) {
        const end = addDays(start, step);
        windows.push({ from: start, to: end < toDateExclusive ? end : toDateExclusive });
    }
    return windows;
}

/**
 * 依日期視窗依序讀完 `etf_stock_overlap` 從 fromDate 起的 data_date、etf_count。
 * 最後一個視窗不設上限，避免 UTC 與台北日期差一天時漏掉最新一日。
 * 每個視窗內仍以 (data_date, stock_code) 穩定排序分頁；任一頁失敗即拋錯。
 */
export async function fetchOverlapRows(
    supabase: SupabaseClient,
    fromDate: string,
    today: string = new Date().toISOString().slice(0, 10),
): Promise<OverlapRow[]> {
    const rows: OverlapRow[] = [];
    const windows = dateWindows(fromDate, addDays(today, 1));
    for (const [i, { from, to }] of windows.entries()) {
        const isLast = i === windows.length - 1;
        const chunk = await fetchAllRows<OverlapRow>('etf_stock_overlap', (start, end) => {
            let query = supabase
                .from('etf_stock_overlap')
                .select('data_date, etf_count')
                .gte('data_date', from);
            if (!isLast) query = query.lt('data_date', to);
            return query
                .order('data_date', { ascending: true })
                .order('stock_code', { ascending: true })
                .range(start, end);
        });
        rows.push(...chunk);
    }
    return rows;
}

function pct(part: number, total: number): number {
    return total > 0 ? Number(((part / total) * 100).toFixed(1)) : 0;
}

/** 依日期聚合共識比例（持有 ETF 家數 ≥2、≥3、≥5、≥7 的檔數與占比），依日期升冪。 */
export function aggregateOverlapTrend(rows: OverlapRow[]): OverlapTrendPoint[] {
    const byDate = new Map<string, { total: number; shared2: number; shared3: number; shared5: number; shared7: number }>();
    for (const row of rows) {
        const entry = byDate.get(row.data_date) ?? { total: 0, shared2: 0, shared3: 0, shared5: 0, shared7: 0 };
        entry.total++;
        if (row.etf_count >= 2) entry.shared2++;
        if (row.etf_count >= 3) entry.shared3++;
        if (row.etf_count >= 5) entry.shared5++;
        if (row.etf_count >= 7) entry.shared7++;
        byDate.set(row.data_date, entry);
    }
    return Array.from(byDate.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, v]) => ({
            date,
            ...v,
            pct2: pct(v.shared2, v.total),
            pct3: pct(v.shared3, v.total),
            pct5: pct(v.shared5, v.total),
            pct7: pct(v.shared7, v.total),
        }));
}
