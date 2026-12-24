// Serves the built reef from static assets; the GLB models come from R2 (they are too big for Worker assets).
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }
    if (url.pathname.startsWith('/model/')) {
      const key = decodeURIComponent(url.pathname.slice('/model/'.length));
      if (!key || key.includes('..')) return new Response('Not found', { status: 404 });
      const object = await env.MODELS.get(key);
      if (!object) return new Response('Not found', { status: 404 });
      const headers = new Headers();
      object.writeHttpMetadata(headers);
      headers.set('etag', object.httpEtag);
      headers.set('cache-control', 'public, max-age=31536000, immutable');
      headers.set('access-control-allow-origin', '*');
      return new Response(request.method === 'HEAD' ? null : object.body, { headers });
    }
    return new Response('Not found', { status: 404 });
  },
};
