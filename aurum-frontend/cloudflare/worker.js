/**
 * AURUM dashboard mirror on Cloudflare (Workers, free plan).
 *
 * Some internet providers block or drop traffic to Vercel's addresses (*.vercel.app), so the dashboard times out for
 * people on those networks. This Worker serves the same dashboard from a *.workers.dev address: the browser talks to
 * Cloudflare, and Cloudflare fetches every request (pages, scripts, and /api/v1/* through the dashboard's own proxy)
 * from Vercel server-to-server. Nothing is stored here and nothing is changed except the address the reply points at.
 *
 * Deploy: Cloudflare dashboard -> Workers & Pages -> Create -> Worker -> "Hello World" -> Deploy -> Edit code ->
 * replace everything with this file -> Deploy. Optional: Settings -> Variables -> UPSTREAM = another dashboard address.
 * See aurum-frontend/DEPLOY_VERCEL.md, "Site times out in some countries".
 */
const DEFAULT_UPSTREAM = 'https://aurum-ai-dun-pi.vercel.app';

// Hop-by-hop headers belong to one connection and must not be passed on; Cloudflare sets its own cf-* headers.
const DROP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'host', 'content-length', 'cf-connecting-ip', 'cf-ipcountry', 'cf-ray', 'cf-visitor',
  'x-real-ip']);

export default {
  async fetch(request, env) {
    const upstream = new URL((env && env.UPSTREAM) || DEFAULT_UPSTREAM);
    const incoming = new URL(request.url);
    const target = new URL(incoming.pathname + incoming.search, upstream);

    const headers = new Headers();
    request.headers.forEach((v, k) => {
      if (!DROP.has(k.toLowerCase())) headers.set(k, v);
    });
    // Same-origin checks upstream compare against the upstream host, so present the request as coming from it.
    if (headers.has('origin')) headers.set('origin', upstream.origin);
    if (headers.has('referer')) headers.set('referer', headers.get('referer').replace(incoming.origin, upstream.origin));

    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    let res;
    try {
      res = await fetch(target.toString(), {
        method: request.method,
        headers,
        body: hasBody ? await request.arrayBuffer() : undefined,
        redirect: 'manual',
      });
    } catch {
      return new Response(JSON.stringify({ error: { code: 'MIRROR_UPSTREAM_UNREACHABLE', message: 'The dashboard could not be reached from Cloudflare. Try again in a minute.' } }), {
        status: 502,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    }

    const out = new Headers(res.headers);
    // Keep redirects on this address instead of sending the browser to the blocked one.
    const loc = out.get('location');
    if (loc && loc.startsWith(upstream.origin)) out.set('location', incoming.origin + loc.slice(upstream.origin.length));
    // The sign-in cookie has no Domain attribute, so it already belongs to this address; nothing to rewrite.
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
  },
};
