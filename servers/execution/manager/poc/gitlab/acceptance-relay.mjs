import { existsSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const upstream = new URL(process.env.ACCEPTANCE_GITLAB_URL);
if (
  !['http:', 'https:'].includes(upstream.protocol) ||
  upstream.username ||
  upstream.password ||
  upstream.search ||
  upstream.hash
) {
  throw new Error('ACCEPTANCE_GITLAB_URL must be a GitLab base URL');
}
const client = upstream.protocol === 'https:' ? https : http;
const prefix = upstream.pathname.replace(/\/+$/, '');

http
  .createServer((request, response) => {
    if (request.url === '/health' && request.method === 'GET') {
      response.writeHead(204).end();
      return;
    }
    if (
      !request.url?.startsWith('/api/v4/projects/') ||
      !['GET', 'POST'].includes(request.method)
    ) {
      response.writeHead(404).end();
      return;
    }

    // Pipeline search is used only to release resources, never to observe an
    // execution, so blocking it holds an ended execution's release pending.
    if (
      existsSync('/tmp/block-pipeline-search') &&
      request.method === 'GET' &&
      /^\/api\/v4\/projects\/[^/]+\/pipelines(\?|$)/.test(request.url)
    ) {
      response.writeHead(503).end();
      return;
    }

    const headers = {};
    for (const name of ['private-token', 'content-type', 'content-length']) {
      if (request.headers[name] !== undefined)
        headers[name] = request.headers[name];
    }

    const target = client.request(
      upstream.origin,
      {
        path: prefix + request.url,
        method: request.method,
        headers,
        timeout: 15_000,
      },
      (result) => {
        const headers = { ...result.headers };
        delete headers.connection;
        delete headers['keep-alive'];
        delete headers['transfer-encoding'];
        response.writeHead(result.statusCode, headers);
        result.on('error', () => response.destroy());
        result.pipe(response);
      },
    );
    target.on('timeout', () => target.destroy());
    target.on('error', () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    response.on('close', () => target.destroy());
    request.pipe(target);
  })
  .listen(8080, '0.0.0.0');
