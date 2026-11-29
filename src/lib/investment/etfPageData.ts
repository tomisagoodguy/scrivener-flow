import 'server-only';
import { unstable_cache } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { getServiceClient, getPublicClient } from '@/lib/supabase/service';
import type { Holding, DiffLog } from '@/types/investment';
import { getEtfMeta } from '@/lib/investment/etfRegistry';
import { attachTopicsToHoldings, filterHoldingsByTopic, type TopicChip } from '@/lib/investment/topicUtils';
import { selectDateWithFallback } from '@/lib/investment/holdingsUtils';
import { fetchMarginPctRanks } from '@/lib/investment/marginRisk';
import { fetchWeightHistory } from '@/lib/investment/weightHistoryData';
export { fetchQuantFilters } from '@/lib/investment/quantFilters';
export type { QuantFilter } from '@/lib/investment/quantFilters';

export interface EtfFreshnessMeta {
    dataDate: string;
    dataSource: 'official_api' | 'pocket';
    /** true 代表本次選用的 data_date 並非候選清單中最新一筆（已自動回退至前一可用交易日） */
    isFallback: boolean;
}

export interface RankingHistoryRow {
    data_date: string;
    stock_code: string;
    stock_name: string;
    weight: number;
    rank: number;
}

export interface EtfNewsRow {
    stock_code: string;
    pub_date: string;
    pub_time: string | null;
    title: string;
    source: string;
    url: string | null;
}

export type DiffLogWithMeta = DiffLog;

async function _getHoldings(etfCode: string, topic?: string | null): Promise<{
    holdings: Holding[];
    updatedAt: string | null;
    dataDate: string | null;
    isFallback: boolean;
    meta: EtfFreshnessMeta | null;
}> {
    const supabase = getServiceClient();

    const { data: dateCandidates } = await supabase
        .from('etf_holdings_snapshot')
        .select('data_date, updated_at')
        .eq('etf_code', etfCode)
        .order('data_date', { ascending: false })
        .order('updated_at', { ascending: false })
        .limit(2);

    if (!dateCandidates || dateCandidates.length === 0) {
        return { holdings: [], updatedAt: null, dataDate: null, isFallback: false, meta: null };
    }

    const fetchHoldingsForDate = async (date: string) => {
        const { data } = await supabase
            .from('etf_holdings_snapshot')
            .select('*')
            .eq('etf_code', etfCode)
            .eq('data_date', date)
            .order('weight', { ascending: false });
        return data || [];
    };

    const { dataDate: targetDate, isFallback, data } = await selectDateWithFallback(dateCandidates, fetchHoldingsForDate);
    const targetUpdatedAt = dateCandidates.find(c => c.data_date === targetDate)?.updated_at ?? dateCandidates[0].updated_at;

    const codes = (data || []).map(h => h.stock_code);
    const publicClient = getPublicClient();

    const marginPctRanksPromise = fetchMarginPctRanks(supabase, codes).catch((error: unknown) => {
        console.error('[getHoldings] margin_pct_rank lookup failed:', error instanceof Error ? error.message : error);
        return {} as Record<string, number | null>;
    });

    const [{ data: industryData }, { data: revData }, { data: topicAssignmentsRaw }, marginPctRanks] = await Promise.all([
        supabase.from('stock_basic_info').select('stock_code, industry').in('stock_code', codes),
        supabase.from('stock_revenue_monthly')
            .select('stock_code, data_date, revenue_yoy, revenue_mom')
            .in('stock_code', codes)
            .order('data_date', { ascending: false }),
        publicClient.from('stock_topic_assignments')
            .select('stock_code, topic_id, stock_topics(short_name, color)')
            .in('stock_code', codes),
        marginPctRanksPromise,
    ]);
    const topicAssignments = topicAssignmentsRaw as {
        stock_code: string;
        topic_id: string;
        stock_topics: { short_name: string; color: string } | { short_name: string; color: string }[] | null;
    }[] | null;

    const industryMap: Record<string, string> = {};
    industryData?.forEach(i => { industryMap[i.stock_code] = i.industry ?? '未知'; });

    const revMap: Record<string, { date: string; yoy: number; mom: number }> = {};
    revData?.forEach(r => {
        if (!revMap[r.stock_code]) {
            revMap[r.stock_code] = { date: r.data_date.substring(0, 7), yoy: r.revenue_yoy ?? 0, mom: r.revenue_mom ?? 0 };
        }
    });

    const missingPriceCodes = (data || []).filter(h => !h.price || h.price === 0).map(h => h.stock_code);
    const priceMap: Record<string, { price: number; change_percent: number; amount: number | null; margin_ratio: number | null }> = {};

    if (missingPriceCodes.length > 0) {
        const { data: latestPrices } = await supabase
            .from('stock_prices_daily')
            .select('stock_code, data_date, close, amount, margin_ratio')
            .in('stock_code', missingPriceCodes)
            .order('data_date', { ascending: false })
            .limit(2 * missingPriceCodes.length);

        const grouped: Record<string, typeof latestPrices> = {};
        for (const row of latestPrices ?? []) {
            if (!grouped[row.stock_code]) grouped[row.stock_code] = [];
            if (grouped[row.stock_code]!.length < 2) grouped[row.stock_code]!.push(row);
        }

        for (const [code, rows] of Object.entries(grouped)) {
            if (!rows || rows.length === 0) continue;
            const latest = rows[0];
            const prev = rows[1];
            const close = Number(latest.close ?? 0);
            const prevClose = prev ? Number(prev.close ?? 0) : 0;
            priceMap[code] = {
                price: close,
                change_percent: prevClose > 0 ? Number(((close / prevClose - 1) * 100).toFixed(2)) : 0,
                amount: latest.amount ? Number(latest.amount) : null,
                margin_ratio: latest.margin_ratio ? Number(latest.margin_ratio) : null,
            };
        }
    }

    // Build stock_code → TopicChip[] map from joined query
    const topicMap: Record<string, TopicChip[]> = {};
    for (const row of topicAssignments ?? []) {
        if (!topicMap[row.stock_code]) topicMap[row.stock_code] = [];
        const td = Array.isArray(row.stock_topics) ? row.stock_topics[0] : row.stock_topics;
        if (td) {
            topicMap[row.stock_code].push({
                topic_id: row.topic_id,
                short_name: (td as { short_name: string; color: string }).short_name,
                color: (td as { short_name: string; color: string }).color,
            });
        }
    }

    let holdings = (data || []).map(h => {
        const rev = revMap[h.stock_code];
        const pi = priceMap[h.stock_code];
        return {
            ...h,
            stock_id: h.stock_code,
            price: h.price ?? pi?.price ?? null,
            change_percent: h.change_percent ?? pi?.change_percent ?? null,
            amount: h.amount ?? pi?.amount ?? null,
            margin_ratio: h.margin_ratio ?? pi?.margin_ratio ?? null,
            margin_pct_rank: marginPctRanks[h.stock_code] ?? null,
            industry: industryMap[h.stock_code] || '未知',
            revenue_month: rev?.date || null,
            revenue_yoy: rev?.yoy ?? null,
            revenue_mom: rev?.mom ?? null,
        };
    }) as Holding[];

    holdings = attachTopicsToHoldings(holdings, topicMap);
    if (topic) holdings = filterHoldingsByTopic(holdings, topic, topicMap);

    const etfMeta = getEtfMeta(etfCode);
    const meta: EtfFreshnessMeta | null = targetDate
        ? {
              dataDate: targetDate,
              dataSource: etfMeta?.dataSource ?? 'pocket',
              isFallback,
          }
        : null;

    return { holdings, updatedAt: targetUpdatedAt, dataDate: targetDate, isFallback, meta };
}

export async function getHoldings(etfCode: string, topic?: string | null) {
    if (topic) {
        // Topic-filtered results are not cached (URL-param-specific)
        return _getHoldings(etfCode, topic);
    }
    const cached = unstable_cache(
        () => _getHoldings(etfCode),
        ['etf-holdings-v2', etfCode],
        { revalidate: 3600 },
    );
    return cached();
}

interface RankingHistoryDbRow {
    data_date: string;
    stock_code: string;
    stock_name: string | null;
    weight: number | null;
    rank: number;
}

async function _getRankingHistory(etfCode: string): Promise<RankingHistoryRow[]> {
    const rows = await fetchWeightHistory<RankingHistoryDbRow>(
        getPublicClient(),
        { etfCodes: [etfCode] },
        'data_date, stock_code, stock_name, weight, rank',
    );
    return rows.map(r => ({ ...r, stock_name: r.stock_name ?? '', weight: r.weight ?? 0 }));
}

/**
 * 單一 ETF 的完整排名歷史（分頁讀完），快取 1 小時。
 * 公開資料，用 public client（unstable_cache 內不可讀 cookies）；查詢失敗拋錯交給頁面錯誤邊界，不快取失敗。
 */
export async function getRankingHistory(etfCode: string): Promise<RankingHistoryRow[]> {
    return unstable_cache(() => _getRankingHistory(etfCode), ['ranking-history-v1', etfCode], {
        revalidate: 3600,
    })();
}

export async function getEtfNews(etfCode: string): Promise<EtfNewsRow[]> {
    const supabase = await createClient();
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 5);
    const { data } = await supabase
        .from('etf_news')
        .select('stock_code, pub_date, pub_time, title, source, url')
        .eq('etf_code', etfCode)
        .gte('pub_date', cutoff.toISOString().slice(0, 10))
        .order('pub_date', { ascending: false })
        .order('stock_code', { ascending: true });
    return (data ?? [])
        .filter(r => r.title && r.source)
        .map(r => ({ ...r, title: r.title!, source: r.source! })) as EtfNewsRow[];
}

async function _getDiffLogs(etfCode: string): Promise<DiffLogWithMeta[]> {
    const supabase = getServiceClient();

    const { data: logsData } = await supabase
        .from('etf_diff_logs')
        .select('id, etf_code, data_date, change_type, stock_code, stock_name, diff_shares, diff_weight, description, created_at, prev_shares, curr_shares, prev_weight, curr_weight, is_significant')
        .eq('etf_code', etfCode)
        .order('data_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(500);

    if (!logsData) return [];

    const uniqueDates = [...new Set(logsData.map(l => l.data_date))];
    const { data: snapshotData } = await supabase
        .from('etf_holdings_snapshot')
        .select('data_date, stock_code, weight')
        .in('data_date', uniqueDates)
        .eq('etf_code', etfCode);

    const dateRankMap: Record<string, Record<string, number>> = {};
    uniqueDates.forEach(date => {
        const dayHoldings = (snapshotData || [])
            .filter(s => s.data_date === date)
            .sort((a, b) => (b.weight || 0) - (a.weight || 0));
        dateRankMap[date] = {};
        dayHoldings.forEach((h, i) => { dateRankMap[date][h.stock_code] = i + 1; });
    });

    const { data: industryData } = await supabase
        .from('stock_basic_info')
        .select('stock_code, industry')
        .in('stock_code', logsData.map(l => l.stock_code));

    const industryMap: Record<string, string> = {};
    industryData?.forEach(i => { industryMap[i.stock_code] = i.industry ?? '未知'; });

    return logsData.map(l => ({
        ...l,
        stock_name: l.stock_name ?? '',
        diff_shares: l.diff_shares ?? 0,
        diff_weight: l.diff_weight ?? 0,
        description: l.description ?? '',
        industry: industryMap[l.stock_code] || undefined,
        rank: dateRankMap[l.data_date]?.[l.stock_code] || null,
    })) as DiffLogWithMeta[];
}

export async function getDiffLogs(etfCode: string): Promise<DiffLogWithMeta[]> {
    const cached = unstable_cache(
        () => _getDiffLogs(etfCode),
        ['etf-diff-logs', etfCode],
        { revalidate: 3600 },
    );
    return cached();
}

export interface PnlSeriesPoint {
    data_date: string; total_pnl: number; total_cost: number; total_pnl_pct: number; total_shares: number;
}

export interface PositionItem {
    stock_code: string; data_date: string; cost_basis: number; mv_now: number; pnl: number; pnl_pct: number;
    delta_days: number; first_entry_date: string | null; entry_price: number | null; curr_price: number | null;
    curr_shares: number; is_active: boolean | null; exit_date: string | null; realized_pnl_pct: number | null;
}

export interface TodayDiffItem {
    etf_code: string; data_date: string; stock_code: string; stock_name: string | null; change_type: string;
    diff_shares: number | null; curr_shares: number | null; prev_shares: number | null;
    prev_weight: number | null; curr_weight: number | null; diff_weight: number | null; is_significant: boolean | null;
}

export interface EtfDrilldownPageData {
    pnlSeries: PnlSeriesPoint[];
    latestPositions: PositionItem[];
    todayDiffs: TodayDiffItem[];
    prevDate: string | null;
    prevDiffsForChart: DiffLog[];
}

/** 已出清部位的回看天數，對應 ETF/pipeline/steps/position_summary_step.py 的 MAX_HISTORY_DAYS。 */
const EXITED_POSITION_WINDOW_DAYS = 365;

/** `YYYY-MM-DD` 加減天數（UTC，避免時區造成差一天）。 */
function shiftIsoDate(isoDate: string, days: number): string {
    const d = new Date(`${isoDate}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
}

export async function getEtfDrilldownPageData(etfCode: string, dataDate: string | null): Promise<EtfDrilldownPageData> {
    const supabase = await createClient();
    const positionCols = 'stock_code, data_date, cost_basis, mv_now, pnl, pnl_pct, delta_days, first_entry_date, entry_price, curr_price, curr_shares, is_active, exit_date, realized_pnl_pct';
    // 出清列只在轉為出清那天寫一次，需另查近 365 天（對應 pipeline MAX_HISTORY_DAYS）
    const exitFloor = dataDate ? shiftIsoDate(dataDate, -EXITED_POSITION_WINDOW_DAYS) : '';
    const [pnlResult, activeResult, exitedResult, todayDiffsResult, prevDateResult] = await Promise.all([
        supabase.from('etf_pnl_series').select('data_date, total_mv, total_cost, total_pnl, total_pnl_pct, total_shares').eq('etf_code', etfCode).order('data_date', { ascending: true }).limit(365),
        supabase.from('etf_position_summary').select(positionCols).eq('etf_code', etfCode).eq('is_active', true).lte('data_date', dataDate ?? '').order('data_date', { ascending: false }).limit(500),
        supabase.from('etf_position_summary').select(positionCols).eq('etf_code', etfCode).eq('is_active', false).gte('data_date', exitFloor).lte('data_date', dataDate ?? '').order('data_date', { ascending: false }).limit(1000),
        supabase.from('etf_diff_logs').select('etf_code, data_date, stock_code, stock_name, change_type, diff_shares, curr_shares, prev_shares, prev_weight, curr_weight, diff_weight, is_significant').eq('etf_code', etfCode).eq('data_date', dataDate ?? '').order('diff_weight', { ascending: false }).limit(100),
        supabase.from('etf_diff_logs').select('data_date').eq('etf_code', etfCode).lt('data_date', dataDate ?? '').order('data_date', { ascending: false }).limit(1),
    ]);

    const merged = [...(activeResult.data ?? []), ...(exitedResult.data ?? [])]
        .sort((a, b) => (a.data_date < b.data_date ? 1 : a.data_date > b.data_date ? -1 : 0));
    const seen = new Set<string>();
    const latestPositions: PositionItem[] = merged
        .filter(p => !seen.has(p.stock_code) && !!seen.add(p.stock_code))
        .map(p => ({
            ...p,
            cost_basis: Number(p.cost_basis), mv_now: Number(p.mv_now), pnl: Number(p.pnl),
            pnl_pct: Number(p.pnl_pct), delta_days: p.delta_days ?? 0,
            entry_price: p.entry_price != null ? Number(p.entry_price) : null,
            curr_price: p.curr_price != null ? Number(p.curr_price) : null,
            curr_shares: Number(p.curr_shares),
            realized_pnl_pct: p.realized_pnl_pct != null ? Number(p.realized_pnl_pct) : null,
        }));

    const pnlSeries: PnlSeriesPoint[] = (pnlResult.data ?? []).map(r => ({
        data_date: r.data_date, total_pnl: Number(r.total_pnl), total_cost: Number(r.total_cost),
        total_pnl_pct: Number(r.total_pnl_pct), total_shares: Number(r.total_shares),
    }));

    const prevDate = prevDateResult.data?.[0]?.data_date ?? null;
    const prevDiffsRaw = prevDate
        ? (await supabase.from('etf_diff_logs').select('stock_code, stock_name, change_type, diff_shares').eq('etf_code', etfCode).eq('data_date', prevDate).in('change_type', ['BUY', 'IN']).not('diff_shares', 'is', null).limit(100)).data ?? []
        : [];
    const prevDiffsForChart: DiffLog[] = prevDiffsRaw.map(d => ({
        id: `${d.stock_code}-prev`, data_date: prevDate!, change_type: d.change_type as DiffLog['change_type'],
        stock_code: d.stock_code, stock_name: d.stock_name ?? '', diff_shares: d.diff_shares!, diff_weight: 0, description: '',
    }));

    return { pnlSeries, latestPositions, todayDiffs: (todayDiffsResult.data ?? []) as TodayDiffItem[], prevDate, prevDiffsForChart };
}
