import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const LISTEN_PORT = Number(process.env.PORT ?? 2376);
const UPSTREAM_HOST = process.env.UPSTREAM_HOST ?? 'docker-socket-proxy';
const UPSTREAM_PORT = Number(process.env.UPSTREAM_PORT ?? 2375);
const CERT_DIR = process.env.CERT_DIR ?? '/certs';
const BLOCK_DELETE_FLAG = '/tmp/block-delete';

const tlsOptions = {
  ca: readFileSync(`${CERT_DIR}/ca.crt`),
  cert: readFileSync(`${CERT_DIR}/server.crt`),
  key: readFileSync(`${CERT_DIR}/server.key`),
  requestCert: true,
  rejectUnauthorized: true,
};

const server = https.createServer(tlsOptions, (req, res) => {
  if (req.method === 'DELETE' && existsSync(BLOCK_DELETE_FLAG)) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ message: 'Simulated transient delete/release outage' }),
    );
    return;
  }

  const upstreamReq = http.request(
    {
      host: UPSTREAM_HOST,
      port: UPSTREAM_PORT,
      path: req.url,
      method: req.method,
      headers: req.headers,
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstreamReq.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
    }
    res.end(JSON.stringify({ message: err.message }));
  });
  req.pipe(upstreamReq);
});

server.on('upgrade', (req, clientSocket, head) => {
  const upstreamSocket = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
    let raw = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
    }
    raw += '\r\n';
    upstreamSocket.write(raw);
    if (head.length > 0) upstreamSocket.write(head);
    upstreamSocket.pipe(clientSocket);
    clientSocket.pipe(upstreamSocket);
  });

  const cleanup = () => {
    clientSocket.destroy();
    upstreamSocket.destroy();
  };
  clientSocket.on('error', cleanup);
  upstreamSocket.on('error', cleanup);
});

server.listen(LISTEN_PORT, '0.0.0.0');
