import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILES = [
  path.join(SCRIPTS_DIR, '.env'),
  path.join(SCRIPTS_DIR, 'config.env'),
];

function loadDotEnv() {
  for (const envFile of ENV_FILES) {
    if (!fs.existsSync(envFile)) continue;
    const raw = fs.readFileSync(envFile, 'utf8').replace(/^\uFEFF/, '');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
}

loadDotEnv();

export function getConfig() {
  return {
    emUrl: (
      process.env.EM_URL || 'http://127.0.0.1:18088/execution-manager'
    ).replace(/\/+$/, ''),
    keycloakUrl: (
      process.env.KEYCLOAK_URL || 'http://127.0.0.1:18080'
    ).replace(/\/+$/, ''),
    mqttUrl: process.env.MQTT_URL || 'mqtt://127.0.0.1:11883',
    mqttUser: process.env.MQTT_USER || 'dtaas_execution_manager',
    mqttPass: process.env.MQTT_PASS || 'em-poc-mqtt-pass',
    mqttTopicPrefix:
      process.env.MQTT_TOPIC_PREFIX || 'dtaas/execution-manager',
    userName: process.env.USER_NAME || 'alice',
    userPass: process.env.USER_PASS || 'alice-pass',
    gitlabUrl: (process.env.GITLAB_URL || 'https://gitlab.com').replace(
      /\/+$/,
      '',
    ),
    gitlabProject: (process.env.GITLAB_PROJECT || '').trim(),
    gitlabBranch: (process.env.GITLAB_BRANCH || 'main').trim(),
    gitlabRunnerTag: (process.env.GITLAB_RUNNER_TAG || '').trim(),
    gitlabToken: (process.env.GITLAB_TOKEN || '').trim(),
    gitlabProviderName: (
      process.env.GITLAB_PROVIDER_NAME || 'my-gitlab'
    ).trim(),
    gitlabCredName: (process.env.GITLAB_CRED_NAME || 'my-gitlab-token').trim(),
    dockerUrl: (
      process.env.DOCKER_URL || 'https://docker-remote-tls:2376'
    ).trim(),
    dockerProviderName: (
      process.env.DOCKER_PROVIDER_NAME || 'my-docker'
    ).trim(),
    dockerCredName: (process.env.DOCKER_CRED_NAME || 'my-docker-tls').trim(),
  };
}

let cachedToken;

export async function getAccessToken(cfg = getConfig()) {
  if (cachedToken) return cachedToken;
  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: 'em-test-client',
    username: cfg.userName,
    password: cfg.userPass,
  });
  const res = await fetch(
    `${cfg.keycloakUrl}/realms/dtaas/protocol/openid-connect/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
  );
  if (!res.ok) {
    throw new Error(
      `Keycloak token request failed (${res.status}): ${await res.text()}`,
    );
  }
  const data = await res.json();
  cachedToken = data.access_token;
  return cachedToken;
}

export async function api(method, apiPath, options = {}) {
  const cfg = getConfig();
  const token = await getAccessToken(cfg);
  const headers = { Authorization: `Bearer ${token}` };
  let body;
  if (options.body !== undefined) {
    if (typeof options.body === 'string') {
      body = options.body;
      headers['Content-Type'] = options.contentType || 'application/yaml';
    } else {
      body = JSON.stringify(options.body);
      headers['Content-Type'] = options.contentType || 'application/json';
    }
  }
  const res = await fetch(`${cfg.emUrl}${apiPath}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (!res.ok && !options.allowError) {
    throw new Error(`${method} ${apiPath} -> HTTP ${res.status}\n${text}`);
  }
  return { status: res.status, headers: res.headers, text, json };
}

export async function resolveExecutionId(argId) {
  if (argId && !argId.startsWith('-')) return argId;
  const { json } = await api('GET', '/me/executions');
  if (!Array.isArray(json) || json.length === 0) {
    throw new Error('No executions found for user. Submit one with run-dt.mjs first.');
  }
  const sorted = [...json].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
  return sorted[0].id;
}
