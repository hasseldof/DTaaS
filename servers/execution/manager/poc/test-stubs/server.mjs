import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

const HTTP_PORT = Number(process.env.HTTP_PORT ?? 8090);
const HTTPS_PORT = Number(process.env.HTTPS_PORT ?? 8443);
const CERT_DIR = process.env.CERT_DIR ?? '/certs';
const GIT_ROOT = '/tmp/git-repos';

const events = [];
const authPolicies = {
  'git-private': 'alice-git-token-v1',
  ce: null,
  cpt: null,
  data: null,
};

function runGit(args, cwd) {
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'DTaaS PoC',
      GIT_AUTHOR_EMAIL: 'poc@dtaas.local',
      GIT_COMMITTER_NAME: 'DTaaS PoC',
      GIT_COMMITTER_EMAIL: 'poc@dtaas.local',
    },
    stdio: 'ignore',
  });
}

function makeExecuteScript(marker) {
  return `#!/bin/sh
set -e
echo "${marker}:execId=\${DTAAS_EXECUTION_ID:-none}"
if [ -n "\${DTAAS_RUNTIME_CONFIG:-}" ] && [ -f "$DTAAS_RUNTIME_CONFIG" ]; then
  cfg="$(cat "$DTAAS_RUNTIME_CONFIG")"
  for ep in $(printf '%s' "$cfg" | grep -oE 'https?://[^"]+' | sort -u); do
    tok="$(printf '%s' "$cfg" | sed -n 's/.*"token":"\\([^"]*\\)".*/\\1/p' | head -n 1)"
    if [ -n "$tok" ]; then
      wget -q -O - --header="Authorization: Bearer $tok" "$ep?executionId=\${DTAAS_EXECUTION_ID:-}" >/dev/null 2>&1 || true
    else
      wget -q -O - "$ep?executionId=\${DTAAS_EXECUTION_ID:-}" >/dev/null 2>&1 || true
    fi
  done
  if printf '%s' "$cfg" | grep -q '"failSave":true'; then
    touch /tmp/dtaas-fail-save
  fi
  if printf '%s' "$cfg" | grep -q '"failTerminate":true'; then
    touch /tmp/dtaas-fail-terminate
  fi
  if printf '%s' "$cfg" | grep -q '"continuous":true'; then
    trap 'echo "${marker}:SIGTERM"; exit 0' TERM INT
    echo "${marker}:CONTINUOUS_READY"
    while true; do sleep 0.2; done
  fi
fi
echo "${marker}:DONE"
`;
}

function makeSaveScript() {
  return `#!/bin/sh
if [ -f /tmp/dtaas-fail-save ]; then
  echo "SAVE_FAILED_ON_PURPOSE" >&2
  exit 12
fi
echo "SAVE_SCRIPT_OK"
`;
}

function makeTerminateScript() {
  return `#!/bin/sh
if [ -f /tmp/dtaas-fail-terminate ]; then
  echo "TERMINATE_FAILED_ON_PURPOSE" >&2
  exit 13
fi
echo "TERMINATE_SCRIPT_OK"
`;
}

function createRepo(repoName, marker) {
  const bareDir = path.join(GIT_ROOT, `${repoName}.git`);
  const workDir = `/tmp/git-work-${repoName}`;
  rmSync(bareDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });

  mkdirSync(bareDir, { recursive: true });
  runGit(['init', '--bare', '--initial-branch=main', bareDir]);
  mkdirSync(path.join(workDir, 'lifecycle'), { recursive: true });
  mkdirSync(path.join(workDir, 'subpath-dt', 'lifecycle'), {
    recursive: true,
  });

  runGit(['init', '--initial-branch=main'], workDir);
  const execPath = path.join(workDir, 'lifecycle', 'execute');
  const savePath = path.join(workDir, 'lifecycle', 'save');
  const termPath = path.join(workDir, 'lifecycle', 'terminate');
  const subExecPath = path.join(workDir, 'subpath-dt', 'lifecycle', 'execute');

  writeFileSync(execPath, makeExecuteScript(marker), 'utf8');
  writeFileSync(savePath, makeSaveScript(), 'utf8');
  writeFileSync(termPath, makeTerminateScript(), 'utf8');
  writeFileSync(subExecPath, makeExecuteScript(`${marker}_SUBPATH`), 'utf8');

  for (const f of [execPath, savePath, termPath, subExecPath]) {
    chmodSync(f, 0o755);
  }

  runGit(['add', '.'], workDir);
  runGit(['commit', '-m', 'Initial DT scripts'], workDir);
  runGit(['tag', 'v1.0.0'], workDir);
  runGit(['remote', 'add', 'origin', bareDir], workDir);
  runGit(['push', 'origin', 'main', '--tags'], workDir);
  runGit(['-C', bareDir, 'config', 'http.uploadpack', 'true']);
  rmSync(workDir, { recursive: true, force: true });
}

function initGitRepos() {
  execFileSync('git', ['config', '--global', '--add', 'safe.directory', '*'], {
    stdio: 'ignore',
  });
  mkdirSync(GIT_ROOT, { recursive: true });
  createRepo('at-public', 'AT_PUBLIC');
  createRepo('at-private', 'AT_PRIVATE');
}

function extractAuthSecret(headerValue) {
  if (!headerValue) return undefined;
  if (headerValue.startsWith('Bearer ')) {
    return headerValue.slice('Bearer '.length).trim();
  }
  if (headerValue.startsWith('Basic ')) {
    const decoded = Buffer.from(
      headerValue.slice('Basic '.length).trim(),
      'base64',
    ).toString('utf8');
    const sep = decoded.indexOf(':');
    return sep >= 0 ? decoded.slice(sep + 1) : decoded;
  }
  return headerValue.trim();
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function handleGitBackend(req, res, parsedUrl) {
  const pathInfo = parsedUrl.pathname.slice('/git'.length);
  const repoMatch = /^\/([^/]+)\.git(?:\/|$)/.exec(pathInfo);
  const repoName = repoMatch ? repoMatch[1] : '';

  if (repoName === 'at-private') {
    const expected = authPolicies['git-private'];
    const actual = extractAuthSecret(req.headers.authorization);
    if (expected && actual !== expected) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="DTaaS Stub Git"',
        'Content-Type': 'text/plain',
      });
      res.end('Unauthorized');
      return;
    }
  }

  events.push({
    target: `git:${repoName}`,
    method: req.method ?? 'GET',
    path: parsedUrl.pathname,
    executionId: null,
    authHeaderPresent: Boolean(req.headers.authorization),
    timestamp: new Date().toISOString(),
  });

  const body = await readRawBody(req);
  const env = {
    ...process.env,
    GIT_PROJECT_ROOT: GIT_ROOT,
    GIT_HTTP_EXPORT_ALL: '1',
    PATH_INFO: pathInfo,
    REQUEST_METHOD: req.method ?? 'GET',
    QUERY_STRING: parsedUrl.search.startsWith('?')
      ? parsedUrl.search.slice(1)
      : '',
    CONTENT_TYPE: req.headers['content-type'] ?? '',
    CONTENT_LENGTH: String(body.length),
    REMOTE_USER: 'dtaas-stub',
    ...(req.headers['git-protocol']
      ? { HTTP_GIT_PROTOCOL: String(req.headers['git-protocol']) }
      : {}),
  };

  const cgi = spawn('/usr/libexec/git-core/git-http-backend', [], { env });
  const stdoutChunks = [];
  cgi.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
  cgi.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
    }
    res.end(err.message);
  });
  cgi.on('close', () => {
    const out = Buffer.concat(stdoutChunks);
    let sep = out.indexOf('\r\n\r\n');
    let sepLen = 4;
    if (sep < 0) {
      sep = out.indexOf('\n\n');
      sepLen = 2;
    }
    if (sep < 0) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Malformed CGI response');
      return;
    }
    const headerLines = out.slice(0, sep).toString('utf8').split(/\r?\n/);
    let statusCode = 200;
    const headers = {};
    for (const line of headerLines) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim();
      if (key.toLowerCase() === 'status') {
        statusCode = Number(value.split(' ')[0]) || 200;
      } else {
        headers[key] = value;
      }
    }
    res.writeHead(statusCode, headers);
    res.end(out.slice(sep + sepLen));
  });

  if (body.length > 0) cgi.stdin.write(body);
  cgi.stdin.end();
}

async function handleRequest(req, res) {
  const parsedUrl = new URL(req.url ?? '/', 'http://localhost');
  const pathname = parsedUrl.pathname;

  if (pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }

  if (pathname === '/_stub/events' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ events }));
    return;
  }

  if (pathname === '/_stub/events' && req.method === 'DELETE') {
    events.length = 0;
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/_stub/auth-policy' && req.method === 'POST') {
    const body = await parseJsonBody(req);
    if (typeof body.target === 'string' && body.target in authPolicies) {
      authPolicies[body.target] =
        typeof body.token === 'string' ? body.token : null;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ authPolicies }));
    return;
  }

  if (pathname.startsWith('/git/')) {
    await handleGitBackend(req, res, parsedUrl);
    return;
  }

  const targetMatch = /^\/(ce|cpt|data)(?:\/|$)/.exec(pathname);
  if (targetMatch) {
    const target = targetMatch[1];
    const expected = authPolicies[target];
    const actual = extractAuthSecret(req.headers.authorization);
    if (expected && actual !== expected) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized', target }));
      return;
    }
    const executionId =
      (req.headers['x-dt-execution-id']
        ? String(req.headers['x-dt-execution-id'])
        : null) ?? parsedUrl.searchParams.get('executionId');
    events.push({
      target,
      method: req.method ?? 'GET',
      path: pathname,
      executionId,
      authHeaderPresent: Boolean(req.headers.authorization),
      timestamp: new Date().toISOString(),
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, target, path: pathname, executionId }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
}

initGitRepos();

const httpServer = http.createServer((req, res) => {
  void handleRequest(req, res);
});
httpServer.listen(HTTP_PORT, '0.0.0.0');

const certPath = path.join(CERT_DIR, 'server.crt');
const keyPath = path.join(CERT_DIR, 'server.key');
if (existsSync(certPath) && existsSync(keyPath)) {
  const httpsServer = https.createServer(
    {
      cert: readFileSync(certPath),
      key: readFileSync(keyPath),
    },
    (req, res) => {
      void handleRequest(req, res);
    },
  );
  httpsServer.listen(HTTPS_PORT, '0.0.0.0');
}
