// jsdom 環境沒有 Web Request/Response，mock NextResponse 只記錄 middleware 的決定
jest.mock('next/server', () => ({
    NextResponse: {
        next: jest.fn(() => ({ kind: 'next', cookies: { set: jest.fn() } })),
        redirect: jest.fn((url: URL) => ({ kind: 'redirect', url: url.toString() })),
        json: jest.fn((body: unknown, init?: { status?: number }) => ({ kind: 'json', status: init?.status ?? 200, body })),
    },
}));

const mockGetUser = jest.fn();
jest.mock('@supabase/ssr', () => ({
    createServerClient: jest.fn(() => ({ auth: { getUser: mockGetUser } })),
}));

import type { NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import proxy from '@/middleware';

const AUTH_COOKIE = 'sb-abcdefgh-auth-token';

const META_AI_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36 (compatible; meta-externalagent/1.1)';

function makeRequest(pathname: string, cookieNames: string[] = [], userAgent?: string): NextRequest {
    const url = `https://example.com${pathname}`;
    const headers = new Headers();
    if (userAgent) headers.set('user-agent', userAgent);
    return {
        url,
        nextUrl: new URL(url),
        headers,
        cookies: {
            getAll: () => cookieNames.map((name) => ({ name, value: 'v' })),
            set: jest.fn(),
        },
    } as unknown as NextRequest;
}

interface Result { kind: string; url?: string; status?: number }

describe('middleware（Vercel CPU：只在需要時才建 Supabase client）', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockGetUser.mockResolvedValue({ data: { user: { id: 'u1' } } });
    });

    it.each(['/api/line/webhook', '/api/cron/dispatch/etf-daily', '/api/weather', '/auth/callback', '/robots.txt'])(
        '%s 一律放行，不建 client',
        async (path) => {
            const res = (await proxy(makeRequest(path, [AUTH_COOKIE]))) as unknown as Result;
            expect(res.kind).toBe('next');
            expect(createServerClient).not.toHaveBeenCalled();
        },
    );

    it('未登入訪客（含爬蟲）看投資頁：放行且不呼叫 getUser', async () => {
        const res = (await proxy(makeRequest('/investment/00981A'))) as unknown as Result;
        expect(res.kind).toBe('next');
        expect(createServerClient).not.toHaveBeenCalled();
    });

    it('已登入者看投資頁：照常刷新 session 後放行', async () => {
        const res = (await proxy(makeRequest('/investment/watch-list', [`${AUTH_COOKIE}.0`]))) as unknown as Result;
        expect(res.kind).toBe('next');
        expect(mockGetUser).toHaveBeenCalledTimes(1);
    });

    it('沒有 auth cookie 進受保護頁：直接導向登入，不打 Auth API', async () => {
        const res = (await proxy(makeRequest('/cases'))) as unknown as Result;
        expect(res).toEqual({ kind: 'redirect', url: 'https://example.com/login' });
        expect(createServerClient).not.toHaveBeenCalled();
    });

    it('沒有 auth cookie 打受保護 API：回 401 JSON', async () => {
        const res = (await proxy(makeRequest('/api/cases/secure'))) as unknown as Result;
        expect(res).toMatchObject({ kind: 'json', status: 401 });
    });

    it('有 cookie 但 session 失效：視為未登入並導向登入', async () => {
        mockGetUser.mockResolvedValue({ data: { user: null } });
        const res = (await proxy(makeRequest('/cases', [AUTH_COOKIE]))) as unknown as Result;
        expect(res.kind).toBe('redirect');
        expect(mockGetUser).toHaveBeenCalledTimes(1);
    });

    it('已登入者進受保護頁：放行', async () => {
        const res = (await proxy(makeRequest('/cases', [AUTH_COOKIE]))) as unknown as Result;
        expect(res.kind).toBe('next');
    });

    it('已登入者開登入頁：導回首頁', async () => {
        const res = (await proxy(makeRequest('/login', [AUTH_COOKIE]))) as unknown as Result;
        expect(res).toEqual({ kind: 'redirect', url: 'https://example.com/' });
    });

    it('未登入開登入頁：放行', async () => {
        const res = (await proxy(makeRequest('/login'))) as unknown as Result;
        expect(res.kind).toBe('next');
    });

    it.each(['/investment/stock/2330', '/api/investment/holdings', '/api/investment/prices?code=2330'])(
        'AI 爬蟲打 %s：回 403，不建 client',
        async (path) => {
            const res = (await proxy(makeRequest(path, [], META_AI_UA))) as unknown as Result;
            expect(res).toMatchObject({ kind: 'json', status: 403 });
            expect(createServerClient).not.toHaveBeenCalled();
        },
    );

    it('LINE Webhook 的 UA 含 Bot 也照常放行', async () => {
        const res = (await proxy(makeRequest('/api/line/webhook', [], 'LineBotWebhook/2.0'))) as unknown as Result;
        expect(res.kind).toBe('next');
    });
});
