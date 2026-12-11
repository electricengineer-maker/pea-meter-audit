export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health' && request.method === 'GET') {
      console.log(JSON.stringify({ event: 'health_check', path: url.pathname }));
      return Response.json({
        ok: true,
        service: 'pea-meter-audit',
        runtime: 'cloudflare-workers',
        timestamp: new Date().toISOString(),
      });
    }

    if (url.pathname === '/api/network-info' && request.method === 'GET') {
      return Response.json({
        port: 443,
        localhostUrl: url.origin,
        lanUrls: [url.origin],
      });
    }

    if (url.pathname === '/api/sessions') {
      if (request.method === 'GET') {
        return Response.json({ sessions: [] });
      }
      if (request.method === 'POST') {
        return Response.json({
          ok: true,
          storage: 'localStorage',
          updatedAt: new Date().toISOString(),
        });
      }
    }

    return env.ASSETS.fetch(request);
  },
};
