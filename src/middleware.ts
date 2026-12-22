import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { isCrawlerUserAgent } from '@/lib/crawlers';

/** 完全不需要 session 的路徑：直接放行，不建 Supabase client、不打 Auth API */
function isAlwaysPublicPath(pathname: string): boolean {
    return (
        pathname.startsWith('/_next') ||
        pathname.startsWith('/api/auth') ||
        pathname.startsWith('/api/weather') || // 天氣 API
        pathname.startsWith('/api/line') || // LINE Webhook — 無 session，需公開
        pathname.startsWith('/api/cron') || // Vercel Cron — 由 route 自行驗 CRON_SECRET
        pathname.startsWith('/auth') ||
        pathname.startsWith('/static') ||
        pathname === '/favicon.ico' ||
        pathname === '/robots.txt'
    );
}

/** 投資監控頁公開開放（DB 層已開放 RLS 公開讀取） */
function isInvestmentPublicPath(pathname: string): boolean {
    return pathname.startsWith('/investment') || pathname.startsWith('/api/investment');
}

/** 是否帶有 Supabase auth cookie（sb-<ref>-auth-token，含分段 .0/.1） */
function hasSupabaseAuthCookie(request: NextRequest): boolean {
    return request.cookies.getAll().some(({ name }) => name.startsWith('sb-') && name.includes('-auth-token'));
}

export default async function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    // 公開路徑先判斷，避免每個請求都跑 getUser()（Vercel Fluid Active CPU 用量）
    if (isAlwaysPublicPath(pathname)) {
        return NextResponse.next();
    }

    // 投資頁與其 API 擋爬蟲：robots.txt 擋不住會跑 JS 的 AI 爬蟲，直接回 403，不碰資料庫
    if (isInvestmentPublicPath(pathname) && isCrawlerUserAgent(request.headers.get('user-agent'))) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const hasAuthCookie = hasSupabaseAuthCookie(request);

    // 投資頁：未登入訪客（含爬蟲）沒有 session 可刷新，直接放行；
    // 已登入者照常刷新 session，watch-list 等讀 cookies 的頁面才不會拿到過期 token
    if (isInvestmentPublicPath(pathname) && !hasAuthCookie) {
        return NextResponse.next();
    }

    // 初始化 request headers
    const requestHeaders = new Headers(request.headers);

    const response = NextResponse.next({
        request: {
            headers: requestHeaders,
        },
    });

    // 沒有 auth cookie 就不可能有 user，省掉建 client 與 Auth API 呼叫
    let user = null;
    if (hasAuthCookie) {
        const supabase = createServerClient(
            process.env.NEXT_PUBLIC_SUPABASE_URL!,
            process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
            {
                cookies: {
                    getAll() {
                        return request.cookies.getAll();
                    },
                    setAll(cookiesToSet) {
                        cookiesToSet.forEach(({ name, value, options }) => {
                            request.cookies.set(name, value);
                            response.cookies.set(name, value, options);
                        });
                    },
                },
            }
        );

        // Refresh Session
        // 使用 try-catch 捕捉 getUser 可能發生的 AuthApiError (如 Refresh Token 失效)
        // 確保即使 Token 無效，程式也能繼續執行並正確將 user 設為 null
        try {
            const { data } = await supabase.auth.getUser();
            user = data.user;
        } catch (_e) {
            // 發生錯誤視為未登入
        }
    }

    // 已登入者的投資頁：session 已刷新，放行
    if (isInvestmentPublicPath(pathname)) {
        return response;
    }

    // Redirect Logic
    // If NO user and NOT on login page
    if (!user && !pathname.startsWith('/login')) {
        // 如果是 API 請求，回傳 401 JSON 而非轉址到 HTML 頁面
        if (pathname.startsWith('/api/')) {
            return NextResponse.json(
                { success: false, error: 'Unauthorized' },
                { status: 401 }
            );
        }

        const loginUrl = new URL('/login', request.url);
        return NextResponse.redirect(loginUrl);
    }

    // If HAS user and IS on login page -> Redirect to Home
    if (user && pathname.startsWith('/login')) {
        return NextResponse.redirect(new URL('/', request.url));
    }

    return response;
}

export const config = {
    matcher: [
        /*
         * Match all request paths except for the ones starting with:
         * - _next/static (static files)
         * - _next/image (image optimization files)
         * - favicon.ico (favicon file)
         * - robots.txt
         * - images/assets extensions
         */
        '/((?!_next/static|_next/image|favicon.ico|robots.txt|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
    ],
};
