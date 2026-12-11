import type { MetadataRoute } from 'next';

/**
 * 擋掉搜尋引擎爬蟲：本站是登入後使用的案件管理系統，投資頁雖公開但不需被索引。
 * 爬蟲掃 /investment 的各種網址參數組合會讓快取一直 miss，吃掉 Vercel Fluid Active CPU 額度。
 */
export default function robots(): MetadataRoute.Robots {
    return {
        rules: [{ userAgent: '*', disallow: '/' }],
    };
}
