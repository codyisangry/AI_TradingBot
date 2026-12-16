// The Cloudflare mirror (worker.js): forwards everything to the Vercel dashboard and keeps the browser on its own address.
import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JavaScript module, pasted as-is into the Cloudflare dashboard
import worker from './worker.js';

const calls: { url: string; init: RequestInit }[] = [];
afterEach(() => {
  calls.length = 0;
  vi.unstubAllGlobals();
});
function stub(res: () => Response) {
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return res();
  });
}
const MIRROR = 'https://aurum.someone.workers.dev';

describe('Cloudflare mirror worker', () => {
  it('serves pages from the Vercel dashboard', async () => {
    stub(() => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const r = await worker.fetch(new Request(`${MIRROR}/market/EURUSD?x=1`), {});
    expect(calls[0].url).toBe('https://aurum-ai-dun-pi.vercel.app/market/EURUSD?x=1');
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('<!doctype html>');
  });

  it('forwards sign-in with body, cookie and CSRF header, and passes the session cookie back', async () => {
    const up = new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    up.headers.append('set-cookie', 'aurum_session=abc; HttpOnly; Path=/; SameSite=lax; Secure');
    stub(() => up);
    const r = await worker.fetch(new Request(`${MIRROR}/api/v1/auth/login`, {
      method: 'POST', body: '{"username":"a"}',
      headers: { cookie: 'c=1', 'x-csrf-token': 't', origin: MIRROR, 'content-type': 'application/json' },
    }), {});
    expect(calls[0].url).toBe('https://aurum-ai-dun-pi.vercel.app/api/v1/auth/login');
    const h = calls[0].init.headers as Headers;
    expect(h.get('cookie')).toBe('c=1');
    expect(h.get('x-csrf-token')).toBe('t');
    expect(h.get('origin')).toBe('https://aurum-ai-dun-pi.vercel.app');
    expect(new TextDecoder().decode(calls[0].init.body as ArrayBuffer)).toBe('{"username":"a"}');
    expect(r.headers.get('set-cookie')).toContain('aurum_session=abc');
    expect(r.headers.get('set-cookie')).not.toMatch(/domain=/i);
  });

  it('keeps redirects on the mirror address', async () => {
    stub(() => new Response(null, { status: 307, headers: { location: 'https://aurum-ai-dun-pi.vercel.app/login' } }));
    const r = await worker.fetch(new Request(`${MIRROR}/dashboard`), {});
    expect(r.headers.get('location')).toBe(`${MIRROR}/login`);
  });

  it('uses the UPSTREAM variable when set', async () => {
    stub(() => new Response('ok'));
    await worker.fetch(new Request(`${MIRROR}/api/v1/health`), { UPSTREAM: 'https://other.example.com' });
    expect(calls[0].url).toBe('https://other.example.com/api/v1/health');
  });

  it('says so when Vercel cannot be reached', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    const r = await worker.fetch(new Request(`${MIRROR}/`), {});
    expect(r.status).toBe(502);
    expect((await r.json()).error.code).toBe('MIRROR_UPSTREAM_UNREACHABLE');
  });
});
